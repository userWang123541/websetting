import { BrowserWindow, ipcMain } from 'electron'
import { getSettings, setSettings } from './settings'
import { logTrace } from './mousehook'
import { getWindow, getOneLineHeight, applyOneLineHeight, hideAll, openPanel, openWindow, requestAppQuit, resolveAppQuit } from './windows'
import { IPC } from '../shared'
import type { AppSettings, WindowKind } from '../shared'
import { wereadLoggedIn, wereadLogout, wereadReadingGet, wereadReadingSet } from './weread'
import { sendCommand } from './windows'
import { activate, ensureActivated, isActivated } from './license'
import { registerAll } from './shortcuts'
import { installMouseHook } from './mousehook'
import { handleOutsideClick } from './windows'

const WINDOW_KINDS = new Set<string>(['panel', 'web'])
let licenseControlsReady = false

export function enableLicenseControls(): void {
  if (licenseControlsReady || !isActivated()) return
  registerAll()
  installMouseHook(handleOutsideClick)
  licenseControlsReady = true
}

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
  const requireLicense = (): void => {
    if (!isActivated()) throw new Error('请先输入兑换码激活轻阅')
  }
  ipcMain.handle(IPC.licenseStatus, async () => {
    const active = await ensureActivated()
    if (active) enableLicenseControls()
    return active
  })
  ipcMain.handle(IPC.licenseActivate, async (_event, code: unknown) => {
    if (typeof code !== 'string') throw new Error('请输入兑换码')
    await activate(code)
    enableLicenseControls()
    openPanel('/home')
  })
  ipcMain.handle(IPC.settingsGet, () => getSettings())
  ipcMain.handle(IPC.settingsSet, (_event, patch: Partial<AppSettings>) => {
    requireLicense()
    return setSettings(patch)
  })

  // 微信读书登录态：读默认会话 Cookie；退出即清掉 weread 域全部 Cookie
  ipcMain.handle(IPC.wereadStateGet, async () => {
    requireLicense()
    return { loggedIn: await wereadLoggedIn() }
  })
  ipcMain.handle(IPC.wereadLogout, () => { requireLicense(); return wereadLogout() })
  ipcMain.handle(IPC.wereadReadingGet, () => { requireLicense(); return wereadReadingGet() })
  ipcMain.handle(IPC.wereadReadingSet, async (_event, change: { theme: 'light' | 'dark' } | { fontSizeLevel: number }) => {
    requireLicense()
    const result = await wereadReadingSet(change)
    if ('fontSizeLevel' in change) sendCommand('refresh-line')
    return result
  })

  ipcMain.handle(IPC.windowOpen, (_event, kind: unknown) => {
    requireLicense()
    if (typeof kind !== 'string' || !WINDOW_KINDS.has(kind)) return
    const target = kind as WindowKind
    if (target === 'panel') return openPanel('/home')
    // 阅读窗口与首页面板可以同时存在；显示阅读窗口不能顺手关闭首页。
    return openWindow(target)
  })

  ipcMain.handle(IPC.windowControl, (event, action: 'hide' | 'close') => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    if (action === 'hide') hideAll()
    else if (action === 'close') void requestAppQuit(win)
  })
  ipcMain.handle(IPC.quitChoice, (event, choice: 'cancel' | 'quit') => {
    if (choice !== 'cancel' && choice !== 'quit') return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win) resolveAppQuit(win, choice)
  })
  // 自定义边缘缩放：透明窗口在 Windows 上被剥离 WS_THICKFRAME，系统边缘拖拽
  // 缩放不可用，改由渲染层边缘热区每次传增量，主进程基于当前 bounds 应用。
  // 不设最小宽高（用户要求），仅防御非正数导致窗口消失。
  ipcMain.handle(IPC.windowResizeBy, (event, edge: string, dx: number, dy: number) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return null
    // 单行专注：只允许改宽度，高度锁定为一行（渲染层在单行模式下也只渲染左右热区）
    const horizontalOnly = win === getWindow('web') && getSettings().lineSnap
    if (horizontalOnly && edge !== 'e' && edge !== 'w') return win.getBounds().height
    const safe = (value: number): number => (Number.isFinite(value) ? Math.round(value) : 0)
    const sx = safe(dx)
    const sy = horizontalOnly ? 0 : safe(dy)
    const b = win.getBounds()
    const width = b.width + (edge.includes('e') ? sx : edge.includes('w') ? -sx : 0)
    const height = horizontalOnly
      ? getOneLineHeight() ?? b.height
      : b.height + (edge.includes('s') ? sy : edge.includes('n') ? -sy : 0)
    if (width < 1 || height < 1) return null
    const x = edge.includes('w') ? b.x + sx : b.x
    const y = edge.includes('n') ? b.y + sy : b.y
    win.setBounds({ x, y, width, height })
    // 返回系统实际给的高度：透明无边框窗口有最小高度（实测 38 DIP），
    // 目标比它小时会被抬高，调用方需要拿实际值做后续判断。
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
  ipcMain.handle(IPC.oneLineFit, (_event, height: number | null, toolbarHeight = 0) => {
    applyOneLineHeight(height, toolbarHeight)
  })
  // 渲染层诊断日志：整行显示排查用，写入 trace.log
  ipcMain.on(IPC.debugLog, (_event, message: unknown) => logTrace(String(message)))

  // 抓取网页标题："我的站点"添加弹窗里输入网址后自动带出站点名。
  ipcMain.handle(IPC.fetchTitle, async (_event, rawUrl: string) => {
    requireLicense()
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
