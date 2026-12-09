import { app, session, webContents } from 'electron'
import type { WebContents } from 'electron'
import type { WereadReadingPreferences } from '../shared'
import { getSettings } from './settings'
import { getWindow, sendCommand } from './windows'

/**
 * 微信读书登录态：不自己存账号，直接看默认会话里 weread 域的 Cookie。
 * 阅读窗口的 <webview> 与登录弹窗里的 webview 都用默认会话（未设 partition），
 * 扫码成功后 Cookie 由网页写入并由 Electron 自动落盘，重启后依然是登录态。
 */
export const WEREAD_URL = 'https://weread.qq.com'
const EMPTY_READING: WereadReadingPreferences = {
  available: false, theme: null, fontSizeLevel: null, fontSizeLevelCount: 0
}
const WEREAD_FONT_SIZE_LEVEL_COUNT = 7

function readerGuest() {
  const reader = getWindow('web')
  if (!reader) return null
  return webContents.getAllWebContents().find((guest) => {
    if (guest.getType() !== 'webview' || guest.hostWebContents?.id !== reader.webContents.id) return false
    try {
      const url = new URL(guest.getURL())
      return url.hostname === 'weread.qq.com' && url.pathname.startsWith('/web/reader/')
    } catch {
      return false
    }
  }) ?? null
}

const RESTORE_WEREAD_UI_SCRIPT = `(() => {
  const key = '__webpage_setting_hide_weread_ui';
  const state = window[key];
  if (!state) return false;
  try { state.observer?.disconnect(); } catch {}
  if (state.timer) clearInterval(state.timer);
  for (const el of state.hidden || []) {
    try {
      if (el.__wsHidePrev) el.style.setProperty('display', el.__wsHidePrev, 'important');
      else el.style.removeProperty('display');
      delete el.__wsHidePrev;
    } catch {}
  }
  if (state.sheet && document.adoptedStyleSheets) {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== state.sheet);
  }
  window[key] = null;
  return true;
})()`

const READ_WEREAD_STATE_SCRIPT = `(() => {
  const level = document.body.className.match(/wr_reader_font_size_level_(\\d+)/);
  return {
    available: document.body.classList.contains('wr_page_reader'),
    theme: document.body.classList.contains('wr_whiteTheme') ? 'light' : 'dark',
    fontSizeLevel: level ? Number(level[1]) : null,
    fontSizeLevelCount: ${WEREAD_FONT_SIZE_LEVEL_COUNT}
  };
})()`

async function readWereadState(guest: WebContents): Promise<WereadReadingPreferences> {
  return await guest.executeJavaScript(READ_WEREAD_STATE_SCRIPT) as WereadReadingPreferences
}

async function prepareWereadInput(guest: WebContents): Promise<void> {
  const readerWindow = getWindow('web')
  if (readerWindow && !readerWindow.isDestroyed()) {
    // 面板窗口与阅读窗口可以同时可见，但面板获得焦点时，guest 仅调用 focus() 不会重新激活宿主窗口。
    // 先激活宿主，再把焦点交给 guest，sendInputEvent 才会沿着真实阅读页的输入链路处理。
    if (!readerWindow.isVisible()) readerWindow.show()
    readerWindow.focus()
    readerWindow.webContents.focus()
  }
  guest.focus()
  await new Promise((resolve) => setTimeout(resolve, 80))
}

async function clickWereadRect(guest: WebContents, rect: { x: number; y: number }): Promise<void> {
  await prepareWereadInput(guest)
  const x = Math.round(rect.x)
  const y = Math.round(rect.y)
  guest.sendInputEvent({ type: 'mouseMove', x, y })
  guest.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
  guest.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  await new Promise((resolve) => setTimeout(resolve, 350))
}

async function dragWereadRect(guest: WebContents, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await prepareWereadInput(guest)
  const startX = Math.round(from.x)
  const startY = Math.round(from.y)
  const endX = Math.round(to.x)
  const endY = Math.round(to.y)
  guest.sendInputEvent({ type: 'mouseMove', x: startX, y: startY })
  guest.sendInputEvent({ type: 'mouseDown', x: startX, y: startY, button: 'left', clickCount: 1 })
  for (let step = 1; step <= 8; step += 1) {
    guest.sendInputEvent({
      type: 'mouseMove',
      x: Math.round(startX + (endX - startX) * step / 8),
      y: Math.round(startY + (endY - startY) * step / 8)
    })
  }
  guest.sendInputEvent({ type: 'mouseUp', x: endX, y: endY, button: 'left', clickCount: 1 })
  await new Promise((resolve) => setTimeout(resolve, 500))
}

async function restoreWereadUi(guest: WebContents): Promise<void> {
  await guest.executeJavaScript(RESTORE_WEREAD_UI_SCRIPT).catch(() => undefined)
}

