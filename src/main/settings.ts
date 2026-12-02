import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_SETTINGS, OPACITY_MAX, OPACITY_MIN } from '../shared'
import type { AppSettings } from '../shared'

type Listener = (next: AppSettings, prev: AppSettings) => void

let cache: AppSettings | null = null
const listeners: Listener[] = []

/** 配置文件可能被手工改坏：非数字/超范围时回退默认值，避免 NaN 传进
 *  BrowserWindow 透明度、setZoomFactor 等接口导致启动异常或滚动失效。 */
function num(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function filePath(): string {
  return path.join(app.getPath('userData'), 'settings.json')
}

/** 改名前的旧数据目录（websetting），仅用于一次性迁移配置。 */
function legacyFilePath(): string {
  return path.join(path.dirname(app.getPath('userData')), 'websetting', 'settings.json')
}

/** 只保留当前版本认识的字段，顺带把旧配置迁移过来。 */
function sanitize(raw: unknown): AppSettings {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const next: AppSettings = {
    ...DEFAULT_SETTINGS,
    bounds: {}
  }
  const target = next as unknown as Record<string, unknown>
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
    if (key in source && source[key] !== undefined) target[key] = source[key]
  }

  // 旧版有独立的网页透明度，裁剪后统一为 opacity，优先保留用户最后调过的值
  if (typeof source.webOpacity === 'number' && Number.isFinite(source.webOpacity)) {
    next.opacity = Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, source.webOpacity))
  }
  if (!next.bounds || typeof next.bounds !== 'object') next.bounds = {}
  if (typeof next.webUrl !== 'string' || !next.webUrl.trim()) {
    next.webUrl = DEFAULT_SETTINGS.webUrl
  }
  if (next.userAgent !== 'desktop' && next.userAgent !== 'mobile') {
    next.userAgent = DEFAULT_SETTINGS.userAgent
  }
  for (const key of [
    'autoLaunch',
    'textOnly',
    'lineSnap',
    'autoScroll',
    'alwaysOnTop',
    'hideOnBlur',
    'authAutoStart',
    'bgEnabled',
    'showHistory'
  ] as const) {
    if (typeof next[key] !== 'boolean') next[key] = DEFAULT_SETTINGS[key]
  }
  // 阅读窗口关闭按钮行为：只接受 hide / quit，其余回退默认
  if (next.closeAction !== 'hide' && next.closeAction !== 'quit') {
    next.closeAction = DEFAULT_SETTINGS.closeAction
  }
  for (const key of ['bossKey', 'focusKey', 'settingKey', 'toolbarKey'] as const) {
    if (typeof next[key] !== 'string') next[key] = DEFAULT_SETTINGS[key]
  }
  next.opacity = num(next.opacity, OPACITY_MIN, OPACITY_MAX, DEFAULT_SETTINGS.opacity)
  next.webZoom = num(next.webZoom, 0.1, 5, DEFAULT_SETTINGS.webZoom)
  next.autoScrollSpeed = num(
    next.autoScrollSpeed,
    0.2,
    5,
    DEFAULT_SETTINGS.autoScrollSpeed
  )
  if (next.textOnlyMode !== 'removeBg' && next.textOnlyMode !== 'textOnly') {
    next.textOnlyMode = DEFAULT_SETTINGS.textOnlyMode
  }
  if (typeof next.textOnlyColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(next.textOnlyColor)) {
    next.textOnlyColor = DEFAULT_SETTINGS.textOnlyColor
  }
  next.textOnlyOpacity = num(
    next.textOnlyOpacity,
    0,
    100,
    DEFAULT_SETTINGS.textOnlyOpacity
  )
  next.authPort = num(next.authPort, 1024, 65535, DEFAULT_SETTINGS.authPort)
  for (const key of ['bgFrom', 'bgTo'] as const) {
    if (typeof next[key] !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(next[key])) {
      next[key] = DEFAULT_SETTINGS[key]
    }
  }
  // 一次性升级：工具条默认常驻 → 启动即收起；老板键 Alt+/；回到窗口键 Alt+.
  // Shift+方向键在 Windows 的 RegisterHotKey 下注册成功却不触发，故改用普通按键组合
  const version = Number(source.settingsVersion ?? 0)
  if (version < 9) {
    next.bossKey = DEFAULT_SETTINGS.bossKey
    next.focusKey = DEFAULT_SETTINGS.focusKey
  }
  // 一次性升级：内置组合键开关移除，改为五个可录入的全局快捷键；
  // 之前关闭了内置组合键的用户迁移后置空，保持原有行为
  if (version < 11) {
    const disabled = source.builtinComboKeys === false
    next.settingKey = disabled ? '' : DEFAULT_SETTINGS.settingKey
    next.toolbarKey = disabled ? '' : DEFAULT_SETTINGS.toolbarKey
  }
  // 点击窗口外自动隐藏：老配置没有该字段时沿用默认值
  if (typeof source.hideOnBlur !== 'boolean') next.hideOnBlur = true
  // v15：lineSnap 语义从「文字贴顶吸附」升级为「一行模式」总开关（压窗口+吸附一体）。
  // 旧配置里它是默认开启的贴顶吸附，直接沿会让老用户一启动就变成一行窗口，
  // 因此一次性重置为关闭，之后由用户自行开启。
  if (version < 15) next.lineSnap = false
  next.settingsVersion = 15
  return next
}

function load(): AppSettings {
  let raw: unknown = null
  try {
    raw = JSON.parse(fs.readFileSync(filePath(), 'utf8'))
  } catch {
    /* 首次运行没有配置文件 */
  }
  // 软件改名后 userData 目录从 websetting 变为 webpage-setting：
  // 新目录还没有配置时，尝试把旧目录的 settings.json 迁移过来，避免用户设置丢失。
  if (raw === null) {
    try {
      const legacy = legacyFilePath()
      if (fs.existsSync(legacy)) {
        raw = JSON.parse(fs.readFileSync(legacy, 'utf8'))
        console.log('[webpage-setting] 已从旧目录迁移配置:', legacy)
      }
    } catch (error) {
      console.error('[webpage-setting] 旧配置迁移失败:', error)
    }
  }
  const merged = sanitize(raw)
  // 回写规范化结果，清掉已经废弃的字段（下次启动不再重复迁移）
  try {
    fs.mkdirSync(path.dirname(filePath()), { recursive: true })
    fs.writeFileSync(filePath(), JSON.stringify(merged, null, 2), 'utf8')
  } catch (error) {
    console.error('[settings] write failed:', error)
  }
  return merged
}

export function getSettings(): AppSettings {
  if (!cache) cache = load()
  return cache
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  const prev = getSettings()
  const next: AppSettings = { ...prev, ...patch }
  // 地址栏允许清空重输；空值不要写盘，否则下次启动 webview 没有 src
  if (typeof next.webUrl === 'string') next.webUrl = next.webUrl.trim() || prev.webUrl
  cache = next
  try {
    fs.mkdirSync(path.dirname(filePath()), { recursive: true })
    fs.writeFileSync(filePath(), JSON.stringify(next, null, 2), 'utf8')
  } catch (error) {
    console.error('[settings] write failed:', error)
  }
  for (const listener of listeners) listener(next, prev)
  return next
}

export function subscribe(listener: Listener): () => void {
  listeners.push(listener)
  return () => {
    const index = listeners.indexOf(listener)
    if (index >= 0) listeners.splice(index, 1)
  }
}
