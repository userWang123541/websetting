import { app, session, webContents } from 'electron'
import type { WebContents } from 'electron'
import type { WereadReadingPreferences } from '../shared'
import { getWindow } from './windows'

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

async function clickReaderButton(guest: WebContents, selector: string): Promise<void> {
  // 窄窗口的工具条在视口外，单行模式还会隐藏它。临时呈现原按钮，保留站点事件监听器。
  const point = await guest.executeJavaScript(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    if (!button) throw Error('微信读书控件尚未加载');
    const parent = button.parentNode, next = button.nextSibling;
    const host = document.createElement('div');
    host.popover = 'manual';
    host.style.cssText = 'position:fixed;inset:0 auto auto 0;margin:0;padding:0;border:0;opacity:0';
    document.body.append(host);
    host.append(button);
    host.showPopover();
    window.__wrButtonClick = new Promise(resolve => {
      function finish(received) {
        clearTimeout(timer);
        button.removeEventListener('click', onClick);
        if (button.parentNode === host) parent.insertBefore(button, next?.parentNode === parent ? next : null);
        host.remove();
        resolve(received);
      }
      function onClick() { queueMicrotask(() => finish(true)); }
      const timer = setTimeout(() => finish(false), 1500);
      button.addEventListener('click', onClick, { once: true });
    });
    const r = button.getBoundingClientRect();
    return { x: r.left + Math.min(8, r.width / 2), y: r.top + Math.min(8, r.height / 2) };
  })()`);
  const zoom = guest.getZoomFactor()
  const x = Math.round(point.x * zoom), y = Math.round(point.y * zoom)
  guest.sendInputEvent({ type: 'mouseMove', x, y })
  guest.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x, y })
  guest.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x, y })
  if (!await guest.executeJavaScript('Promise.resolve(window.__wrButtonClick).finally(() => { delete window.__wrButtonClick })')) {
    throw new Error('微信读书未收到设置点击')
  }
}

const FONT_DOTS = '.reader_font_control_slider_track_level_dot'

async function setReaderFont(guest: WebContents, level: number): Promise<void> {
  const isOpen = () => guest.executeJavaScript(`!!document.querySelector('${FONT_DOTS}')?.getBoundingClientRect().width`)
  const openedHere = !await isOpen()
  if (openedHere) await clickReaderButton(guest, '.readerControls .fontSizeButton')
  try {
    for (let i = 0; i < 20; i++) {
      if (await isOpen()) {
        await guest.executeJavaScript(`(() => {
          const dot = document.querySelectorAll('${FONT_DOTS}')[${level - 1}];
          const r = dot.getBoundingClientRect();
          dot.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
        })()`)
        await new Promise(resolve => setTimeout(resolve, 150))
        if ((await readWereadState(guest)).fontSizeLevel === level) return
      }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error('微信读书未应用所选字号')
  } finally {
    if (openedHere && await isOpen()) {
      await clickReaderButton(guest, '.readerControls .fontSizeButton')
      for (let i = 0; i < 20 && await isOpen(); i++) await new Promise(resolve => setTimeout(resolve, 50))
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
  const current = await readWereadState(guest)
  if ('theme' in change && current.theme === change.theme) return current
  if ('fontSizeLevel' in change && current.fontSizeLevel === change.fontSizeLevel) return current
  if ('theme' in change) await clickReaderButton(guest, '.readerControls button.white, .readerControls button.dark')
  else await setReaderFont(guest, change.fontSizeLevel)
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const result = await readWereadState(guest)
    const matches = 'theme' in change ? result.theme === change.theme : result.fontSizeLevel === change.fontSizeLevel
    if (result.available && matches) return result
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('微信读书阅读外观更新未生效')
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
