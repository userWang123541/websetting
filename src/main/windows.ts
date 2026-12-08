import { app, BrowserWindow, powerMonitor, screen, shell, webContents } from 'electron'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { getSettings, setSettings, subscribe } from './settings'
import { logTrace } from './mousehook'
import { IPC, DEFAULT_SETTINGS, OPACITY_MAX, OPACITY_MIN, VIEW_WINDOWS, WINDOW_LABEL } from '../shared'
import type { AppSettings, PanelPath, WindowBounds, WindowCommand, WindowKind } from '../shared'

const RENDERER_HTML = path.join(__dirname, '../renderer/index.html')
const PRELOAD_JS = path.join(__dirname, '../preload/index.js')
const DEV_URL = process.env.ELECTRON_RENDERER_URL

const BASE: Record<WindowKind, { width: number; height: number }> = {
  // 两个窗口都不设最小尺寸：窗口本身是 frameless+transparent，系统级边缘缩放
  // 不可用（见 WebView 的自定义边缘缩放），这里不再额外限制
  setting: { width: 500, height: 700 },
  web: { width: 1000, height: 700 },
  account: { width: 480, height: 660 }
}

const windows = new Map<WindowKind, BrowserWindow>()
const saveTimers = new Map<WindowKind, ReturnType<typeof setTimeout>>()
/** 隐藏瞬间的精确位置：再次显示时必须原样还原（系统会在 hide/show 期间
 *  改窗口矩形，尤其是压在任务栏上的窄条窗口会被往下推）。 */
const hiddenBounds = new Map<WindowKind, WindowBounds>()
let bossHidden = false
let quitting = false
let quitDialog: BrowserWindow | null = null
let immuneUntil = 0
let trayMenuOpen = false
/** 一行模式进入前的阅读窗口高度：退出时还原，也不让一行高度写进用户保存尺寸。 */
let oneLinePrevHeight: number | null = null
let oneLineActive = false
/** 当前专注模式高度：显示/唤醒窗口时要还原，不能被旧 bounds 覆盖。 */
let oneLineTargetHeight: number | null = null

/**
 * 登录门禁：窗口层统一拦截。未登录时所有主界面窗口（网页/设置）都会被
 * 重定向到登录窗口，避免托盘、快捷键、IPC 等入口绕过渲染层路由。
 * 门禁由 auth 模块注册，避免 windows <-> auth 循环依赖。
 */
let accessGate: ((kind: WindowKind) => boolean) | null = null

export function setWindowGate(gate: (kind: WindowKind) => boolean): void {
  accessGate = gate
}

function canOpenWindow(kind: WindowKind): boolean {
  // 登录窗口本身永远允许：用户必须能进来登录/注册
  return kind === 'account' || !accessGate || accessGate(kind)
}

/** 登录态失效/退出时销毁浏览窗口，防止遗留的 webview 内容被重新显示。 */
export function closeRestrictedWindows(): void {
  for (const kind of ['web', 'setting'] as const) {
    const win = windows.get(kind)
    if (win && !win.isDestroyed()) win.destroy()
  }
}

/** Windows 上 win.show()/moveTop() 会用 HWND_TOP 重新插入 z-order，顺手清掉 WS_EX_TOPMOST。
 *  每次显示/拉回前台后重新断言一次，窗口才真的「始终在最前」。 */
function assertAlwaysOnTop(win: BrowserWindow): void {
  if (!getSettings().alwaysOnTop || win.isDestroyed()) return
  try {
    // 先置 false 再置 true，确保 Electron 真的重新调用 SetWindowPos，而不是判定「状态没变」直接跳过
    win.setAlwaysOnTop(false)
    win.setAlwaysOnTop(true, 'floating')
  } catch {
    /* 某些平台不支持该 level */
  }
}

/**
 * 网页窗口默认置顶（alwaysOnTop），设置窗口是普通窗口：两者位置几乎重合
 * （都默认屏幕底部居中），设置窗口会被网页窗口整个盖住。用户从托盘打开
 * 「网页设置」或按设置窗口键时，看起来就是「点了没反应/打不开」。
 * 因此把设置窗口临时提到与网页窗口同一置顶层的最上面；隐藏时再恢复普通
 * 层级（见 hide 事件），避免它一直压住别的程序。
 */
function raiseSettingWindow(setting: BrowserWindow): void {
  if (setting.isDestroyed()) return
  const web = getWindow('web')
  if (!web || web.isDestroyed() || !web.isVisible() || !getSettings().alwaysOnTop) return
  try {
    // 与 assertAlwaysOnTop 同理：先关再开才会真正重新 SetWindowPos 并插到置顶层顶部。
    // 不再调用 moveTop()：它用 HWND_TOP 重排，可能把刚设置的置顶属性又清掉。
    setting.setAlwaysOnTop(false)
    setting.setAlwaysOnTop(true, 'floating')
  } catch {
    /* 某些平台不支持该 level */
  }
}

/** 托盘菜单弹出时不要让窗口因为点击被误隐藏。 */
export function setTrayMenuOpen(open: boolean): void {
  trayMenuOpen = open
  if (!open) immuneUntil = Date.now() + 400
}

/**
 * 点击是否落在任务栏等 Shell 区域（显示器内、工作区外）。
 * 任务栏上的点击——包括本软件自己的任务栏按钮、开始按钮、时钟——交给 Windows
 * 正常处理激活，不算「点击别处」：否则全局钩子先 hideAll，系统随后又激活/最小化
 * 窗口，两边竞速就表现为窗口「闪一下」。
 */