async function locateWereadControl(guest: WebContents, selector: string): Promise<{ x: number; y: number } | null> {
  return await guest.executeJavaScript(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    return rect.width && rect.height ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
  })()`) as { x: number; y: number } | null
}

async function locateWereadFontDot(guest: WebContents, level: number): Promise<{ x: number; y: number } | null> {
  return await guest.executeJavaScript(`(() => {
    const nodes = [...document.querySelectorAll('.reader_font_control_slider_track_level_dot')];
    const node = nodes[${level - 1}];
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    return rect.width && rect.height ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
  })()`) as { x: number; y: number } | null
}

export async function wereadReadingGet(): Promise<WereadReadingPreferences> {
  const guest = readerGuest()
  if (!guest) return EMPTY_READING
  try {
    return await readWereadState(guest)
  } catch (error) {
    return {
      ...EMPTY_READING,
      error: error instanceof Error ? error.message : '微信读书阅读设置读取失败'
    }
  }
}

export async function wereadReadingSet(
  change: { theme: 'light' | 'dark' } | { fontSizeLevel: number }
): Promise<WereadReadingPreferences> {
  const guest = readerGuest()
  if (!guest) throw new Error('请先打开微信读书的阅读页面')
  if ('theme' in change && change.theme !== 'light' && change.theme !== 'dark') throw new Error('主题值无效')
  if ('fontSizeLevel' in change && (!Number.isInteger(change.fontSizeLevel) || change.fontSizeLevel < 1 || change.fontSizeLevel > WEREAD_FONT_SIZE_LEVEL_COUNT)) throw new Error('字号值无效')
  const readerWindow = getWindow('web')
  const originalBounds = readerWindow?.getBounds()
  const panelWindow = getWindow('account')
  if (readerWindow && originalBounds && getSettings().lineSnap) {
    readerWindow.setBounds({ ...originalBounds, height: Math.max(originalBounds.height, 600) })
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  await restoreWereadUi(guest)
  try {
    if ('theme' in change) {
      const state = await readWereadState(guest)
      if (state.theme !== change.theme) {
        const rect = await locateWereadControl(guest, '.readerControls button.dark, .readerControls button.white')
        if (!rect) throw new Error('微信读书主题按钮尚未加载')
        await clickWereadRect(guest, rect)
      }
    } else {
      const state = await readWereadState(guest)
      if (state.fontSizeLevel === null) throw new Error('微信读书字号尚未加载')
      const fontButton = await locateWereadControl(guest, '.readerControls .fontSizeButton')
      if (!fontButton) throw new Error('微信读书字号按钮尚未加载')
      await clickWereadRect(guest, fontButton)
      const currentDot = await locateWereadFontDot(guest, state.fontSizeLevel)
      const dot = await locateWereadFontDot(guest, change.fontSizeLevel)
      if (!currentDot || !dot) throw new Error('微信读书字号滑块尚未加载')
      await dragWereadRect(guest, currentDot, dot)
    }
    const result = await readWereadState(guest)
    if ('theme' in change && result.theme !== change.theme) throw new Error('微信读书主题切换未生效')
    if ('fontSizeLevel' in change && result.fontSizeLevel !== change.fontSizeLevel) throw new Error('微信读书字号切换未生效')
    return result
  } finally {
    if (readerWindow && originalBounds && !readerWindow.isDestroyed()) readerWindow.setBounds(originalBounds)
    if (getSettings().lineSnap) sendCommand('refresh-weread-ui')
    // 设置操作结束后把交互权还给面板，避免用户看到面板却无法继续点击。
    if (panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()) panelWindow.focus()
  }
}
/** 只认这两个实际登录凭证：wr_skey 是会话 key，wr_rt 是长效票据。 */
const LOGIN_COOKIES = new Set(['wr_skey', 'wr_rt'])
const DOMAIN_SUFFIX = /(^|\.)weread\.qq\.com$/

let lastKnown: boolean | null = null
let notify: ((state: boolean) => void) | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let watching = false

export async function wereadLoggedIn(): Promise<boolean> {
  try {
    const cookies = await session.defaultSession.cookies.get({ domain: 'weread.qq.com' })
    const valid = cookies.filter((cookie) => !!cookie.value && DOMAIN_SUFFIX.test(cookie.domain || ''))
    // 有会话凭证才算登录；wr_vid 只是用户 ID，退出后可能残留，不能单靠它判断。
    return valid.some((cookie) => LOGIN_COOKIES.has(cookie.name))
  } catch {
    return false
  }
}

/** 重新读一次 Cookie；状态有变化（或 force）时通知渲染层。 */
async function refresh(force = false): Promise<void> {
  const now = await wereadLoggedIn()
  if (force || now !== lastKnown) {
    lastKnown = now
    notify?.(now)
  }
}

/** 退出登录：清掉 weread 域下的全部 Cookie（wr_vid / wr_skey 等）。 */
export async function wereadLogout(): Promise<void> {
  try {
    const cookies = await session.defaultSession.cookies.get({ domain: 'weread.qq.com' })
    await Promise.all(
      cookies
        .filter((cookie) => DOMAIN_SUFFIX.test(cookie.domain || ''))
        .map((cookie) => session.defaultSession.cookies.remove(WEREAD_URL, cookie.name))
    )
  } catch (error) {
    console.error('[weread] logout failed:', error)
  }
  await refresh(true)
}

/** app ready 后调用一次：挂 Cookie 变更监听，并把变化推给回调。 */
export function watchWeread(send: (loggedIn: boolean) => void): void {
  if (watching) {
    notify = send
    void refresh(true)
    return
  }
  watching = true
  notify = send
  session.defaultSession.cookies.on('changed', (_event, cookie) => {
    if (!DOMAIN_SUFFIX.test(cookie.domain || '')) return
    // 一次登录会连续写多枚 Cookie，合并成一次检查
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void refresh()
    }, 150)
  })
  // Cookie 事件可能发生在面板窗口还没挂载监听的时候，回到窗口和定时都补一次复检。
  app.on('browser-window-focus', () => void refresh())
  setInterval(() => void refresh(), 30_000)
  void refresh(true)
}
