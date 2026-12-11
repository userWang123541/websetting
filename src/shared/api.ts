import type { AppSettings, PanelPath, WereadReadingPreferences, WereadState, WindowCommand, WindowKind } from './index'
import type { AuthApiCall, AuthResponse, AuthState } from './auth'

export interface WebpageSettingApi {
  getSettings(): Promise<AppSettings>
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  onSettingsChange(cb: (settings: AppSettings) => void): () => void
  onCommand(cb: (command: WindowCommand) => void): () => void

  openWindow(kind: WindowKind): Promise<void>
  /** 主进程切换面板窗口内的首页/设置/我的路由时通知渲染层 */
  onPanelRoute(cb: (path: PanelPath) => void): () => void

  windowControl(action: 'hide' | 'close'): Promise<void>
  quitChoice(choice: 'cancel' | 'quit'): Promise<void>
  /** 按边缘方向增量缩放当前窗口（edge 含 n/s/e/w 组合，如 'ne'）。
   *  返回调整后的实际窗口高度（DIP）；null 表示窗口已关闭或尺寸非法。 */
  resizeWindowBy(edge: string, dx: number, dy: number): Promise<number | null>
  moveWindowBy(dx: number, dy: number): Promise<void>
  /** 一行模式：正文行高与可选工具条高度（DIP）；null 使用未选书高度。 */
  oneLineFit(height: number | null, toolbarHeight?: number): Promise<void>
  /** 把一行诊断信息写进 trace.log（整行显示调试用）。 */
  debugLog(message: string): void
  /** 抓取网页标题（跟随重定向，失败时返回空串），用于"我的站点"自动搜索站点名。 */
  fetchSiteTitle(url: string): Promise<string>

  // 微信读书登录态：按默认会话 Cookie 判定；变化时主进程主动推送
  wereadGetState(): Promise<WereadState>
  onWereadState(cb: (state: WereadState) => void): () => void
  wereadLogout(): Promise<void>
  wereadReadingGet(): Promise<WereadReadingPreferences>
  wereadReadingSet(change: { theme: 'light' | 'dark' } | { fontSizeLevel: number }): Promise<WereadReadingPreferences>

  // 账号 / 会员 / 支付
  authGetState(): Promise<AuthState>
  authApi<T = unknown>(call: AuthApiCall): Promise<AuthResponse<T>>
  onAuthStateChange(cb: (state: AuthState) => void): () => void
  /** 登录/注册成功后：面板切到首页 */
  authOpenWeb(): Promise<void>
  logout(): Promise<void>
}
