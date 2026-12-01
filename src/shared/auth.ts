/** 登录态与会员状态（与本地服务端 publicUser 返回保持一致） */
export interface AuthState {
  is_login: boolean
  token: string
  account: string
  nick_name: string
  is_vip: boolean
  /** 永久会员标记：为 true 时不受 vip_end_time 到期限制 */
  is_permanent: boolean
  /** 会员到期时间戳（ms），0 表示非会员 */
  vip_end_time: number
  create_time: number
  points: number
}

export const EMPTY_AUTH_STATE: AuthState = {
  is_login: false,
  token: '',
  account: '',
  nick_name: '',
  is_vip: false,
  is_permanent: false,
  vip_end_time: 0,
  create_time: 0,
  points: 0
}

/** 服务端统一响应：code=0 成功，其余为业务错误 */
export interface AuthResponse<T = unknown> {
  code: number
  msg?: string
  data: T
}

export interface AuthApiCall {
  path: string
  method?: 'GET' | 'POST'
  body?: Record<string, unknown>
}

export const AUTH_IPC = {
  stateGet: 'webpage-setting:auth-state-get',
  api: 'webpage-setting:auth-api',
  stateChanged: 'webpage-setting:auth-state-changed',
  serverStatus: 'webpage-setting:auth-server-status',
  serverControl: 'webpage-setting:auth-server-control',
  openAccount: 'webpage-setting:auth-open-account',
  /** 登录/注册成功后：收起账号窗口，直接进入低显眼的网页浏览窗口 */
  openWeb: 'webpage-setting:auth-open-web',
  logout: 'webpage-setting:auth-logout'
} as const

/** 剩余时间的可读格式，用于「体验剩余 23:59:12」这类提示 */
export function formatRemain(endTime: number, now = Date.now()): string {
  if (!endTime || endTime <= now) return '已到期'
  const total = Math.floor((endTime - now) / 1000)
  const d = Math.floor(total / 86400)
  const h = Math.floor((total % 86400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  return d > 0 ? `${d} 天 ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`
}
