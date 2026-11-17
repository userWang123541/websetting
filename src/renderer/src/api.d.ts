import type { WebpageSettingApi } from '../../shared/api'

declare global {
  interface Window {
    api: WebpageSettingApi
  }
}

export {}
