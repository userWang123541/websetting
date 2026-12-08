import { BrowserWindow, ipcMain } from 'electron'
import { getSettings, setSettings } from './settings'
import { logTrace } from './mousehook'
import { clampOpacity, getWindow, applyOneLineHeight, hideAll, openPanel, openWindow, requestAppQuit, resolveAppQuit } from './windows'
import { IPC } from '../shared'
import type { AppSettings, PanelPath, WindowKind } from '../shared'
import { wereadLoggedIn, wereadLogout } from './weread'

const WINDOW_KINDS = new Set<string>(['setting', 'account', 'web'])
const PANEL_PATHS = new Set<string>(['/home', '/setting', '/account'])

/** fetchTitle 只抓取公网站点：拒绝本机/环回/内网/链路本地等地址（SSRF 防护）。 */
function isBlockedHost(rawHost: string): boolean {
  // WHATWG URL 的 IPv6 hostname 带方括号
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === '::' || host === '::1' || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  const parts = host.split('.')
  if (parts.length === 4 && parts.every((part) => /^\d+$/.test(part))) {
    const [a, b] = parts.map(Number)
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true // 运营商级 NAT
    if (a >= 224) return true // 组播/保留段
  }
  // IPv6 唯一本地 fc00::/7、链路本地 fe80::/10
  if (/^f[cd]/.test(host) || /^fe[89ab]/.test(host)) return true
  // IPv4 映射的 IPv6：Node 会规范化为 ::ffff:7f00:1 这类形式
  if (host.startsWith('::ffff:')) {
    const hi = parseInt(host.slice(7).split(':')[0] ?? '', 16)
    if (hi === 0x7f00 || hi === 0xc0a8 || hi === 0xa9fe || (hi & 0xff00) === 0x0a00 || (hi >= 0xac10 && hi <= 0xac1f)) return true
  }
  return false
}

export function registerIpc(): void {
  ipcMain.handle(IPC.settingsGet, () => getSettings())
  ipcMain.handle(IPC.settingsSet, (_event, patch: Partial<AppSettings>) => setSettings(patch))

  // 微信读书登录态：读默认会话 Cookie；退出即清掉 weread 域全部 Cookie
  ipcMain.handle(IPC.wereadStateGet, async () => ({ loggedIn: await wereadLoggedIn() }))
  ipcMain.handle(IPC.wereadLogout, () => wereadLogout())

  ipcMain.handle(IPC.windowOpen, (_event, kind: unknown) => {
    if (typeof kind !== 'string' || !WINDOW_KINDS.has(kind)) return
    const target = kind as WindowKind
    // 首页/设置/我的都塞进同一个面板窗口；只有阅读窗口是独立的
    if (target === 'setting') return openPanel('/setting')
    if (target === 'account') return openPanel('/account')
    if (target === 'web') {
      const panel = getWindow('account')
      if (panel && panel.isVisible()) panel.hide()
    }
    return openWindow(target)
  })
  ipcMain.handle(IPC.panelNavigate, (_event, path: unknown) => {
    if (typeof path !== 'string' || !PANEL_PATHS.has(path)) return
    openPanel(path as PanelPath)
  })

  ipcMain.handle(IPC.setOpacity, (event, value: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      // 去背景开启时窗口本身不压淡；透明度 1 会让透明窗口失效变黑，用 0.99
      win.setOpacity(getSettings().textOnly ? 0.99 : clampOpacity(value))
    }
  })
  ipcMain.handle(IPC.windowControl, (event, action: 'hide' | 'close') => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    if (action === 'hide') hideAll()
    else if (action === 'close') void requestAppQuit(win)
  })
  ipcMain.handle(IPC.quitChoice, (event, choice: 'cancel' | 'quit' | 'tray', remember: boolean) => {
    if (choice !== 'cancel' && choice !== 'quit' && choice !== 'tray') return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win) resolveAppQuit(win, choice, remember === true)
  })
  ipcMain.handle(IPC.windowResize, (event, width: number, height: number, target?: 'web' | 'panel') => {
    // target=panel：调整当前设置页所在的面板窗口（软件窗口尺寸）；
    // 默认 web：调整阅读窗口（网页窗口尺寸）
    const win = target === 'panel' ? BrowserWindow.fromWebContents(event.sender) : getWindow('web')
    if (!win || win.isDestroyed()) return
    if (win === getWindow('web') && getSettings().lineSnap) return
    const w = Number.isFinite(width) ? Math.round(width) : 0
    const h = Number.isFinite(height) ? Math.round(height) : 0
    if (w < 1 || h < 1) return
    const bounds = win.getBounds()
    win.setBounds({ ...bounds, width: w, height: h })
  })
  // 自定义边缘缩放：透明窗口在 Windows 上被剥离 WS_THICKFRAME，系统边缘拖拽
  // 缩放不可用，改由渲染层边缘热区每次传增量，主进程基于当前 bounds 应用。
  // 不设最小宽高（用户要求），仅防御非正数导致窗口消失。
  ipcMain.handle(IPC.windowResizeBy, (event, edge: string, dx: number, dy: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return null
    if (win === getWindow('web') && getSettings().lineSnap) return win.getBounds().height
    const safe = (value: number): number => (Number.isFinite(value) ? Math.round(value) : 0)
    const sx = safe(dx)
    const sy = safe(dy)
    const b = win.getBounds()
    const width = b.width + (edge.includes('e') ? sx : edge.includes('w') ? -sx : 0)
    const height = b.height + (edge.includes('s') ? sy : edge.includes('n') ? -sy : 0)
    if (width < 1 || height < 1) return null
    const x = edge.includes('w') ? b.x + sx : b.x
    const y = edge.includes('n') ? b.y + sy : b.y
    win.setBounds({ x, y, width, height })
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
    win.setPosition(bounds.x + sx, bounds.y + sy)
  })
  // 一行模式：渲染层量出真实行距后回报，由主进程把阅读窗口压到一行高
  ipcMain.handle(IPC.oneLineFit, (_event, height: number) => {
    applyOneLineHeight(height)
  })
  // 渲染层诊断日志：整行显示排查用，写入 trace.log
  ipcMain.on(IPC.debugLog, (_event, message: unknown) => logTrace(String(message)))

  // 抓取网页标题："我的站点"添加弹窗里输入网址后自动带出站点名。
  ipcMain.handle(IPC.fetchTitle, async (_event, rawUrl: string) => {
    const url = typeof rawUrl === 'string' ? rawUrl.trim() : ''
    if (!/^https?:\/\//i.test(url)) return ''
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return ''
    }
    if (isBlockedHost(parsed.hostname)) return ''
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8000)
      try {
        const response = await fetch(parsed.href, {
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