function isOnShellArea(x: number, y: number): boolean {
  try {
    const display = screen.getDisplayNearestPoint({ x, y })
    const b = display.bounds
    if (x < b.x || x > b.x + b.width || y < b.y || y > b.y + b.height) return false
    const wa = display.workArea
    return x < wa.x || x > wa.x + wa.width || y < wa.y || y > wa.y + wa.height
  } catch {
    /* 屏幕信息暂时不可用时按普通点击处理 */
    return false
  }
}

/**
 * 全局鼠标点击回调：坐标落在自有窗口之外就隐藏**网页窗口**（用户设定：
 * 面板/设置这类软件窗口不随点击外部消失）。与窗口是否聚焦无关 —— 老板键
 * 显示窗口后即使没拿到焦点，下一次点击照样能隐藏。
 */
export function handleOutsideClick(x: number, y: number): void {
  const trace = process.env.WEBPAGE_SETTING_CLICK_TRACE === '1'
  if (trace) {
    console.log('[click] 收到', { x, y, hideOnBlur: getSettings().hideOnBlur, bossHidden })
  }
  if (!getSettings().hideOnBlur || quitting || trayMenuOpen) return

  // 以「实际可见性」为准，而不是 bossHidden 变量：一旦两者脱钩（某条路径显示
  // 了窗口却没清标记），旧的守卫会让点击隐藏永久失效，窗口置顶又挡住其它程序。
  const anyVisible = allWindows().some((win) => win.isVisible())
  if (!anyVisible) return
  if (Date.now() < immuneUntil) return

  // 任务栏上的点击不算「点击别处」，交给系统正常处理（见 isOnShellArea 注释）
  if (isOnShellArea(x, y)) return

  // 任何一个可见的自有窗口内都不算「点击别处」；切到设置窗口、点工具条都不隐藏
  for (const win of allWindows()) {
    if (!win.isVisible()) continue
    const b = win.getBounds()
    if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
      if (trace) console.log('[click] 落在窗口内，忽略')
      return
    }
  }
  if (trace) console.log('[click] 执行隐藏')
  logTrace(`[click-hide] 点击(${Math.round(x)},${Math.round(y)}) 在窗口外 -> 隐藏网页窗口`)
  // 只有网页（阅读）窗口随「点击别处」消失；面板/设置窗口不跟着隐藏。
  for (const kind of VIEW_WINDOWS) {
    const win = getWindow(kind)
    if (win?.isVisible()) win.hide()
  }
  bossHidden = true
  // 广播 boss：阅读窗口收工具条、停自动滚动；面板页不监听该命令，无副作用
  sendCommand('boss')
}

function onWebBlur(win: BrowserWindow): void {
  // 失焦时重新压住置顶，避免被点击的其它程序盖住（隐藏与否交给鼠标点击回调）。
  // 例外：设置窗口被主动提到最前时（用户刚从托盘打开它），不要把网页窗口再压回
  // 它上面，否则设置窗口刚显示又被盖住。
  const setting = getWindow('setting')
  if (setting?.isVisible() && setting.isAlwaysOnTop()) return
  assertAlwaysOnTop(win)
}

export function clampOpacity(value: number): number {
  // 非有限值直接回退默认透明度：win.setOpacity(NaN) 会抛异常
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.opacity
  return Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, value))
}

export function setQuitting(value: boolean): void {
  quitting = value
}

