import { reactive, ref } from 'vue'
import { EMPTY_AUTH_STATE } from '../../shared/auth'
import type { AuthApiCall, AuthResponse, AuthState } from '../../shared/auth'

export const auth = reactive<AuthState>({ ...EMPTY_AUTH_STATE })
export const authStatus = reactive({ message: '', busy: false })

/** 路由守卫等待主进程返回真实登录态，避免页面刚启动时的短暂“未登录”误判 */
export const authBooted = ref(false)
let resolveAuthReady: () => void = () => {}
export const authReady = new Promise<void>((resolve) => {
  resolveAuthReady = resolve
})

let messageTimer: number | null = null

export function flashAuth(message: string): void {
  authStatus.message = message
  if (messageTimer !== null) window.clearTimeout(messageTimer)
  messageTimer = window.setTimeout(() => {
    if (authStatus.message === message) authStatus.message = ''
  }, 2600)
}

function apply(next: AuthState): void {
  Object.assign(auth, next)
}

export async function initAuthStore(): Promise<void> {
  try {
    apply(await window.api.authGetState())
    window.api.onAuthStateChange((next) => apply(next))
  } finally {
    // 即使读取失败也放行路由，否则守卫会永久挂起
    authBooted.value = true
    resolveAuthReady()
  }
}

/** 统一 API 调用：返回业务 code，渲染层自行提示。 */
export async function authApi<T = unknown>(
  path: string,
  method: 'GET' | 'POST' = 'POST',
  body: Record<string, unknown> = {}
): Promise<AuthResponse<T>> {
  authStatus.busy = true
  try {
    const res = await window.api.authApi<T>({ path, method, body } as AuthApiCall)
    if (res.code !== 0 && res.msg) flashAuth(res.msg)
    return res
  } finally {
    authStatus.busy = false
  }
}

/**
 * 付费功能门禁：对应 Thief 的 onCheckIsVip()。
 * 每次进入付费功能前先向服务端校验 token（会员到期由服务端判定），
 * 未登录 / 非会员返回 false 并给出对应提示。
 */
export async function checkIsVip(showMessage = true): Promise<boolean> {
  // token 经主进程自动附加到 Authorization 头，不放 URL query，避免泄露
  const res = await authApi('/api/user/check_token', 'GET')
  if (res.code !== 0) {
    if (showMessage) flashAuth('登录已失效，请先登录')
    return false
  }
  if (!auth.is_vip) {
    if (showMessage) flashAuth('您不是会员，请点击账号中心开通')
    return false
  }
  return true
}
