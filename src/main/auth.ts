import { app, BrowserWindow, ipcMain } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { getSettings, subscribe } from './settings'
import { closeRestrictedWindows, createWindow, getWindow, openPanel, setWindowGate } from './windows'
import { AUTH_IPC } from '../shared/auth'
import type { AuthApiCall, AuthResponse, AuthState } from '../shared/auth'
import { EMPTY_AUTH_STATE } from '../shared/auth'
import type { AuthServerInfo } from '../shared/api'

const STATE_FILE = (): string => path.join(process.env.APPDATA || '', 'webpage-setting-auth.json')

let state: AuthState = { ...EMPTY_AUTH_STATE }
let serverProcess: ChildProcess | null = null
let serverStarting = false
let serverStartAt = 0
const stateListeners: Array<() => void> = []

/** 窗口层门禁：未登录时网页/设置窗口一律替换为登录窗口。
 *  自检模式（内部诊断工具）不受此限制，否则无法验证浏览窗口自身的功能。 */
setWindowGate(() => state.is_login || process.env.WEBPAGE_SETTING_SELFTEST === '1')

/** 供托盘等模块订阅登录态变化（避免与 tray.ts 循环引用） */
export function onAuthStateChanged(cb: () => void): void {
  stateListeners.push(cb)
}

function loadState(): void {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8')) as Partial<AuthState>
    state = { ...EMPTY_AUTH_STATE, ...raw }
  } catch {
    state = { ...EMPTY_AUTH_STATE }
  }
}

function saveState(): void {
  try {
    fs.writeFileSync(STATE_FILE(), JSON.stringify(state, null, 2), 'utf8')
  } catch (error) {
    console.error('[auth] 状态落盘失败', error)
  }
}

function applyUserData(data: Record<string, unknown>): void {
  state = {
    is_login: true,
    token: String(data.token ?? state.token ?? ''),
    account: String(data.account ?? state.account ?? ''),
    nick_name: String(data.nick_name ?? data.account ?? state.nick_name ?? ''),
    is_vip: data.is_vip === '1' || data.is_vip === true,
    is_permanent: data.is_permanent === '1' || data.is_permanent === true,
    vip_end_time: Number(data.vip_end_time ?? 0),
    create_time: Number(data.create_time ?? state.create_time ?? 0),
    points: Number(data.points ?? state.points ?? 0)
  }
  saveState()
  broadcastState()
}

function clearState(): void {
  state = { ...EMPTY_AUTH_STATE }
  saveState()
  broadcastState()
}

export function getAuthState(): AuthState {
  return { ...state }
}

/**
 * 登录 / 注册成功后的落地动作：同一个面板窗口切到首页。
 * 首页里再由用户选择进入阅读窗口，不额外新建面板窗口。
 */
export function enterWeb(): void {
  if (!state.is_login) {
    createWindow('account')
    return
  }
  openPanel('/home')
}

function broadcastState(): void {
  // 退出登录 / 服务端判定 token 失效：立即销毁主界面窗口，改成只能看到登录页
  if (!state.is_login && process.env.WEBPAGE_SETTING_SELFTEST !== '1') closeRestrictedWindows()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(AUTH_IPC.stateChanged, getAuthState())
  }
  for (const listener of stateListeners) listener()
}

export function serverStatus(): { running: boolean; url: string; port: number } {
  const port = getSettings().authPort
  return { running: !!serverProcess && !serverProcess.killed, url: `http://127.0.0.1:${port}`, port }
}

function serverScript(): string {
  const candidates = [
    path.join(appPath(), 'server', 'index.cjs'),
    path.join(process.cwd(), 'server', 'index.cjs')
  ]
  return candidates.find((p) => fs.existsSync(p)) || candidates[0]
}

function appPath(): string {
  return app.getAppPath()
}

/** 启动本地用户服务。成功返回 true；重复调用会复用同一进程。 */
export async function startServer(): Promise<boolean> {
  if (serverProcess && !serverProcess.killed) return true
  if (serverStarting) return false
  const port = getSettings().authPort
  const script = serverScript()
  if (!fs.existsSync(script)) {
    console.error('[auth] 未找到本地服务脚本:', script)
    return false
  }
  // 先探活：可能已经由独立命令启动
  if (await ping(port)) {
    console.log('[auth] 复用已运行的本地服务', port)
    return true
  }
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.AUTH_PORT = String(port)
  env.AUTH_DATA_FILE = path.join(process.env.APPDATA || '', 'webpage-setting-auth-data.json')
  // 运行时把 electron.exe 当 node 用
  env.ELECTRON_RUN_AS_NODE = '1'
  serverStarting = true
  let child: ChildProcess
  try {
    child = spawn(process.execPath, [script], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
  } catch (error) {
    serverStarting = false
    console.error('[auth] 本地服务启动失败:', error)
    return false
  }
  serverStartAt = Date.now()
  serverProcess = child
  child.stdout?.on('data', (chunk) => process.stdout.write(`[auth-server] ${chunk}`))
  child.stderr?.on('data', (chunk) => process.stderr.write(`[auth-server] ${chunk}`))
  child.on('exit', (code) => {
    if (serverProcess === child) serverProcess = null
    if (code && code !== 0) console.error('[auth] 本地服务退出，code=', code)
  })
  // 最多等 3 秒
  for (let i = 0; i < 30; i++) {
    if (await ping(port)) {
      serverStarting = false
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  serverStarting = false
  console.error('[auth] 本地服务启动超时')
  return false
}

export function stopServer(): void {
  if (!serverProcess) return
  try {
    serverProcess.kill()
  } catch {
    /* ignore */
  }
  serverProcess = null
}

async function ping(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(400)
    })
    if (!res.ok) return false
    const data = (await res.json()) as AuthResponse
    return data.code === 0
  } catch {
    return false
  }
}

