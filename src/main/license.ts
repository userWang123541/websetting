import { app, net } from 'electron'
import { randomUUID, verify } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { LICENSE_API_URL, LICENSE_PUBLIC_KEY } from './license-config'

let nextRenewAttempt = 0

function licensePath(): string {
  return path.join(app.getPath('userData'), 'license.json')
}

function devicePath(): string {
  return path.join(app.getPath('userData'), 'device.json')
}

function deviceId(): string {
  try {
    const saved = JSON.parse(fs.readFileSync(devicePath(), 'utf8')) as { id?: string }
    if (saved.id && /^[a-f0-9-]{36}$/.test(saved.id)) return saved.id
  } catch { /* 首次运行 */ }
  const id = randomUUID()
  fs.writeFileSync(devicePath(), JSON.stringify({ id }))
  return id
}

function parseLicense(token: string): { issuedAt: number; expiresAt: number } | null {
  const parts = token.split('.')
  if (parts.length !== 2) return null
  try {
    const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
      v?: number; codeId?: string; deviceId?: string; issuedAt?: number; expiresAt?: number
    }
    if (data.v !== 1 || typeof data.codeId !== 'string' || data.deviceId !== deviceId() ||
      !Number.isFinite(data.issuedAt) || !Number.isFinite(data.expiresAt) ||
      !verify(null, Buffer.from(parts[0]), LICENSE_PUBLIC_KEY, Buffer.from(parts[1], 'base64url'))) return null
    return { issuedAt: data.issuedAt!, expiresAt: data.expiresAt! }
  } catch { return null }
}

function savedToken(): string | null {
  try {
    const saved = JSON.parse(fs.readFileSync(licensePath(), 'utf8')) as { token?: string }
    return typeof saved.token === 'string' ? saved.token : null
  } catch { return null }
}

export function isActivated(): boolean {
  const token = savedToken()
  return !!token && (parseLicense(token)?.expiresAt ?? 0) > Date.now()
}

export async function ensureActivated(): Promise<boolean> {
  const token = savedToken()
  if (!token) return false
  const claims = parseLicense(token)
  if (!claims) return false
  if (Date.now() - claims.issuedAt < 24 * 60 * 60 * 1000) return claims.expiresAt > Date.now()
  if (Date.now() < nextRenewAttempt && claims.expiresAt > Date.now()) return true
  try {
    const response = await net.fetch(`${LICENSE_API_URL}/renew`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ license: token }), signal: AbortSignal.timeout(8000)
    })
    if (response.status === 403) {
      fs.rmSync(licensePath(), { force: true })
      return false
    }
    const result = await response.json() as { license?: string }
    if (response.ok && result.license && parseLicense(result.license)) {
      fs.writeFileSync(licensePath(), JSON.stringify({ token: result.license }))
      nextRenewAttempt = 0
      return true
    }
  } catch { /* 断网时使用尚未过期的本地凭证 */ }
  nextRenewAttempt = Date.now() + 60 * 60 * 1000
  return claims.expiresAt > Date.now()
}

export async function activate(code: string): Promise<void> {
  if (!LICENSE_API_URL) throw new Error('授权服务尚未配置')
  const response = await net.fetch(`${LICENSE_API_URL}/activate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, deviceId: deviceId() }),
    signal: AbortSignal.timeout(15000)
  })
  const result = await response.json() as { license?: string; error?: string }
  if (!response.ok || !result.license) throw new Error(result.error || '兑换失败，请稍后重试')
  if ((parseLicense(result.license)?.expiresAt ?? 0) <= Date.now()) throw new Error('授权凭证验证失败')
  fs.writeFileSync(licensePath(), JSON.stringify({ token: result.license }))
  nextRenewAttempt = 0
}
