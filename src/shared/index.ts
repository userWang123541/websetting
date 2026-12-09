import { AUTH_IPC } from './auth'

/** 窗口种类：web = 阅读窗口；account = 面板窗口（首页/设置/我的共用，内部切路由） */
export type WindowKind = 'web' | 'account'
export type WindowCommand =
  | 'boss'
  | 'show'
  | 'toolbar'
  | 'focus-web'
  | 'one-line-on'
  | 'one-line-off'
  | 'refresh-line'
  | 'refresh-weread-ui'
/** 首页/设置/我的共用的同一个面板窗口里的路由 */
export type PanelPath = '/home' | '/setting' | '/account'

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
  /** 单行专注窗口高度：由网页排版自动测得 */
  oneLineHeight?: number
}

/** 微信读书登录态（由主进程按默认会话 Cookie 判定） */
export interface WereadState {
  loggedIn: boolean
}

export interface WereadReadingPreferences {
  available: boolean
  error?: string
  theme: 'light' | 'dark' | null
  fontSizeLevel: number | null
  fontSizeLevelCount: number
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
  /** 去背景开关：网页背景透明，保留图片等内容；内部键名沿用 textOnly 以兼容旧配置 */
  textOnly: boolean
  /** 去背景的文字颜色（#rrggbb） */
  textOnlyColor: string
  /** 去背景的文字透明度（0-100） */
  textOnlyOpacity: number
  /** 一行模式（与文字贴顶吸附一体）：把阅读窗口压到一行、滚动吸附并按整行收敛 */
  lineSnap: boolean
  /** 自动播放：按行匀速自动滚动网页 */
  autoScroll: boolean
  /** 自动播放速度，单位：行/秒 */
  autoScrollSpeed: number
  // 阅读内容透明度；窗口控件保持清晰
  opacity: number
  alwaysOnTop: boolean
  hideOnBlur: boolean
  /** 首页是否显示「最近」阅读历史记录 */
  showHistory: boolean
  /** 本地用户服务端口；改地址后需重启应用 */
  authPort: number
  /** 是否随应用自动启动本地用户服务 */
  authAutoStart: boolean
  settingsVersion: number
  bounds: Partial<Record<WindowKind, WindowBounds>>
}

/** Electron accelerator 用 Return 表示回车；设置里保留用户熟悉的 Enter。 */
export function normalizeAccelerator(value: string): string {
  return value.replace(/\bEnter\b/g, 'Return')
}

export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

/** 阅读内容透明度的合法范围，由设置层和设置页滑块共用。 */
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
  textOnlyColor: '#ffffff',
  textOnlyOpacity: 100,
  lineSnap: false,
  autoScroll: false,
  autoScrollSpeed: 1,
  opacity: 0.96,
  alwaysOnTop: true,
  hideOnBlur: true,
  showHistory: true,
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
  panelRoute: 'webpage-setting:panel-route',
  windowControl: 'webpage-setting:window-control',
  quitChoice: 'webpage-setting:quit-choice',
  windowResizeBy: 'webpage-setting:window-resize-by',
  windowMoveBy: 'webpage-setting:window-move-by',
  /** 渲染层 → 主进程：一行模式把阅读窗口压到指定高度（DIP） */
  oneLineFit: 'webpage-setting:one-line-fit',
  debugLog: 'webpage-setting:debug-log',
  fetchTitle: 'webpage-setting:fetch-title',
  wereadStateGet: 'webpage-setting:weread-state-get',
  wereadState: 'webpage-setting:weread-state',
  wereadLogout: 'webpage-setting:weread-logout',
  wereadReadingGet: 'webpage-setting:weread-reading-get',
  wereadReadingSet: 'webpage-setting:weread-reading-set',
  ...AUTH_IPC
} as const

export type { AuthState, AuthResponse, AuthApiCall } from './auth'
