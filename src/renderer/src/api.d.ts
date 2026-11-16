import type { ThiefApi } from '../../shared/api'

declare global {
  interface Window {
    api: ThiefApi
  }
}

export {}