/** 渲染层允许调用的本地服务接口白名单（防止借 IPC 代理探测/调用任意本地端点） */
const ALLOWED_API_PATHS = new Set([
  '/api/user/code',
  '/api/user/register',
  '/api/user/login',
  '/api/user/update',
  '/api/user/logout',
  '/api/user/check_token',
  '/api/user/token',
  '/api/user/timer',
  '/api/user/pay',
  '/api/user/alipay',
  '/api/user/pay/confirm',
  '/api/user/pay/list',
  '/api/user/dhm',
  '/api/user/qd',
  '/api/user/jf_list'
])

export async function apiCall<T = unknown>(call: AuthApiCall): Promise<AuthResponse<T>> {
  if (!ALLOWED_API_PATHS.has(call.path)) {
    return { code: -2, msg: '非法的 API 路径', data: {} as T }
  }
  const port = getSettings().authPort
  let url = `http://127.0.0.1:${port}${call.path}`
  const method = call.method || 'POST'
  const init: RequestInit = { method, signal: AbortSignal.timeout(8000) }
  if (method === 'POST') {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(call.body || {})
  } else if (call.body && Object.keys(call.body).length) {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(call.body)) params.set(k, String(v))
    url += `?${params.toString()}`
  }
  if (state.token) {
    init.headers = { ...((init.headers as Record<string, string>) ?? {}), Authorization: `Bearer ${state.token}` }
  }
  try {
    const res = await fetch(url, init)
    const data = (await res.json()) as AuthResponse<T>
    if (data.code === 0 && data.data && typeof data.data === 'object') {
      const d = data.data as Record<string, unknown>
      if ('is_vip' in d || 'token' in d) applyUserData(d)
    }
    // 任何需要登录的接口返回 1001（登录已失效）都要退回登录态；
    // 登录/注册/验证码本身失败时不能误清掉已有的有效会话。
    const publicPaths = ['/api/user/login', '/api/user/register', '/api/user/code']
    if (data.code === 1001 && !publicPaths.includes(call.path)) clearState()
    return data
  } catch (error) {
    return { code: -1, msg: `无法连接本地服务: ${String(error)}`, data: {} as T }
  }
}

export async function initAuth(): Promise<void> {
  loadState()
  if (getSettings().authAutoStart) await startServer()
  if (state.token) {
    const res = await apiCall({ path: '/api/user/check_token', method: 'GET' })
    if (res.code !== 0) console.warn('[auth] 已保存的登录态校验失败:', res.msg)
  }
  // 每小时心跳，服务端据此结算会员到期
  setInterval(() => {
    if (state.token) void apiCall({ path: '/api/user/timer' })
  }, 60 * 60 * 1000)
}

export function registerAuthIpc(): void {
  ipcMain.handle(AUTH_IPC.stateGet, () => getAuthState())
  ipcMain.handle(AUTH_IPC.api, (_event, call: AuthApiCall) => apiCall(call))
  ipcMain.handle(AUTH_IPC.serverStatus, (): AuthServerInfo => ({
    ...serverStatus(),
    startedAt: serverStartAt
  }))
  ipcMain.handle(AUTH_IPC.serverControl, async (_event, action: 'start' | 'stop' | 'restart') => {
    if (action === 'start') return startServer()
    if (action === 'stop') {
      stopServer()
      return true
    }
    stopServer()
    return startServer()
  })
  ipcMain.handle(AUTH_IPC.openWeb, () => {
    if (!state.is_login) {
      createWindow('account')
      return
    }
    enterWeb()
  })
  ipcMain.handle(AUTH_IPC.logout, async () => {
    if (state.token) {
      try {
        await fetch(`http://127.0.0.1:${getSettings().authPort}/api/user/logout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: state.token }),
          signal: AbortSignal.timeout(3000)
        })
      } catch {
        /* ignore */
      }
    }
    clearState()
  })
}

// 端口变更时重启服务
subscribe((next, prev) => {
  if (next.authPort !== prev.authPort) {
    stopServer()
    void startServer()
  }
})
