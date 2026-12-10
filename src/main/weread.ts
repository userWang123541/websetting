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

const READER_COMPONENT_SCRIPT = `(() => {
  let node = document.querySelector('.readerControls');
  while (node) {
    let vm = node.__vue__;
    while (vm) {
      if (typeof vm.handleClickControls === 'function' && typeof vm.changeFontSize === 'function') {
        window.__webpageSettingReaderVm = vm;
        return true;
      }
      vm = vm.$parent;
    }
    node = node.parentElement;
  }
  return false;
})()`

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
  if (!await guest.executeJavaScript(READER_COMPONENT_SCRIPT)) throw new Error('微信读书阅读器尚未加载')
  const action = 'theme' in change
    ? `window.__webpageSettingReaderVm.handleClickControls('theme')`
    : `window.__webpageSettingReaderVm.changeFontSize(${change.fontSizeLevel})`
  await guest.executeJavaScript(`Promise.resolve(${action}).then(() => true)`)
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const result = await readWereadState(guest)
    const matches = 'theme' in change ? result.theme === change.theme : result.fontSizeLevel === change.fontSizeLevel
    if (matches) {
      if ('theme' in change) return result
      const ready = await guest.executeJavaScript(`window.__webpageSettingReaderVm.chapterContentState === 'DONE'`)
      if (ready) return result
    }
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
