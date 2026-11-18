import { globalShortcut } from 'electron'
import { getSettings, subscribe } from './settings'
import { restoreFocus, sendCommand, toggleBoss, toggleWindow } from './windows'
import { normalizeAccelerator } from '../shared'
import type { AppSettings } from '../shared'

const KEY_FIELDS = [
  'bossKey',
  'focusKey',
  'settingKey',
  'toolbarKey'
] as const

export function registerAll(): void {
  globalShortcut.unregisterAll()
  const settings = getSettings()

  const reg = (accelerator: string, action: () => void): void => {
    if (!accelerator) return
    try {
      const normalized = normalizeAccelerator(accelerator)
      const wrapped = (): void => {
        if (process.env.WEBPAGE_SETTING_SHORTCUT_TRACE === '1') {
          console.log('[shortcut] 回调触发:', normalized)
        }
        action()
      }
      const ok = globalShortcut.register(normalized, wrapped)
      if (!ok) {
        console.warn('[shortcut] 快捷键已被占用或格式无效:', accelerator, '→', normalized)
      } else if (process.env.WEBPAGE_SETTING_SHORTCUT_TRACE === '1') {
        console.log('[shortcut] 注册成功:', normalized)
      }
    } catch (error) {
      console.warn('[shortcut] 注册异常:', accelerator, error)
    }
  }

  reg(settings.bossKey, () => toggleBoss())
  reg(settings.focusKey, () => restoreFocus())
  reg(settings.settingKey, () => toggleWindow('setting'))
  reg(settings.toolbarKey, () => sendCommand('toolbar'))
}

subscribe((next: AppSettings, prev: AppSettings) => {
  if (KEY_FIELDS.some((key) => next[key] !== prev[key])) registerAll()
})
