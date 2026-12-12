import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

const [action, rawId, deviceId] = process.argv.slice(2)
const id = /^[a-f0-9-]{36}$/.test(rawId ?? '') ? rawId : rawId?.trim().toUpperCase()
const endpoints = {
  create: ['POST', '/admin/codes'],
  retry: ['POST', '/admin/codes'],
  list: ['GET', '/admin/codes'],
  revoke: ['POST', '/admin/revoke'],
  unbind: ['POST', '/admin/unbind']
}
if (!endpoints[action]) throw new Error('用法：node licensing/admin.mjs create <名称>|retry <名称>|list|revoke <名称>|unbind <名称> <设备编号>')
if (action === 'create' && !/^[A-Z][A-Z0-9_]{2,31}$/.test(id ?? '')) throw new Error('名称需为 3–32 位，以字母开头，只能包含字母、数字和下划线')
if (action === 'retry' && !id) throw new Error('缺少兑换码编号')
if (action === 'retry' && !/^[A-Z][A-Z0-9_]{2,31}$/.test(id)) throw new Error('名称格式无效')
if ((action === 'revoke' || action === 'unbind') && !id) throw new Error('缺少兑换码编号')
if (action === 'unbind' && !deviceId) throw new Error('缺少设备编号')
const secrets = JSON.parse(readFileSync(join(process.env.APPDATA, '轻阅授权', 'secrets.json'), 'utf8'))
const outbox = join(process.env.APPDATA, '轻阅授权', 'outbox')
const payload = action === 'create'
  ? { id, code: randomBytes(16).toString('hex').toUpperCase() }
  : action === 'retry'
    ? JSON.parse(readFileSync(join(outbox, `${id}.json`), 'utf8'))
    : { id, deviceId }
let outboxPath = ''
if (action === 'create') {
  mkdirSync(outbox, { recursive: true })
  outboxPath = join(outbox, `${payload.id}.json`)
  try {
    writeFileSync(outboxPath, JSON.stringify(payload), { flag: 'wx' })
  } catch {
    throw new Error('这个名称在本机已有发码记录，请使用原兑换码或更换名称')
  }
}
const [method, path] = endpoints[action]
const config = [
  `url = "https://license.wereadwork.site${path}"`,
  `request = "${method}"`,
  `header = "Authorization: Bearer ${secrets.adminToken}"`,
  'header = "Content-Type: application/json"',
  ...(method === 'POST' ? [`data = "${JSON.stringify(payload).replaceAll('"', '\\"')}"`] : [])
].join('\n')
const response = spawnSync('curl.exe', ['--silent', '--show-error', '--max-time', '20', '--config', '-'], {
  input: config, encoding: 'utf8'
})
if (response.status !== 0) throw new Error(`${response.stderr || '请求失败'}${outboxPath ? `；待确认记录：${outboxPath}` : ''}`)
const result = JSON.parse(response.stdout)
if (result.error) {
  if (action === 'create' && /名称已被使用|名称已停用/.test(result.error)) rmSync(outboxPath, { force: true })
  throw new Error(result.error)
}
if ((action === 'create' || action === 'retry') && result.id !== payload.id) throw new Error('服务端返回的编号不匹配')
console.log(JSON.stringify(action === 'create' || action === 'retry' ? { ...result, code: payload.code } : result, null, 2))
