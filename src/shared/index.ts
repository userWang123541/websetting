import { AUTH_IPC } from './auth'

export type WindowKind = 'setting' | 'web' | 'account'
export type ViewKind = Exclude<WindowKind, 'setting' | 'account'>
export type WindowCommand =
  | 'boss'
  | 'show'
  | 'toolbar'
  | 'show-toolbar'
  | 'focus-web'
  | 'show-home'
  | 'one-line-on'
  | 'one-line-off'
/** 首页/设置/我的共用的同一个面板窗口里的路由 */
export type PanelPath = '/home' | '/setting' | '/account'

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

/** 微信读书登录态（由主进程按默认会话 Cookie 判定） */
export interface WereadState {
  loggedIn: boolean
}

export interface AppSettings {
  // 通用
  autoLaunch: boolean
  bossKey: string
  focusKey: string
  settingKey: string
  toolbarKey: string
  // 网页
  webUrl: string
  webZoom: number
  userAgent: 'desktop' | 'mobile'
  /** 纯文字模式总开关 */
  textOnly: boolean
  /** 纯文字模式的处理方式 */
  textOnlyMode: 'removeBg' | 'textOnly'
  /** 纯文字模式的文字颜色（#rrggbb） */
  textOnlyColor: string
  /** 纯文字模式的文字透明度（0-100） */
  textOnlyOpacity: number
  /** 一行模式（与文字贴顶吸附一体）：把阅读窗口压到一行、滚动吸附并按整行收敛 */
  lineSnap: boolean
  /** 自动播放：按行匀速自动滚动网页 */
  autoScroll: boolean
  /** 自动播放速度，单位：行/秒 */
  autoScrollSpeed: number
  // 窗口（只有一个浏览窗口，透明度合并为单一值）
  opacity: number
  alwaysOnTop: boolean
  hideOnBlur: boolean
  /** 软件级关闭按钮行为：hide=隐藏到托盘（软件仍在后台，托盘可唤回），quit=退出整个应用（所有窗口随之关闭） */
  closeAction: 'hide' | 'quit'
  /** 首页是否显示「最近」阅读历史记录 */
  showHistory: boolean
  /** 纯文字模式的阅读背景：开启后文字后面铺一层渐变，而不是透出桌面 */
  bgEnabled: boolean
  /** 背景渐变起始色（#rrggbb） */
  bgFrom: string
  /** 背景渐变结束色（#rrggbb） */
  bgTo: string
  /** 本地用户服务端口；改地址后需重启应用 */
  authPort: number
  /** 是否随应用自动启动本地用户服务 */
  authAutoStart: boolean
  settingsVersion: number
  bounds: Partial<Record<WindowKind, WindowBounds>>
}

export const VIEW_WINDOWS: ViewKind[] = ['web']

export const WINDOW_LABEL: Record<WindowKind, string> = {
  setting: '网页设置',
  web: '网页设置',
  account: '账号中心'
}

/** Electron accelerator 用 Return 表示回车；设置里保留用户熟悉的 Enter。 */
export function normalizeAccelerator(value: string): string {
  return value.replace(/\bEnter\b/g, 'Return')
}

export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

/** 窗口透明度的合法范围：数据层 sanitize / clampOpacity 与两处 UI 滑块共用，
 *  避免各自硬编码 0.15 / 0.2 导致口径不一致。 */
export const OPACITY_MIN = 0.2
export const OPACITY_MAX = 1

export const DEFAULT_SETTINGS: AppSettings = {
  autoLaunch: false,
  bossKey: 'Alt+/',
  focusKey: 'Alt+.',
  settingKey: 'Ctrl+Alt+S',
  toolbarKey: 'Ctrl+Alt+T',
  webUrl: 'https://www.bing.com',
  webZoom: 1,
  userAgent: 'desktop',
  textOnly: false,
  textOnlyMode: 'removeBg',
  textOnlyColor: '#ffffff',
  textOnlyOpacity: 100,
  lineSnap: false,
  autoScroll: false,
  autoScrollSpeed: 1,
  opacity: 0.96,
  alwaysOnTop: true,
  hideOnBlur: true,
  closeAction: 'hide',
  showHistory: true,
  bgEnabled: false,
  bgFrom: '#f3e2ee',
  bgTo: '#dcf0e6',
  authPort: 18921,
  authAutoStart: true,
  // 当前配置版本的唯一事实来源；sanitize() 兼容旧版本号后总是改写为该值
  settingsVersion: 15,
  bounds: {}
}

export const IPC = {
  settingsGet: 'webpage-setting:settings-get',
  settingsSet: 'webpage-setting:settings-set',
  settingsChanged: 'webpage-setting:settings-changed',
  command: 'webpage-setting:command',
  windowOpen: 'webpage-setting:window-open',
  panelNavigate: 'webpage-setting:panel-navigate',
  panelRoute: 'webpage-setting:panel-route',
  windowControl: 'webpage-setting:window-control',
  windowResize: 'webpage-setting:window-resize',
  windowResizeBy: 'webpage-setting:window-resize-by',
  windowMoveBy: 'webpage-setting:window-move-by',
  debugLog: 'webpage-setting:debug-log',
  hideAll: 'webpage-setting:hide-all',
  showAll: 'webpage-setting:show-all',
  toggleBoss: 'webpage-setting:toggle-boss',
  setOpacity: 'webpage-setting:set-opacity',
  fetchTitle: 'webpage-setting:fetch-title',
  wereadStateGet: 'webpage-setting:weread-state-get',
  wereadState: 'webpage-setting:weread-state',
  wereadLogout: 'webpage-setting:weread-logout',
  ...AUTH_IPC
} as const

export { AUTH_IPC } from './auth'
export type { AuthState, AuthResponse, AuthApiCall } from './auth'
