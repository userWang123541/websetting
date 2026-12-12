import { spawnSync } from 'node:child_process'
import { createHash, createPrivateKey, createPublicKey, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const secrets = JSON.parse(readFileSync(join(process.env.APPDATA, '轻阅授权', 'secrets.json'), 'utf8'))
const id = process.argv[2]
if (!/^[A-Z][A-Z0-9_]{2,31}$/.test(id ?? '')) throw new Error('用法：node licensing/selftest.mjs <兑换码名称>')
const entry = JSON.parse(readFileSync(join(process.env.APPDATA, '轻阅授权', 'outbox', `${id}.json`), 'utf8'))
const privateKey = createPrivateKey({ key: Buffer.from(secrets.signingKey, 'base64'), format: 'der', type: 'pkcs8' })
const publicKey = createPublicKey(privateKey)

function request(path, data, admin = false) {
  const config = [
    `url = "https://license.wereadwork.site${path}"`,
    'request = "POST"',
    'header = "Content-Type: application/json"',
    ...(admin ? [`header = "Authorization: Bearer ${secrets.adminToken}"`] : []),
    `data = "${JSON.stringify(data).replaceAll('"', '\\"')}"`
  ].join('\n')
  const result = spawnSync('curl.exe', ['--silent', '--show-error', '--max-time', '25', '--config', '-'], {
    input: config, encoding: 'utf8'
  })
  if (result.status !== 0) throw new Error(result.stderr)
  return JSON.parse(result.stdout)
}

function testDevice(index) {
  const hex = createHash('sha256').update(`${id}:${index}`).digest('hex').slice(0, 32)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const first = testDevice(1)
const second = testDevice(2)
let firstLicense
for (const deviceId of [first, first, second]) {
  const result = request('/activate', { code: entry.code, deviceId })
  if (!result.license) throw new Error(`应激活成功：${JSON.stringify(result)}`)
  if (!firstLicense) firstLicense = result.license
  const [body, signature] = result.license.split('.')
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  if (claims.deviceId !== deviceId || !verify(null, Buffer.from(body), publicKey, Buffer.from(signature, 'base64url'))) {
    throw new Error('授权签名验证失败')
  }
  if (claims.expiresAt <= Date.now() || claims.expiresAt - claims.issuedAt > 7 * 24 * 60 * 60 * 1000 + 1000) {
    throw new Error('授权有效期错误')
  }
}
const third = request('/activate', { code: entry.code, deviceId: testDevice(3) })
if (!third.error?.includes('两台')) throw new Error(`第三台设备应被拒绝：${JSON.stringify(third)}`)
const renewed = request('/renew', { license: firstLicense })
if (!renewed.license) throw new Error(`续期应成功：${JSON.stringify(renewed)}`)
const revoked = request('/admin/revoke', { id }, true)
if (!revoked.ok) throw new Error(`停用测试码失败：${JSON.stringify(revoked)}`)
const afterRevoke = request('/renew', { license: firstLicense })
if (!afterRevoke.error) throw new Error('停用后续期应被拒绝')
console.log('两台激活上限、签名、七天有效期、续期及停用均通过；测试码已停用')