export function requestAppQuit(win: BrowserWindow): void {
  if (quitting) return
  const closeAction = getSettings().closeAction
  if (closeAction === 'quit') return app.quit()
  if (closeAction === 'tray') return hideAll()
  if (quitDialog && !quitDialog.isDestroyed()) {
    quitDialog.focus()
    return
  }
  const width = 416
  const height = 216
  const parent = win.getBounds()
  const area = screen.getDisplayMatching(parent).workArea
  const x = Math.round(Math.min(area.x + area.width - width, Math.max(area.x, parent.x + (parent.width - width) / 2)))
  const y = Math.round(Math.min(area.y + area.height - height, Math.max(area.y, parent.y + (parent.height - height) / 2)))
  const modal = new BrowserWindow({
    x, y, width, height,
    parent: win,
    modal: true,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: PRELOAD_JS,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  quitDialog = modal
  modal.once('ready-to-show', () => modal.show())
  modal.on('closed', () => { if (quitDialog === modal) quitDialog = null })
  if (DEV_URL) void modal.loadURL(`${DEV_URL}#/quit`)
  else void modal.loadFile(RENDERER_HTML, { hash: '/quit' })
}

export function resolveAppQuit(choiceWindow: BrowserWindow, choice: 'cancel' | 'quit' | 'tray', remember: boolean): void {
  if (choiceWindow !== quitDialog || choiceWindow.isDestroyed()) return
  choiceWindow.close()
  if (remember && choice !== 'cancel') setSettings({ closeAction: choice })
  if (choice === 'quit') app.quit()
  else if (choice === 'tray') hideAll()
}

export function getWindow(kind: WindowKind): BrowserWindow | undefined {
  const win = windows.get(kind)
  return win && !win.isDestroyed() ? win : undefined
}

export function findKind(win: BrowserWindow): WindowKind | undefined {
  for (const [kind, candidate] of windows) {
    if (candidate === win) return kind
  }
  return undefined
}

export function allWindows(): BrowserWindow[] {
  return [...windows.values()].filter((win) => !win.isDestroyed())
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of allWindows()) win.webContents.send(channel, payload)
}

/** 给所有窗口发一条任意频道的消息（微信读书登录态推送等）。 */
export function broadcastToAll(channel: string, payload: unknown): void {
  broadcast(channel, payload)
}

export function sendCommand(command: WindowCommand): void {
  broadcast(IPC.command, command)
}

/**
 * 托盘「显示工具条」：先把网页窗口从老板键隐藏态恢复并聚焦，再展开顶部工具条。
 * 新建窗口时渲染层的 onCommand 监听要等 store 初始化后才注册，命令可能丢失，
 * 因此补发两次（show-toolbar 是幂等的「只展开、不切换」）。
 */
export function showWebToolbar(): void {
  showAll()
  focusWindow('web')
  const show = (): void => sendCommand('show-toolbar')
  show()
  setTimeout(show, 250)
  setTimeout(show, 900)
}

/** 矩形是否与任意显示器的屏幕范围有重叠（哪怕 1px）。
 *  用户会把窗口停靠在屏幕边缘/压住任务栏（底部悬浮条用法），这种「部分出屏」
 *  是刻意摆放，必须原样保留；只有所有显示器上都完全看不到才需要钳回。 */
function touchesAnyDisplay(rect: { x: number; y: number; width: number; height: number }): boolean {
  for (const display of screen.getAllDisplays()) {
    const b = display.bounds
    const w = Math.min(rect.x + rect.width, b.x + b.width) - Math.max(rect.x, b.x)
    const h = Math.min(rect.y + rect.height, b.y + b.height) - Math.max(rect.y, b.y)
    if (w > 0 && h > 0) return true
  }
  return false
}

/** 仅当窗口在所有显示器上都完全看不到时，钳回最近显示器的可用区（不改尺寸）。
 *  停靠在屏幕边缘/压住任务栏的形态（部分出屏）原样保留，绝不挪动。 */
function ensureOnScreen(win: BrowserWindow): void {
  const b = win.getBounds()
  if (touchesAnyDisplay(b)) return
  const home = screen.getDisplayMatching(b)
  const area = home.workArea
  const visible = 200
  const x = Math.round(Math.min(area.x + area.width - visible, Math.max(area.x + visible - b.width, b.x)))
  const y = Math.round(Math.min(area.y + area.height - visible, Math.max(area.y + visible - b.height, b.y)))
  win.setBounds({ ...b, x, y })
}

/**
 * 会话事件恢复：锁屏/解锁、睡眠/唤醒、显示器热插拔之后，Windows 经常把
 * 置顶透明窗口的原生状态弄丢 —— Electron 认为窗口可见，实际已不在屏幕上
 * 或不在顶层（用户表现为「锁屏回来窗口看不见了」）。
 * 用户硬性要求：恢复必须回到之前的位置和大小，一个像素都不能差。
 * 因此在 锁屏/待机 时刻快照每个窗口的精确 bounds，恢复时原样 setBounds
 * 回去（不做任何钳制/调整；只有快照位置在所有屏幕上都完全看不到时才兜底）。
 * 同时在唤醒后 4 秒内禁止 bounds 落盘 —— 待机唤醒瞬间系统会发一堆虚假的
 * move/display 事件，避免垃圾坐标覆盖掉用户真正保存的位置。
 */
interface SessionSnapshot {
  kind: WindowKind
  bounds: WindowBounds
  visible: boolean
}
let sessionSnapshot: SessionSnapshot[] = []
let suppressSaveUntil = 0

export function handleSessionEvents(): void {
  if (process.platform !== 'win32') return
  const takeSnapshot = (): void => {
    sessionSnapshot = allWindows()
      .map((win) => {
        const kind = findKind(win)
        if (!kind) return null
        return { kind, bounds: win.getBounds(), visible: win.isVisible() }
      })
      .filter((s): s is SessionSnapshot => !!s)
  }
  powerMonitor.on('lock-screen', takeSnapshot)
  // 电源键睡眠不一定会触发 lock-screen，suspend 时刻的快照最可靠
  powerMonitor.on('suspend', takeSnapshot)

  const restore = (): void => {
    // 待机唤醒后显示器枚举/缩放要一小段时间才稳定：延迟恢复 + 暂停落盘
    suppressSaveUntil = Date.now() + 4000
    setTimeout(() => {
      if (quitting) return
      const snap = sessionSnapshot
      sessionSnapshot = []
      for (const item of snap) {
        const win = getWindow(item.kind)
        if (!win || win.isDestroyed()) continue
        const shouldBeVisible = item.visible || win.isVisible()
        if (!shouldBeVisible) continue
        // 用户硬性要求：恢复到锁屏前的精确位置和大小
        const rect = { ...item.bounds }
        if (!touchesAnyDisplay(rect)) {
          // 快照位置在所有屏幕上都完全看不到（显示器被拔掉等）：兜底钳回
          const home = screen.getDisplayMatching(rect)
          const area = home.workArea
          const visible = 200
          rect.x = Math.round(Math.min(area.x + area.width - visible, Math.max(area.x + visible - rect.width, rect.x)))
          rect.y = Math.round(Math.min(area.y + area.height - visible, Math.max(area.y + visible - rect.height, rect.y)))
        }
        try {
          win.setBounds(rect)
        } catch {
          /* ignore */
        }
        enforceOneLineHeight(item.kind, win)
        if (!win.isVisible()) win.show()
        assertAlwaysOnTop(win)
        win.moveTop()
      }
    }, 1200)
  }
  powerMonitor.on('unlock-screen', restore)
  powerMonitor.on('resume', restore)
  screen.on('display-removed', restore)
  screen.on('display-metrics-changed', restore)
}

function initialBounds(kind: WindowKind): WindowBounds {
  const saved = getSettings().bounds?.[kind]
  const base = BASE[kind]
  if (
    saved &&
    Number.isFinite(saved.x) &&
    Number.isFinite(saved.y) &&
    Number.isFinite(saved.width) &&
    Number.isFinite(saved.height) &&
    saved.width > 0 &&
    saved.height > 0
  ) {
    const rect = {
      x: saved.x,
      y: saved.y,
      width: kind === 'setting' ? Math.min(saved.width, base.width) : saved.width,
      // 设置窗口内容较多，高度不允许低于默认值，否则一打开就出现滚动条。
      // 用户手动拖得更高时保留其高度，拖矮过的值则提升回默认高度。
      height: kind === 'setting' ? Math.max(saved.height, base.height) : saved.height
    }
    // 一行模式：用上次自动测得的高度打开；
    // 正常高度仍保存在 saved.height 里，关掉开关时可还原。
    if (
      kind === 'web' &&
      getSettings().lineSnap &&
      typeof saved.oneLineHeight === 'number' &&
      saved.oneLineHeight >= 16 &&
      saved.oneLineHeight <= 160
    ) {
      rect.height = saved.oneLineHeight
    }
    // 位置原样恢复，一个像素都不动（停靠在屏幕边缘/压住任务栏的形态也保留）；
    // 尺寸按上面的规则处理：设置窗口宽度封顶、高度保底，其余窗口原样恢复
    if (touchesAnyDisplay(rect)) return { ...rect }
    // 显示器被拔掉 / 分辨率大改导致位置在所有屏幕上完全看不到：
    // 钳回主屏工作区，保证能看见、能拖动
    const area = screen.getPrimaryDisplay().workArea
    const visible = 200
    const minX = area.x + visible - rect.width
    const maxX = area.x + area.width - visible
    const minY = area.y + visible - rect.height
    const maxY = area.y + area.height - visible
    return {
      x: Math.round(Math.min(maxX, Math.max(minX, rect.x))),
      y: Math.round(Math.min(maxY, Math.max(minY, rect.y))),
      width: rect.width,
      height: rect.height
    }
  }
  const area = screen.getPrimaryDisplay().workArea
  // 默认位置：屏幕底部居中（用户要求窗口默认停靠在最底部）
  return {
    x: Math.round(area.x + (area.width - base.width) / 2),
    y: Math.round(area.y + area.height - base.height),
    width: base.width,
    height: base.height
  }
}

/** show() 期间系统可能改动窗口矩形（压在任务栏上的窄条会被往下推）：
 *  从隐藏恢复时放回隐藏前的精确位置。 */
function restoreHiddenBounds(kind: WindowKind, win: BrowserWindow): void {
  const wanted = hiddenBounds.get(kind)
  if (!wanted || !touchesAnyDisplay(wanted)) return
  const now = win.getBounds()
  if (
    now.x === wanted.x &&
    now.y === wanted.y &&
    now.width === wanted.width &&
    now.height === wanted.height
  ) {
    return
  }
  logTrace(
    `[show] ${kind} 系统改动了位置 (${now.x},${now.y},${now.width}x${now.height}) -> 还原 (${wanted.x},${wanted.y},${wanted.width}x${wanted.height})`
  )
  try {
    win.setBounds(wanted)
  } catch {
    /* ignore */
  }
}

function scheduleSaveBounds(kind: WindowKind, win: BrowserWindow): void {
  // 待机唤醒/显示器切换后的短暂窗口期内，系统会发一堆虚假 move/resize 事件，
  // 此时不落盘，避免垃圾坐标覆盖用户真正保存的位置
  if (Date.now() < suppressSaveUntil) return
  const timer = saveTimers.get(kind)
  if (timer) clearTimeout(timer)
  saveTimers.set(
    kind,
    setTimeout(() => {
      if (win.isDestroyed()) return
      const bounds = win.getBounds()
      // 防自锁：退化到极小的窗口（误拖窗口边缘/把手）不保存，避免重启后
      // 找不到内容。网页设置窗口允许保存小条形态（用户会把它当底部悬浮条用）。
      const minW = kind === 'web' ? 80 : 320
      const minH = kind === 'web' ? 40 : 240
      if (bounds.width < minW || (bounds.height < minH && !(kind === 'web' && oneLineActive))) {
        if (process.env.WEBPAGE_SETTING_CLICK_TRACE === '1') {
          console.log('[bounds] 尺寸过小不保存', kind, bounds.width, bounds.height)
        }
        return
      }
      const current = getSettings().bounds ?? {}
      // 专注模式单独保存当前高度；正常高度仍保留进入前的值，供关闭模式时还原。
      const saved =
        kind === 'web' && oneLineActive && oneLinePrevHeight !== null
          ? { ...bounds, height: oneLinePrevHeight }
          : bounds
      const existing = current[kind]
      const merged =
        kind === 'web'
          ? {
              ...saved,
              oneLineHeight: oneLineActive ? oneLineTargetHeight ?? existing?.oneLineHeight : existing?.oneLineHeight
            }
          : saved
      setSettings({ bounds: { ...current, [kind]: merged } })
    }, 400)
  )
}

export function createWindow(kind: WindowKind): BrowserWindow {
  if (!canOpenWindow(kind)) return createWindow('account')

  const existing = getWindow(kind)
  if (existing) {
    if (!existing.isVisible()) existing.show()
    existing.focus()
    if (kind === 'setting') raiseSettingWindow(existing)
    return existing
  }

  const settings = getSettings()
  const isSetting = kind === 'setting'
  // 账号中心是普通面板窗口：不置顶、不在老板键隐藏/恢复的浏览窗口之列
  const isAccount = kind === 'account'
  const isPanel = isSetting || isAccount
  const win = new BrowserWindow({
    ...initialBounds(kind),
    title: WINDOW_LABEL[kind],
    icon: path.join(app.getAppPath(), 'resources/icon.png'),
    frame: false,
    roundedCorners: isPanel,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: isPanel,
    resizable: kind !== 'web' || !settings.lineSnap,
    // 显式解除系统最小尺寸：Windows 对 frameless+transparent+resizable 窗口
    // 仍会按窗口样式施加一个隐含最小高度（实测约 71px ≈ 两行），导致一行模式
    // 的 setBounds({height:24}) 被系统钳回去。必须显式设为 0 才能真正压到一行。
    minWidth: 0,
    minHeight: 0,
    movable: true,
    skipTaskbar: !isPanel,
    // 系统最小化动画会使透明窗口闪烁；标题栏的「－」直接隐藏到托盘。
    minimizable: false,
    alwaysOnTop: !isPanel && settings.alwaysOnTop,
    // 去背景开启时窗口本身不压淡。注意透明窗口的透明度设成 1 会丢失
    // 分层窗口属性导致透明失效整窗变黑，因此用 0.99 保持透明机制。
    opacity: isPanel || settings.textOnly ? 0.99 : clampOpacity(settings.opacity),
    show: false,
    webPreferences: {
      preload: PRELOAD_JS,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: false,
      backgroundThrottling: false
    }
  })

  windows.set(kind, win)

  if (DEV_URL) {
    win.loadURL(`${DEV_URL}#/${kind}`)
  } else {
    win.loadFile(RENDERER_HTML, { hash: `/${kind}` })
  }

  win.webContents.on('did-fail-load', (_event, code, description) => {
    console.error('[renderer] 页面加载失败', kind, code, description)
  })
  win.webContents.on('render-process-gone', () => {
    console.error('[renderer] 渲染进程异常退出', kind)
  })

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show()
      if (isSetting) {
        raiseSettingWindow(win)
        win.focus()
      }
      // 一行模式开关在重启前就是开的：subscribe 只在「变化」时触发，
      // 启动不会触发，所以这里补一次进入。渲染层 onCommand 监听要等挂载后才注册，
      // 延迟多补几次确保命令不丢。
      if (!isPanel && getSettings().lineSnap) {
        setTimeout(() => applyOneLineMode(true), 300)
        setTimeout(() => applyOneLineMode(true), 900)
      }
      console.log('[webpage-setting] 窗口已就绪:', kind)
    }
  })

  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    void requestAppQuit(win)
  })

  win.on('closed', () => {
    windows.delete(kind)
    // 窗口已销毁：清掉隐藏位置缓存。否则关闭后重新创建的窗口会被 showAll
    // 当成「刚从小条隐藏」，用很久以前的坐标覆盖保存的最新位置。
    hiddenBounds.delete(kind)
    const timer = saveTimers.get(kind)
    if (timer) clearTimeout(timer)
    saveTimers.delete(kind)
  })
  // 隐藏瞬间记下精确矩形：show() 之后系统可能把窗口挪进任务栏区域
  win.on('hide', () => {
    const bounds = win.getBounds()
    // 一行模式下保持行高：隐藏时若还没量到行高（启动早期），别把普通高度
    // 记进缓存，否则下次显示会被 restoreHiddenBounds 还原成高窗口。
    hiddenBounds.set(
      kind,
      kind === 'web' && oneLineActive && oneLineTargetHeight !== null
        ? { ...bounds, height: oneLineTargetHeight }
        : bounds
    )
    // 设置窗口显示时被临时提到置顶层（见 raiseSettingWindow）；隐藏后恢复普通
    // 层级，否则下次单独显示会压住其它程序
    if (isPanel) win.setAlwaysOnTop(false)
  })
  // move/resize 是任何位置变化（含自定义拖把手/边缘缩放的程序式移动）都会
  // 触发的事件；moved/resized 部分平台只在拖拽结束时发。两组都挂，防抖落盘。
  win.on('move', () => scheduleSaveBounds(kind, win))
  win.on('resize', () => scheduleSaveBounds(kind, win))
  win.on('moved', () => scheduleSaveBounds(kind, win))
  win.on('resized', () => scheduleSaveBounds(kind, win))
  if (!isPanel) {
    win.on('show', () => {
      assertAlwaysOnTop(win)
      // webview guest 在窗口 hide/show 后会失去原生输入焦点（网页区点不动、
      // 滚轮失效），任何显示路径都要补一次 guest focus；挂在 show 事件上
      // 才能覆盖托盘/focusWindow 等不经过 showAll 的路径。
      scheduleGuestRefocus(win)
    })
    win.on('blur', () => onWebBlur(win))
  } else {
    // 任何方式拿到焦点（托盘、设置窗口键、任务栏图标）都要压过置顶的
    // 网页窗口，否则焦点在设置窗口上、画面却还是网页窗口，看起来就是打不开
    win.on('focus', () => raiseSettingWindow(win))
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) {
      // 宿主层的 open 请求也尽量落进本窗口的 webview：所有新开标签页都由被控窗口接管
      const guest = webContents
        .getAllWebContents()
        .find((c) => !c.isDestroyed() && c.getType() === 'webview' && c.hostWebContents === win.webContents)
      if (guest) {
        void guest.loadURL(url).catch(() => {})
        return { action: 'deny' }
      }
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  return win
}

