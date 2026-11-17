export type WindowKind = 'setting' | 'web'
export type ViewKind = Exclude<WindowKind, 'setting'>
export type WindowCommand = 'boss' | 'show' | 'toolbar' | 'focus-web'

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface AppSettings {
  // 通用
  autoLaunch: boolean
  bossKey: string
  focusKey: string
  builtinComboKeys: boolean
  // 网页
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
  // 窗口（只有一个浏览窗口，透明度合并为单一值）
  opacity: number
  alwaysOnTop: boolean
  hideOnBlur: boolean
  immersive: boolean
  settingsVersion: number
  bounds: Partial<Record<WindowKind, WindowBounds>>
}

export const VIEW_WINDOWS: ViewKind[] = ['web']

export const WINDOW_LABEL: Record<WindowKind, string> = {
  setting: '网页设置',
  web: '网页设置'
}

/** Electron accelerator 用 Return 表示回车；设置里保留用户熟悉的 Enter。 */
export function normalizeAccelerator(value: string): string {
  return value.replace(/\bEnter\b/g, 'Return')
}

export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

export const DEFAULT_SETTINGS: AppSettings = {
  autoLaunch: false,
  bossKey: 'Alt+/',
  focusKey: 'Alt+.',
  builtinComboKeys: true,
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
  opacity: 0.96,
  alwaysOnTop: true,
  hideOnBlur: true,
  immersive: true,
  // 当前配置版本的唯一事实来源；sanitize() 兼容旧版本号后总是改写为该值
  settingsVersion: 10,
  bounds: {}
}

export const IPC = {
  settingsGet: 'webpage-setting:settings-get',
  settingsSet: 'webpage-setting:settings-set',
  settingsChanged: 'webpage-setting:settings-changed',
  command: 'webpage-setting:command',
  windowOpen: 'webpage-setting:window-open',
  windowFocus: 'webpage-setting:window-focus',
  windowControl: 'webpage-setting:window-control',
  windowResize: 'webpage-setting:window-resize',
  windowResizeBy: 'webpage-setting:window-resize-by',
  windowMoveBy: 'webpage-setting:window-move-by',
  debugLog: 'webpage-setting:debug-log',
  hideAll: 'webpage-setting:hide-all',
  showAll: 'webpage-setting:show-all',
  toggleBoss: 'webpage-setting:toggle-boss',
  setOpacity: 'webpage-setting:set-opacity'
} as const
