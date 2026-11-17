import { reactive } from 'vue'
import { DEFAULT_SETTINGS } from './shared'
import type { AppSettings } from './shared'

export const settings = reactive<AppSettings>({
  ...DEFAULT_SETTINGS,
  bounds: {}
})
export const status = reactive({ message: '' })

function applySettings(next: AppSettings): void {
  Object.assign(settings, next)
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<void> {
  const next = await window.api.setSettings(patch)
  applySettings(next)
}

export async function initStore(): Promise<void> {
  applySettings(await window.api.getSettings())
  window.api.onSettingsChange(applySettings)
}

export function flash(message: string): void {
  status.message = message
  window.setTimeout(() => {
    if (status.message === message) status.message = ''
  }, 2200)
}