export function openWindow(kind: WindowKind): void {
  createWindow(kind)
}

/**
 * 首页 / 设置 / 我的共用同一个面板窗口，绝不新建第二个非阅读窗口。
 * 切回面板时销毁阅读窗口；下次打开阅读窗口会按保存的最新网址重新加载。
 */
export function openPanel(path: PanelPath): void {
  const reader = getWindow('web')
  if (reader && !reader.isDestroyed()) {
    reader.hide()
    // 延迟销毁：调用方可能就是阅读窗口的渲染进程，立刻 destroy 会掐断 IPC 回包
    setTimeout(() => {
      if (!reader.isDestroyed()) reader.destroy()
    }, 120)
  }
  const win = createWindow('account')
  if (!win.isVisible()) win.show()
  win.focus()
  const sendRoute = (): void => {
    if (!win.isDestroyed()) win.webContents.send(IPC.panelRoute, path)
  }
  sendRoute()
  setTimeout(sendRoute, 250)
  setTimeout(sendRoute, 800)
}

export function focusWindow(kind: WindowKind): void {
  // 托盘点击本身位于所有窗口之外，短免疫期避免刚打开的页面被同一次点击立即隐藏。
  immuneUntil = Date.now() + 350
  bossHidden = false
  const win = createWindow(kind)
  if (!win.isVisible()) win.show()
  // 锁屏/唤醒/显示器热插拔后旧坐标可能已经不在任何屏幕上，先钳回可见区
  ensureOnScreen(win)
  enforceOneLineHeight(kind, win)
  win.focus()
  if (kind === 'setting') {
    raiseSettingWindow(win)
    // 聚焦瞬间网页窗口可能因 blur 重新压顶（见 onWebBlur）；这一轮结束后再提一次
    setTimeout(() => {
      if (!win.isDestroyed() && win.isVisible()) raiseSettingWindow(win)
    }, 80)
  }
}

