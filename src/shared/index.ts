export type WindowKind = 'setting' | 'web'
export type ViewKind = Exclude<WindowKind, 'setting'>
export type WindowCommand = 'boss' | 'show' | 'toolbar' | 'focus-web'

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface Bookmark {
  name: string
  url: string
}

export interface AppSettings {
  // 通用
  autoLaunch: boolean
  bossKey: string
  destroyKey: string
  focusKey: string
  builtinComboKeys: boolean
  hideText: string
  // 网页
  homeUrl: string
  webUrl: string
  webZoom: number
  userAgent: 'desktop' | 'mobile'
  unstickHeader: boolean
  textFadeStrength: number
  /** 纯文字模式总开关 */
  textOnly: boolean
  /** 纯文字模式的处理方式 */
  textOnlyMode: 'removeBg' | 'textOnly'
  /** 纯文字模式的文字颜色（#rrggbb） */
  textOnlyColor: string
  /** 纯文字模式的文字透明度（0-100） */
  textOnlyOpacity: number
  /** 纯文字模式的文字描边：颜色按字色亮度自动取反，任何背景都清晰 */
  textOnlyOutline: boolean
  /** 小条模式整行显示：滚动吸附 + 自动把可视高度调成正好一行 */
  lineSnap: boolean
  /** 自动播放：按行匀速自动滚动网页 */
  autoScroll: boolean
  /** 自动播放速度，单位：行/秒 */
  autoScrollSpeed: number
  bookmarks: Bookmark[]
  history: string[]
  // 窗口（只有一个查看窗口，透明度合并为单一值）
  opacity: number
  alwaysOnTop: boolean
  hideOnBlur: boolean
  immersive: boolean
  settingsVersion: number
  bounds: Partial<Record<WindowKind, WindowBounds>>
}

export const VIEW_WINDOWS: ViewKind[] = ['web']

export const WINDOW_LABEL: Record<WindowKind, string> = {
  setting: '偏好设置',
  web: '网页模式'
}

/** Electron accelerator 用 Return 表示回车；设置里保留用户熟悉的 Enter。 */
export function normalizeAccelerator(value: string): string {
  return value.replace(/\bEnter\b/g, 'Return')
}

export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

export const DEFAULT_BOOKMARKS: Bookmark[] = [
  { name: '必应', url: 'https://www.bing.com' },
  { name: '微信读书', url: 'https://weread.qq.com' },
  { name: '知乎', url: 'https://www.zhihu.com' },
  { name: '百度', url: 'https://www.baidu.com' }
]

export const DEFAULT_SETTINGS: AppSettings = {
  autoLaunch: false,
  bossKey: 'Alt+/',
  destroyKey: 'Ctrl+Alt+Shift+X',
  focusKey: 'Alt+.',
  builtinComboKeys: true,
  hideText: '',
  homeUrl: 'https://www.bing.com',
  webUrl: 'https://www.bing.com',
  webZoom: 1,
  userAgent: 'desktop',
  unstickHeader: true,
  textFadeStrength: 60,
  textOnly: false,
  textOnlyMode: 'removeBg',
  textOnlyColor: '#ffffff',
  textOnlyOpacity: 100,
  textOnlyOutline: false,
  lineSnap: true,
  autoScroll: false,
  autoScrollSpeed: 1,
  bookmarks: DEFAULT_BOOKMARKS.map((item) => ({ ...item })),
  history: [],
  opacity: 0.96,
  alwaysOnTop: true,
  hideOnBlur: true,
  immersive: true,
  settingsVersion: 2,
  bounds: {}
}

export const IPC = {
  settingsGet: 'websetting:settings-get',
  settingsSet: 'websetting:settings-set',
  settingsChanged: 'websetting:settings-changed',
  command: 'websetting:command',
  windowOpen: 'websetting:window-open',
  windowFocus: 'websetting:window-focus',
  windowControl: 'websetting:window-control',
  windowResize: 'websetting:window-resize',
  windowResizeBy: 'websetting:window-resize-by',
  windowMoveBy: 'websetting:window-move-by',
  debugLog: 'websetting:debug-log',
  hideAll: 'websetting:hide-all',
  showAll: 'websetting:show-all',
  toggleBoss: 'websetting:toggle-boss',
  destroyAll: 'websetting:destroy-all',
  setOpacity: 'websetting:set-opacity',
  appInfo: 'websetting:app-info'
} as const

export interface AppInfo {
  version: string
  platform: string
  electron: string
  chrome: string
}
