import type { WebSettingApi } from '../../shared/api'

declare global {
  interface Window {
    api: WebSettingApi
  }
}

export {}