export function hideAll(): void {
  const trace = process.env.WEBPAGE_SETTING_CLICK_TRACE === '1'
  const t0 = Date.now()
  logTrace('[hide] hideAll begin')
  for (const kind of VIEW_WINDOWS) {
    const win = getWindow(kind)
    if (win) {
      const t = trace ? Date.now() : 0
      win.hide()
      if (trace && Date.now() - t > 100) {
        console.log('[perf] hide(' + kind + ') 耗时', Date.now() - t, 'ms —— 偏慢，主线程在此期间不读管道')
      }
    }
  }
  // 设置窗口一起收起：否则 anyVisible 恒为 true，每次点击都重复执行隐藏，
  // 而且点「别的程序」后设置窗口还挂在最前面挡视线。点进设置窗口本身不隐藏
  // （坐标落在窗口内会被 handleOutsideClick 忽略）。
  const setting = getWindow('setting')
  if (setting?.isVisible()) setting.hide()
  const account = getWindow('account')
  if (account?.isVisible()) account.hide()
  bossHidden = true
  sendCommand('boss')
  logTrace(`[hide] hideAll done in ${Date.now() - t0}ms`)
  if (trace && Date.now() - t0 > 100) {
    console.log('[perf] hideAll 总耗时', Date.now() - t0, 'ms')
  }
}

