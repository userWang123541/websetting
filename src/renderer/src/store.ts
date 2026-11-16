import { reactive } from 'vue'
import { DEFAULT_SETTINGS } from './shared'
import type { AppInfo, AppSettings } from './shared'

export const settings = reactive<AppSettings>({
  ...DEFAULT_SETTINGS,
  bookmarks: DEFAULT_SETTINGS.bookmarks.map((item) => ({ ...item })),
  history: [],
  bounds: {}
})
export const appInfo = reactive<AppInfo>({ version: '', platform: '', electron: '', chrome: '' })
export const status = reactive({ ready: false, message: '' })

export function applySettings(next: AppSettings): void {
  Object.assign(settings, next)
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<void> {
  const next = await window.api.setSettings(patch)
  applySettings(next)
}

export async function initStore(): Promise<void> {
  applySettings(await window.api.getSettings())
  window.api.onSettingsChange(applySettings)
  try {
    Object.assign(appInfo, await window.api.getAppInfo())
  } catch {
    /* ignore */
  }
  status.ready = true
}

export function flash(message: string): void {
  status.message = message
  window.setTimeout(() => {
    if (status.message === message) status.message = ''
  }, 2200)
}
