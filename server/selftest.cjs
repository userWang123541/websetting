'use strict'
/** 端到端自测：注册(1天体验) -> 登录 -> 校验 -> 订单 -> 支付 -> 会员延长 -> 到期结算 */
const { spawn } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const PORT = 19831
const DATA = path.join(os.tmpdir(), `websetting-auth-selftest-${Date.now()}.json`)
const ADMIN_KEY = 'selftest-admin-key'
const SERVER_ENV = {
  ...process.env,
  ELECTRON_RUN_AS_NODE: '1',
  AUTH_PORT: String(PORT),
  AUTH_DATA_FILE: DATA,
  AUTH_ADMIN_KEY: ADMIN_KEY
}
const child = spawn(process.execPath, [path.join(__dirname, 'index.cjs')], {
  env: SERVER_ENV,
  stdio: ['ignore', 'pipe', 'pipe']
})
child.stdout.on('data', (c) => process.stdout.write(`[server] ${c}`))
child.stderr.on('data', (c) => process.stderr.write(`[server-err] ${c}`))

const BASE = `http://127.0.0.1:${PORT}`
async function api(p, method = 'POST', body = {}, token = '', extraHeaders = {}) {
  const init = { method, headers: { 'Content-Type': 'application/json', ...extraHeaders } }
  if (method === 'POST') init.body = JSON.stringify(body)
  if (token) init.headers.Authorization = `Bearer ${token}`
  const res = await fetch(BASE + p, init)
  return res.json()
}
const assert = (cond, name, extra = '') => {
  console.log(`${cond ? '  OK ' : 'FAIL '} ${name}${extra ? ' — ' + extra : ''}`)
  if (!cond) process.exitCode = 1
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await api('/api/health', 'GET')
      if (r.code === 0) break
    } catch {}
    await sleep(100)
  }

  const account = 'selftest_' + Date.now()
  const passwd = 'test123456'
  const phone = '13800138000'

  let r = await api('/api/user/code', 'POST', { phone, type: 0 })
  assert(r.code === 0 && /^\d{6}$/.test(r.data.dev_code), '发送验证码', JSON.stringify(r.data))
  const code = r.data.dev_code

  r = await api('/api/user/register', 'POST', { account, passwd, phone, code })
  assert(r.code === 0 && r.data.is_vip === '1', '注册即送 1 天会员', JSON.stringify(r.data))
  const token = r.data.token
  const trialEnd = r.data.vip_end_time
  assert(Math.abs(trialEnd - Date.now() - 86400000) < 5000, '体验到期时间 = 注册时间 + 24h')

  r = await api('/api/user/check_token', 'GET', { token }, token)
  assert(r.code === 0 && r.data.is_vip === '1', 'check_token 返回会员态')

  r = await api('/api/user/login', 'POST', { account, passwd: 'wrong' })
  assert(r.code !== 0, '错误密码被拒绝')
  r = await api('/api/user/login', 'POST', { account, passwd })
  assert(r.code === 0 && r.data.token, '正确密码登录成功', r.msg || '')

  r = await api('/api/user/pay', 'POST', { type: 1, invite_user: '' }, token)
  assert(r.code === 0 && r.data.img && r.data.out_trade_no, '创建微信订单 + 二维码', r.data?.pay_price)
  const orderNo = r.data.out_trade_no
  assert(r.data.img.startsWith('iVBOR'), '二维码为 PNG(base64)')

  r = await api('/api/user/alipay', 'POST', { type: 2 }, token)
  assert(r.code === 0 && r.data.channel !== 'wechat', '创建支付宝订单')

  r = await api('/api/user/pay/list', 'POST', {}, token)
  assert(r.code === 0 && r.data.length >= 2, '订单列表有 2 条记录')

  const before = (await api('/api/user/check_token', 'GET', { token }, token)).data.vip_end_time
  r = await api('/api/user/pay/confirm', 'POST', { out_trade_no: orderNo }, token)
  assert(r.code === 0 && r.data.is_vip === '1', '支付确认后仍是会员')
  const after = r.data.vip_end_time
  assert(after - before >= 180 * 86400000 - 1000, '半年卡使到期时间延长 180 天')

  r = await api('/api/user/dhm', 'POST', { account, code: 'NOT-EXIST' }, token)
  assert(r.code !== 0, '无效兑换码被拒绝')
  await api('/api/admin/dhm', 'POST', { code: 'SELFTEST7', days: 7 }, '', { 'X-Admin-Key': ADMIN_KEY })
  r = await api('/api/user/dhm', 'POST', { code: 'SELFTEST7' }, token)
  assert(r.code === 0, '有效兑换码可兑换')

  r = await api('/api/user/qd', 'POST', {}, token)
  assert(r.code === 0, '签到成功')
  r = await api('/api/user/qd', 'POST', {}, token)
  assert(r.code !== 0, '重复签到被拒绝')
  r = await api('/api/user/jf_list', 'POST', {}, token)
  assert(r.code === 0 && r.data.length >= 2, '积分明细有记录')

  // ---- 安全加固负向用例 ----
  r = await api('/api/admin/grant', 'POST', { account, days: 10 })
  assert(r.code === 1003, '管理接口无密钥被拒绝')
  r = await api('/api/user/pay/confirm', 'POST', { out_trade_no: orderNo })
  assert(r.code === 1001, '支付确认未登录被拒绝')
  r = await api('/api/user/pay/list', 'POST', {})
  assert(r.code === 1001, '订单列表未登录被拒绝')
  r = await api('/api/user/pay', 'POST', { account, type: 1 })
  assert(r.code === 1001, '下单未登录被拒绝')
  r = await api('/api/admin/dhm', 'POST', { code: 'X', days: 7 }, '', { 'X-Admin-Key': 'wrong' })
  assert(r.code === 1003, '管理接口错误密钥被拒绝')

  // 直接改数据文件模拟到期，验证服务端判定（客户端无本地到期逻辑）
  await sleep(200)
  const raw = JSON.parse(fs.readFileSync(DATA, 'utf8'))
  raw.users[account].vip_end_time = Date.now() - 1000
  fs.writeFileSync(DATA, JSON.stringify(raw))
  // 服务在内存里仍持有旧对象，需重启服务重新载入
  child.kill()
  await sleep(300)
  const child2 = spawn(process.execPath, [path.join(__dirname, 'index.cjs')], {
    env: SERVER_ENV,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child2.stdout.on('data', () => {})
  for (let i = 0; i < 40; i++) {
    try {
      const h = await api('/api/health', 'GET')
      if (h.code === 0) break
    } catch {}
    await sleep(100)
  }
  r = await api('/api/user/check_token', 'GET', { token }, token)
  assert(r.code === 0 && r.data.is_vip === '0', '到期后服务端判定为非会员', JSON.stringify(r.data))
  child2.kill()
  try { fs.unlinkSync(DATA) } catch {}

  console.log(process.exitCode ? '\n自测未通过' : '\n自测全部通过')
}

main().catch((e) => {
  console.error(e)
  child.kill()
  process.exitCode = 1
})