/**
 * 恢复网页区（webview guest）的原生输入焦点。
 *
 * 窗口 hide/show 之后，guest 的 RenderWidgetHost 会被撤销焦点，OS 的鼠标
 * 点击与滚轮不再转发进 guest —— 表现就是「网页区点不动、滚不了，但工具栏
 * 正常」。只在宿主 DOM 里 document.documentElement.focus() 不够，必须让
 * guest webContents 自己 focus()，重新激活它的输入路由。
 */
function focusWebviewGuest(win: BrowserWindow): void {
  if (win.isDestroyed() || !win.isVisible()) return
  try {
    win.webContents.focus()
  } catch {
    /* ignore */
  }
  try {
    // 每次重新查找：微信读书站内跳转会换掉 guest webContents
    const guest = webContents
      .getAllWebContents()
      .find(
        (c) =>
          !c.isDestroyed() &&
          c.getType() === 'webview' &&
          c.hostWebContents === win.webContents
      )
    guest?.focus()
  } catch {
    /* ignore */
  }
  // 渲染层把焦点交回网页文档（带滚动位置保护），键盘 ↑/↓ 也由网页接管
  sendCommand('focus-web')
}

/**
 * 显示窗口后分三次补 guest 焦点。快速连续 隐藏→显示、窗口初次创建时 guest
 * 还没就绪、微信读书站内导航换 guest，单次调用都会漏。多条显示路径共用。
 */
function scheduleGuestRefocus(win: BrowserWindow): void {
  for (const delay of [60, 350, 900]) {
    setTimeout(() => focusWebviewGuest(win), delay)
  }
}

export function showAll(): void {
  const trace = process.env.WEBPAGE_SETTING_CLICK_TRACE === '1'
  const t0 = Date.now()
  logTrace('[show] showAll begin')
  // 短免疫期只用于吸收「显示瞬间」的抖动；点击窗口外隐藏由坐标判断，不依赖焦点
  immuneUntil = Date.now() + 350
  for (const kind of VIEW_WINDOWS) {
    // 未登录时不创建/显示浏览窗口（否则登录窗口会被错误的 bounds 挪位）
    if (!canOpenWindow(kind)) continue
    // 阅读窗口被销毁后，老板键仍需能重新创建并打开它
    const win = getWindow(kind) ?? createWindow(kind)
    const wasVisible = win.isVisible()
    if (!wasVisible) {
      const t = trace ? Date.now() : 0
      win.show()
      if (trace && Date.now() - t > 100) {
        console.log('[perf] show(' + kind + ') 耗时', Date.now() - t, 'ms —— 偏慢，主线程在此期间不读管道')
      }
      // 只有从隐藏状态显示时才还原到隐藏前的位置（含压住任务栏的窄条形态）。
      // 窗口本来就可见（例如按 Alt+. 只是拉回前台）时不能还原：hiddenBounds 是
      // 上一次隐藏时的旧位置，可能在另一块显示器，会把用户刚拖到本机屏幕的窗口挪回去。
      restoreHiddenBounds(kind, win)
    }
    // 锁屏/唤醒/显示器热插拔可能让旧坐标落到已失效的区域，显示前钳回可见区
    ensureOnScreen(win)
    enforceOneLineHeight(kind, win)
    logTrace(`[show] ${kind} bounds=${JSON.stringify(win.getBounds())}`)
  }
  applyOpacity()
  bossHidden = false
  sendCommand('show')
  for (const kind of VIEW_WINDOWS) {
    const win = getWindow(kind)
    if (win) assertAlwaysOnTop(win)
  }
  if (trace && Date.now() - t0 > 100) {
    console.log('[perf] showAll 总耗时', Date.now() - t0, 'ms')
  }
  // 关键：窗口 hide/show 之后 <webview> 的输入链路会断（表现为窗口内点击全部
  // 无响应）。必须让 guest webContents 自己 focus() 才能重新打通鼠标/滚轮路由，
  // 只聚焦宿主 webContents 无效。每条 show 路径都会触发 show 事件去补焦点，
  // 这里额外兜一次：窗口本来就可见（只是失焦）时不会触发 show 事件。
  for (const kind of VIEW_WINDOWS) {
    const win = getWindow(kind)
    if (win?.isVisible()) scheduleGuestRefocus(win)
  }
  // 任务栏也是置顶窗口：显示瞬间它可能重新盖到上面（压在任务栏区域的窄条
  // 会「藏到任务栏下方」）。显示后补两次置顶，把窗口重新压回任务栏之上。
  const reassert = (): void => {
    if (!getSettings().alwaysOnTop) return
    for (const kind of VIEW_WINDOWS) {
      const win = getWindow(kind)
      if (win?.isVisible()) {
        assertAlwaysOnTop(win)
        win.moveTop()
      }
    }
  }
  setTimeout(reassert, 120)
  setTimeout(reassert, 450)
  logTrace(`[show] showAll done in ${Date.now() - t0}ms`)
}

