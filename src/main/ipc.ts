import { app, BrowserWindow, ipcMain } from 'electron'
import { getSettings, setSettings } from './settings'
import { logTrace, withHookSuspended } from './mousehook'
import {
  clampOpacity,
  getWindow,
  hideAll,
  openPanel,
  openWindow,
  showAll,
  toggleBoss
} from './windows'
import { IPC } from '../shared'
import type { AppSettings, PanelPath, WindowKind } from '../shared'
import { wereadLoggedIn, wereadLogout } from './weread'

export function registerIpc(): void {
  ipcMain.handle(IPC.settingsGet, () => getSettings())
  ipcMain.handle(IPC.settingsSet, (_event, patch: Partial<AppSettings>) => setSettings(patch))

  // 微信读书登录态：读默认会话 Cookie；退出即清掉 weread 域全部 Cookie
  ipcMain.handle(IPC.wereadStateGet, async () => ({ loggedIn: await wereadLoggedIn() }))
  ipcMain.handle(IPC.wereadLogout, () => wereadLogout())

  ipcMain.handle(IPC.windowOpen, (_event, kind: WindowKind) => {
    // 首页/设置/我的都塞进同一个面板窗口；只有阅读窗口是独立的
    if (kind === 'setting') return openPanel('/setting')
    if (kind === 'account') return openPanel('/account')
    if (kind === 'web') {
      const panel = getWindow('account')
      if (panel && panel.isVisible()) panel.hide()
    }
    return openWindow(kind)
  })
  ipcMain.handle(IPC.panelNavigate, (_event, path: PanelPath) => openPanel(path))
  ipcMain.handle(IPC.hideAll, () => hideAll())
  ipcMain.handle(IPC.showAll, () => showAll())
  ipcMain.handle(IPC.toggleBoss, () => toggleBoss())

  ipcMain.handle(IPC.setOpacity, (event, value: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      // 纯文字模式开启时窗口本身不压淡；透明度 1 会让透明窗口失效变黑，用 0.99
      withHookSuspended(() => win.setOpacity(getSettings().textOnly ? 0.99 : clampOpacity(value)))
    }
  })
  ipcMain.handle(IPC.windowControl, (event, action: 'hide' | 'close') => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    withHookSuspended(() => {
      if (action === 'hide') win.hide()
      else if (getSettings().closeAction === 'quit') {
        // 关闭按钮行为=退出应用：整个软件退出，所有窗口（含阅读窗口）随之关闭
        app.quit()
      } else {
        // 默认隐藏到托盘：软件退到后台保留登录态与阅读进度，托盘可唤回。
        // 对所有窗口统一生效——这是软件级行为，不是某个窗口自己的行为。
        win.hide()
      }
    })
  })
  ipcMain.handle(IPC.windowResize, (event, width: number, height: number, target?: 'web' | 'panel') => {
    // target=panel：调整当前设置页所在的面板窗口（软件窗口尺寸）；
    // 默认 web：调整阅读窗口（网页窗口尺寸）
    const win = target === 'panel' ? BrowserWindow.fromWebContents(event.sender) : getWindow('web')
    if (!win || win.isDestroyed()) return
    const w = Number.isFinite(width) ? Math.round(width) : 0
    const h = Number.isFinite(height) ? Math.round(height) : 0
    if (w < 1 || h < 1) return
    const bounds = win.getBounds()
    withHookSuspended(() => {
      win.setBounds({ ...bounds, width: w, height: h })
    })
  })
  // 自定义边缘缩放：透明窗口在 Windows 上被剥离 WS_THICKFRAME，系统边缘拖拽
  // 缩放不可用，改由渲染层边缘热区每次传增量，主进程基于当前 bounds 应用。
  // 不设最小宽高（用户要求），仅防御非正数导致窗口消失。
  ipcMain.handle(IPC.windowResizeBy, (event, edge: string, dx: number, dy: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return null
    const safe = (value: number): number => (Number.isFinite(value) ? Math.round(value) : 0)
    const sx = safe(dx)
    const sy = safe(dy)
    const b = win.getBounds()
    const width = b.width + (edge.includes('e') ? sx : edge.includes('w') ? -sx : 0)
    const height = b.height + (edge.includes('s') ? sy : edge.includes('n') ? -sy : 0)
    if (width < 1 || height < 1) return null
    const x = edge.includes('w') ? b.x + sx : b.x
    const y = edge.includes('n') ? b.y + sy : b.y
    withHookSuspended(() => {
      win.setBounds({ x, y, width, height })
    })
    // 返回实际高度：混合 DPI 双屏下 Windows 可能钳制 setBounds（实测副屏
    // 100% 时窗口被钉在 71px），渲染层据此判断"调不动"并改用滚动对齐，
    // 否则会一直以为调成功、反复凑整行，底部永远露半行。
    return win.getBounds().height
  })
  // 增量移动：每次基于当前 bounds 偏移，无需维护拖动状态或定时器
  ipcMain.handle(IPC.windowMoveBy, (event, dx: number, dy: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    const sx = Number.isFinite(dx) ? Math.round(dx) : 0
    const sy = Number.isFinite(dy) ? Math.round(dy) : 0
    if (!sx && !sy) return
    const bounds = win.getBounds()
    withHookSuspended(() => {
      win.setPosition(bounds.x + sx, bounds.y + sy)
    })
  })
  // 渲染层诊断日志：整行显示排查用，写入 trace.log
  ipcMain.on(IPC.debugLog, (_event, message: unknown) => logTrace(String(message)))

  // 抓取网页标题："我的站点"添加弹窗里输入网址后自动带出站点名。
  ipcMain.handle(IPC.fetchTitle, async (_event, rawUrl: string) => {
    const url = typeof rawUrl === 'string' ? rawUrl.trim() : ''
    if (!/^https?:\/\//i.test(url)) return ''
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8000)
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          redirect: 'follow',
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36' }
        })
        const html = await response.text()
        const escaped = html.slice(0, 200 * 1024)
        const og = escaped.match(/<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i)
        const ogContent = og?.[1]?.trim()
        if (ogContent) return decodeEntities(ogContent)
        const title = escaped.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim()
        return title ? decodeEntities(title) : ''
      } finally {
        clearTimeout(timer)
      }
    } catch {
      return ''
    }
  })
}

/** 反转 &amp; &lt; &gt; &quot; &#39; 等常见 HTML 实体（数值实体也一并处理）。 */
function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}
