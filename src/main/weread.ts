import { session } from 'electron'

/**
 * 微信读书登录态：不自己存账号，直接看默认会话里 weread 域的 Cookie。
 * 阅读窗口的 <webview> 与登录弹窗里的 webview 都用默认会话（未设 partition），
 * 扫码成功后 Cookie 由网页写入并由 Electron 自动落盘，重启后依然是登录态。
 */
export const WEREAD_URL = 'https://weread.qq.com'
/** 网页版登录成功后写入的用户标识 Cookie；有它即视为已登录。 */
const LOGIN_COOKIE = 'wr_vid'
const DOMAIN_SUFFIX = /(^|\.)weread\.qq\.com$/

let lastKnown: boolean | null = null
let notify: ((state: boolean) => void) | null = null
let timer: ReturnType<typeof setTimeout> | null = null

export async function wereadLoggedIn(): Promise<boolean> {
  try {
    const cookies = await session.defaultSession.cookies.get({ url: WEREAD_URL })
    return cookies.some((cookie) => cookie.name === LOGIN_COOKIE)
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
    const cookies = await session.defaultSession.cookies.get({ url: WEREAD_URL })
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
  void refresh(true)
}
