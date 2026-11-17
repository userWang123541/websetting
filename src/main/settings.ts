import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_BOOKMARKS, DEFAULT_SETTINGS } from '../shared'
import type { AppSettings } from '../shared'

type Listener = (next: AppSettings, prev: AppSettings) => void

let cache: AppSettings | null = null
const listeners: Listener[] = []

function filePath(): string {
  return path.join(app.getPath('userData'), 'settings.json')
}

/** 只保留当前版本认识的字段，顺带把旧配置迁移过来。 */
function sanitize(raw: unknown): AppSettings {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const next: AppSettings = {
    ...DEFAULT_SETTINGS,
    bookmarks: DEFAULT_BOOKMARKS.map((item) => ({ ...item })),
    history: [],
    bounds: {}
  }
  const target = next as unknown as Record<string, unknown>
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
    if (key in source && source[key] !== undefined) target[key] = source[key]
  }

  // 旧版有独立的网页透明度，裁剪后统一为 opacity，优先保留用户最后调过的值
  if (typeof source.webOpacity === 'number' && Number.isFinite(source.webOpacity)) {
    next.opacity = Math.min(1, Math.max(0.15, source.webOpacity))
  }
  if (next.destroyKey === 'Ctrl+Alt+X') next.destroyKey = DEFAULT_SETTINGS.destroyKey
  if (!Array.isArray(next.bookmarks)) next.bookmarks = DEFAULT_BOOKMARKS.map((item) => ({ ...item }))
  if (!Array.isArray(next.history)) next.history = []
  if (!next.bounds || typeof next.bounds !== 'object') next.bounds = {}
  if (next.textOnlyMode !== 'removeBg' && next.textOnlyMode !== 'textOnly') {
    next.textOnlyMode = DEFAULT_SETTINGS.textOnlyMode
  }
  if (typeof next.textOnlyColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(next.textOnlyColor)) {
    next.textOnlyColor = DEFAULT_SETTINGS.textOnlyColor
  }
  if (typeof next.textOnlyOpacity !== 'number' || !Number.isFinite(next.textOnlyOpacity)) {
    next.textOnlyOpacity = DEFAULT_SETTINGS.textOnlyOpacity
  }
  next.textOnlyOpacity = Math.min(100, Math.max(0, next.textOnlyOpacity))
  if (typeof next.textOnlyOutline !== 'boolean') next.textOnlyOutline = DEFAULT_SETTINGS.textOnlyOutline
  // 一次性升级：工具条默认常驻 → 启动即收起；老板键 Alt+/；回到窗口键 Alt+.
  // Shift+方向键在 Windows 的 RegisterHotKey 下注册成功却不触发，故改用普通按键组合
  const version = Number(source.settingsVersion ?? 0)
  if (version < 2) next.immersive = true
  if (version < 9) {
    next.bossKey = DEFAULT_SETTINGS.bossKey
    next.focusKey = DEFAULT_SETTINGS.focusKey
  }
  // 点击窗口外自动隐藏：老配置没有该字段时沿用默认值
  if (typeof source.hideOnBlur !== 'boolean') next.hideOnBlur = true
  next.settingsVersion = 10
  return next
}

function load(): AppSettings {
  let raw: unknown = null
  try {
    raw = JSON.parse(fs.readFileSync(filePath(), 'utf8'))
  } catch {
    /* 首次运行没有配置文件 */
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
