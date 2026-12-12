import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_SETTINGS, OPACITY_MAX, OPACITY_MIN } from '../shared'
import type { AppSettings, WindowSize } from '../shared'

type Listener = (next: AppSettings, prev: AppSettings) => void

let cache: AppSettings | null = null
const listeners: Listener[] = []

/** 配置文件可能被手工改坏；过滤非数字并限制范围，避免无效值进入渲染和缩放逻辑。 */
function num(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function filePath(): string {
  return path.join(app.getPath('userData'), 'settings.json')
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

  // 旧配置含窗口坐标；只迁移尺寸，避免重启后回到上次拖动的位置。
  const oldBounds = source.bounds as Partial<Record<'web' | 'panel', WindowSize>> | undefined
  next.bounds = {}
  for (const kind of ['web', 'panel'] as const) {
    const size = kind === 'panel' ? oldBounds?.panel : oldBounds?.web
    if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) continue
    next.bounds[kind] = {
      width: size.width,
      height: size.height,
      ...(kind === 'web' && typeof size.oneLineHeight === 'number' ? { oneLineHeight: size.oneLineHeight } : {})
    }
  }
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
    'showHistory'
  ] as const) {
    if (typeof next[key] !== 'boolean') next[key] = DEFAULT_SETTINGS[key]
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
  if (typeof next.textOnlyColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(next.textOnlyColor)) {
    next.textOnlyColor = DEFAULT_SETTINGS.textOnlyColor
  }
  next.textOnlyOpacity = num(
    next.textOnlyOpacity,
    0,
    100,
    DEFAULT_SETTINGS.textOnlyOpacity
  )
  const version = Number(source.settingsVersion ?? 0)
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
  // 更名后读取最近一版的配置目录，再回退到更早的目录，保留用户设置。
  if (raw === null) {
    for (const name of ['webpage-setting', 'websetting']) {
      const legacy = path.join(path.dirname(app.getPath('userData')), name, 'settings.json')
      try {
        if (fs.existsSync(legacy)) {
          raw = JSON.parse(fs.readFileSync(legacy, 'utf8'))
          console.log('[轻阅] 已从旧目录迁移配置:', legacy)
          break
        }
      } catch (error) {
        console.error('[轻阅] 旧配置迁移失败:', error)
      }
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