const CURSOR_TYPE =
  'using System;using System.Runtime.InteropServices;' +
  'public struct Pt{public int X;public int Y;}' +
  'public class Cur{' +
  '[DllImport("user32.dll")]public static extern bool GetCursorPos(out Pt p);' +
  '[DllImport("user32.dll")]public static extern bool SetCursorPos(int X,int Y);' +
  '}'

/** Windows 上通过 PowerShell 调用 user32，读/写鼠标指针；失败时静默降级。 */
function cursorScript(body: string): Promise<string> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve('')
      return
    }
    try {
      const exe = path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe'
      )
      execFile(
        exe,
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', body],
        { windowsHide: true, timeout: 5000 },
        (error, stdout) => resolve(error ? '' : String(stdout).trim())
      )
    } catch {
      resolve('')
    }
  })
}

export async function getCursorPosition(): Promise<{ x: number; y: number } | null> {
  const out = await cursorScript(
    `Add-Type -TypeDefinition '${CURSOR_TYPE}'; $p = New-Object Pt; [Cur]::GetCursorPos([ref]$p) | Out-Null; Write-Output "$($p.X),$($p.Y)"`
  )
  const match = /^(-?\d+),(-?\d+)$/.exec(out)
  return match ? { x: Number(match[1]), y: Number(match[2]) } : null
}

export function setCursorPosition(x: number, y: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  void cursorScript(
    `Add-Type -TypeDefinition '${CURSOR_TYPE}'; [Cur]::SetCursorPos(${Math.round(x)},${Math.round(y)}) | Out-Null`
  )
}

/** 把鼠标指针移回窗口中心（Windows 上尽力而为，失败不影响主流程）。 */
function movePointerToCenter(win: BrowserWindow): void {
  if (process.platform !== 'win32') return
  const bounds = win.getBounds()
  const centerDip = {
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2)
  }
  // SetCursorPos 吃物理像素：窗口在副屏（DPI 与主屏不同）时直接把 DIP 当
  // 物理坐标用，指针会落到错误的位置/显示器，必须先换算
  let physical = centerDip
  try {
    physical = screen.dipToScreenPoint(centerDip)
  } catch {
    /* 换算不可用时退回 DIP 坐标 */
  }
  setCursorPosition(physical.x, physical.y)
}

/** 焦点在别的程序时，把网页设置窗口拉回前台并让鼠标指针回到窗口中心。 */
export function restoreFocus(movePointer = true): void {
  const win = createWindow('web')
  showAll()
  win.moveTop()
  win.focus()
  try {
    app.focus({ steal: true })
  } catch {
    /* 某些平台不支持 steal */
  }
  win.webContents.focus()
  // focus()/app.focus() 都会重插 z-order，最后再压一次置顶
  assertAlwaysOnTop(win)
  // 让 webview guest 拿到原生输入焦点（点击/滚轮），渲染层同时把焦点
  // 交回网页文档（带滚动位置保护），之后 ↑ / ↓ 也由网页接管滚动
  focusWebviewGuest(win)
  if (movePointer) movePointerToCenter(win)
}

export function toggleBoss(): void {
  // 以窗口实际可见性为准，避免 bossHidden 与真实状态不同步时「按一下没反应」
  const web = getWindow('web')
  const visible = web ? web.isVisible() : !!getWindow('account')?.isVisible()
  if (visible && !bossHidden) hideAll()
  else if (!canOpenWindow('web')) focusWindow('account')
  else showAll()
}

/**
 * 一行模式（settings.lineSnap）：开启时收起工具条并把阅读窗口压到一行高，
 * 让贴顶吸附在单行视口里生效；关闭时展开工具条并还原进入前的窗口高度。
 *
 * 真实行高由渲染层量出后通过 applyOneLineHeight 回报——主进程看不到网页排版，
 * 写死 24px 会在缩放/不同字体下不是太高就是裁字。
 */
