import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_SETTINGS } from '../shared'
import type { AppSettings } from '../shared'

type Listener = (next: AppSettings, prev: AppSettings) => void

let cache: AppSettings | null = null
const listeners: Listener[] = []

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
    next.opacity = Math.min(1, Math.max(0.15, source.webOpacity))
  }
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
  // 一次性升级：内置组合键开关移除，改为五个可录入的全局快捷键；
  // 之前关闭了内置组合键的用户迁移后置空，保持原有行为
  if (version < 11) {
    const disabled = source.builtinComboKeys === false
    next.settingKey = disabled ? '' : DEFAULT_SETTINGS.settingKey
    next.toolbarKey = disabled ? '' : DEFAULT_SETTINGS.toolbarKey
  }
  // 点击窗口外自动隐藏：老配置没有该字段时沿用默认值
  if (typeof source.hideOnBlur !== 'boolean') next.hideOnBlur = true
  next.settingsVersion = 11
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