export function applyOneLineMode(active: boolean): void {
  const win = getWindow('web')
  if (!win || win.isDestroyed()) return
  if (!active) {
    win.setResizable(true)
    oneLineActive = false
    oneLineTargetHeight = null
    sendCommand('one-line-off')
    const restore = oneLinePrevHeight
    oneLinePrevHeight = null
    if (restore !== null && restore > 0) {
      win.setBounds({ ...win.getBounds(), height: restore })
      logTrace(`[one-line] 退出，恢复窗口高度 ${restore}`)
    } else {
      logTrace('[one-line] 退出，展开工具条')
    }
    return
  }
  win.setResizable(false)
  // 网页窗口可能被隐藏（用户从设置面板点开关），先显示
  if (!win.isVisible()) showAll()
  if (oneLinePrevHeight === null) {
    // 启动时窗口可能已按 oneLineHeight 以单行高度打开，不能用它当"原高度"
    const current = win.getBounds().height
    const savedBounds = getSettings().bounds?.web
    const saved = savedBounds?.height
    const openedAtFocusHeight =
      savedBounds?.oneLineHeight !== undefined &&
      Math.abs(current - savedBounds.oneLineHeight) <= 4
    const h = openedAtFocusHeight && saved ? saved : current >= 40 ? current : saved && saved >= 40 ? saved : BASE.web.height
    oneLinePrevHeight = h <= 4000 ? h : BASE.web.height
  }
  oneLineActive = true
  sendCommand('one-line-on')
  logTrace(`[one-line] 进入，原高度 ${oneLinePrevHeight}，等待渲染层回报行高`)
}

/**
 * 显示/唤醒窗口后重新压回一行高度。
 * show() 会用隐藏前的 bounds 还原窗口，一行模式下必须覆盖回去，否则用户
 * 点窗口外再唤出时又变回普通高窗口（看起来像开关没生效）。
 */
function enforceOneLineHeight(kind: WindowKind, win: BrowserWindow): void {
  const target = oneLineTargetHeight
  if (kind !== 'web' || !oneLineActive || target === null || win.isDestroyed()) return
  const bounds = win.getBounds()
  if (Math.abs(bounds.height - target) <= 4) return
  win.setBounds({ ...bounds, height: target })
  logTrace(`[one-line] 显示后重压 ${bounds.height} -> ${win.getBounds().height}`)
}

/**
 * 渲染层量出的一行文字高度（CSS px × 页面缩放 = DIP）回报入口。
 * 只在一行模式激活时生效；混合 DPI 双屏下 setBounds 可能被钳制，回读不符时补两次。
 */
export function applyOneLineHeight(height: number): void {
  const win = getWindow('web')
  if (!win || win.isDestroyed() || !oneLineActive || !Number.isFinite(height)) return
  const target = Math.round(Math.min(160, Math.max(16, height)))
  oneLineTargetHeight = target
  // 记住实测行高：下次启动直接用这个高度打开，不再等网页测完再缩
  const allBounds = getSettings().bounds ?? {}
  const savedWeb = allBounds.web
  if (savedWeb && savedWeb.oneLineHeight !== target) {
    setSettings({ bounds: { ...allBounds, web: { ...savedWeb, oneLineHeight: target } } })
  }
  // 隐藏期间量的行高：同步修正隐藏位置缓存，下次显示直接还原成行高，不闪一下高窗口
  if (!win.isVisible()) {
    const hidden = hiddenBounds.get('web')
    if (hidden) hiddenBounds.set('web', { ...hidden, height: target })
  }
  const apply = (): void => {
    if (win.isDestroyed() || !oneLineActive || oneLineTargetHeight !== target) return
    const bounds = win.getBounds()
    if (bounds.height === target) return
    win.setBounds({ ...bounds, height: target })
    logTrace(`[one-line] 压窗口 目标=${target} 实际=${win.getBounds().height}`)
  }
  apply()
  for (const delay of [120, 400]) {
    setTimeout(() => {
      if (win.isDestroyed() || !oneLineActive || oneLineTargetHeight !== target) return
      if (win.getBounds().height === target) return
      apply()
    }, delay)
  }
}

function applyOpacity(): void {
  // 去背景开启时窗口本身不压淡；透明度设成 1 会让透明窗口失效变黑，用 0.99
  const s = getSettings()
  const value = s.textOnly ? 0.99 : clampOpacity(s.opacity)
  for (const kind of VIEW_WINDOWS) {
    const win = getWindow(kind)
    if (win) win.setOpacity(value)
  }
}

export function applyAlwaysOnTop(value: boolean): void {
  for (const kind of VIEW_WINDOWS) {
    const win = getWindow(kind)
    if (!win) continue
    if (value) assertAlwaysOnTop(win)
    else win.setAlwaysOnTop(false)
  }
  // 设置窗口的置顶只是「显示时压过网页窗口」的临时状态，跟随总开关一起还原
  const setting = getWindow('setting')
  if (!setting) return
  if (!value) {
    setting.setAlwaysOnTop(false)
  } else if (setting.isVisible() && setting.isFocused()) {
    raiseSettingWindow(setting)
  }
}

export function applyAutoLaunch(value: boolean): void {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return
  // 未打包时 process.execPath 是 electron.exe：必须把应用目录作为参数带上，
  // 否则开机自启只会打开一个空的 Electron 进程。
  app.setLoginItemSettings({
    openAtLogin: value,
    args: app.isPackaged ? [] : [app.getAppPath()]
  })
}

subscribe((next: AppSettings, prev: AppSettings) => {
  broadcast(IPC.settingsChanged, next)
  if (next.opacity !== prev.opacity || next.textOnly !== prev.textOnly) applyOpacity()
  if (next.alwaysOnTop !== prev.alwaysOnTop) applyAlwaysOnTop(next.alwaysOnTop)
  if (next.autoLaunch !== prev.autoLaunch) applyAutoLaunch(next.autoLaunch)
  // 专注吸附模式与贴顶吸附共用 lineSnap 开关：开=收工具条并贴顶吸附，关=展开工具条
  if (next.lineSnap !== prev.lineSnap) applyOneLineMode(next.lineSnap)
})
