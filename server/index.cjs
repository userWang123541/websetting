'use strict'
/**
 * 本地用户/会员/支付服务（自研实现）。
 *
 * 复刻 Thief 7.2.1 客户端所依赖的服务端契约：
 *   /api/user/code        发送验证码
 *   /api/user/register    注册（赠送 1 天体验会员）
 *   /api/user/login       登录
 *   /api/user/logout      退出登录（服务端吊销 token）
 *   /api/user/check_token 校验 token（服务端判定 VIP 是否到期）
 *   /api/user/token       用户信息
 *   /api/user/timer       心跳（服务端顺带结算到期）
 *   /api/user/pay         创建微信订单
 *   /api/user/alipay      创建支付宝订单
 *   /api/user/pay/list    订单列表
 *   /api/user/pay/confirm 模拟支付回调（确认后发货）
 *   /api/user/dhm         兑换码
 *   /api/user/qd          签到
 *   /api/user/jf_list     积分明细
 *   /api/user/update      修改密码
 *   /api/health           健康检查
 *   /api/admin/grant      管理接口：给账号加 VIP
 *   /api/admin/dhm        管理接口：生成兑换码
 *
 * 与真实商业服务不同点：
 *   - 支付无商户私钥，二维码是本地生成的「订单示意码」，支付成功由
 *     /api/user/pay/confirm 手动/模拟回调确认，便于离线演示完整链路。
 *   - 试用到期、VIP 判定全部在服务端完成，客户端只消费 is_vip / is_permanent / vip_end_time。
 *
 * 数据落盘在 server/data/db.json，可通过环境变量 AUTH_DATA_FILE 覆盖。
 */

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { qrPng } = require('./qr.cjs')

const PORT = Number(process.env.AUTH_PORT || 18921)
const DATA_FILE = process.env.AUTH_DATA_FILE || path.join(__dirname, 'data', 'db.json')
const TRIAL_MS = 24 * 60 * 60 * 1000 // 免费体验 1 天

// 套餐：type -> { name, price(分), days, permanent? }
// 与客户端「我的」页套餐列表保持一致，避免展示价格与实际下单/到账时长不符。
const PLANS = {
  1: { name: '半年卡', price: 990, days: 180 },
  2: { name: '年卡', price: 1790, days: 365 },
  3: { name: '永久卡', price: 2990, days: 0, permanent: true }
}

const PAY_CHANNEL = { pay: 'wechat', alipay: 'alipay' }

// 管理接口共享密钥：未通过环境变量提供时随机生成，避免本机任意进程都能
// 调用 /api/admin/* 给账号加 VIP 或生成兑换码。启动日志会打印一次，便于管理。
const ADMIN_KEY = process.env.AUTH_ADMIN_KEY || crypto.randomBytes(16).toString('hex')
function isAdmin(req) {
  return String(req.headers['x-admin-key'] || '') === ADMIN_KEY
}
/** 合法天数校验：正整数且不超过 10 年，非法值回退默认值 */
function validDays(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 && n <= 3650 ? n : fallback
}

function emptyDb() {
  return {
    users: {},        // account -> { account, nick_name, phone, salt, hash, create_time, is_vip, vip_end_time, points }
    tokens: {},       // token -> account
    codes: {},        // phone -> { code, type, expire }
    orders: [],       // { out_trade_no, account, type, pay_name, pay_price, channel, status, create_time, pay_time }
    dhm: {},          // code -> { days, used }
    qd: {},           // account -> last sign date
    jf: {}            // account -> [{ time, type, integral }]
  }
}

let db
function loadDb() {
  try {
    db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))
  } catch {
    db = emptyDb()
    saveDb()
  }
  for (const key of Object.keys(emptyDb())) {
    if (db[key] === undefined) db[key] = emptyDb()[key]
  }
}
let saveTimer = null
function saveDb() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true })
      // 原子写：先写临时文件再 rename，避免进程被杀时留下半截 JSON 导致数据全丢
      const tmp = `${DATA_FILE}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8')
      fs.renameSync(tmp, DATA_FILE)
    } catch (e) {
      console.error('[auth] 数据落盘失败', e.message)
    }
  }, 60)
}

function hashPassword(passwd, salt) {
  return crypto.scryptSync(String(passwd), salt, 32).toString('hex')
}
function makeToken() {
  return crypto.randomBytes(24).toString('hex')
}
function outTradeNo() {
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`
  return stamp + crypto.randomBytes(6).toString('hex')
}
function now() {
  return Date.now()
}

function accountFrom(req) {
  const auth = req.headers.authorization || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  return db.tokens[token] ? { token, account: db.tokens[token] } : null
}

/** 服务端权威结算：永久会员不过期；普通会员到期就把 is_vip 置 0 */
function syncVip(user) {
  if (user.is_permanent) return true
  if (user.is_vip === 1 && user.vip_end_time && user.vip_end_time <= now()) {
    user.is_vip = 0
    saveDb()
  }
  return user.is_vip === 1 && user.vip_end_time > now()
}
function publicUser(account) {
  const u = db.users[account]
  if (!u) return null
  const isVip = syncVip(u)
  return {
    account: u.account,
    nick_name: u.nick_name || u.account,
    is_vip: isVip ? '1' : '0',
    is_permanent: !!u.is_permanent,
    vip_end_time: isVip ? u.vip_end_time : 0,
    create_time: u.create_time,
    points: u.points || 0
  }
}

function ok(res, data) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ code: 0, data: data ?? {} }))
}
function fail(res, code, msg) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ code, msg }))
}
/** 统一登录态校验：失败时直接写好响应并告知调用方结束处理 */
function requireLogin(res, sess) {
  if (!sess) {
    fail(res, 1001, '请先登录')
    return false
  }
  return true
}

function bodyOf(req) {
  return new Promise((resolve) => {
    const contentType = String(req.headers['content-type'] || '')
    let raw = ''
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    req.on('data', (c) => {
      raw += c
      if (raw.length > 1e6) {
        done({})
        req.destroy()
      }
    })
    req.on('end', () => {
      if (!raw) return done({})
      // 只接受 application/json，杜绝浏览器用 form/text 简单请求跨域打到本地服务
      if (!contentType.includes('application/json')) return done({})
      try {
        done(JSON.parse(raw))
      } catch {
        done({})
      }
    })
    req.on('error', () => done({}))
  })
}

function grantVip(user, days, permanent = false) {
  if (permanent) {
    // 永久卡不依赖到期时间戳，用独立标记发货，避免用极大时间戳带来的溢出/展示问题
    user.is_permanent = true
  } else {
    const base = user.vip_end_time > now() ? user.vip_end_time : now()
    user.vip_end_time = base + days * 24 * 60 * 60 * 1000
  }
  user.is_vip = 1
  saveDb()
}

function addJf(account, type, integral) {
  if (!db.jf[account]) db.jf[account] = []
  db.jf[account].unshift({ time: now(), type, integral })
  db.users[account].points = (db.users[account].points || 0) + integral
  saveDb()
}

async function handle(req, res) {
  // 本地服务只应被主进程 / selftest 调用。浏览器（含 webview 内加载的外部网页）
  // 的跨站请求会带 Origin，直接拒绝，杜绝 CSRF 调用本地管理/支付接口。
  const origin = req.headers.origin
  if (origin && origin !== 'null' && !/^http:\/\/127\.0\.0\.1(:\d+)?$/.test(String(origin))) {
    return fail(res, 403, '跨域请求被拒绝')
  }
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const p = url.pathname
  const b = req.method === 'POST' ? await bodyOf(req) : {}
  const sess = accountFrom(req)

  // ---- 验证码 ----
  if (p === '/api/user/code' && req.method === 'POST') {
    const phone = String(b.phone || '')
    const type = Number(b.type || 0) // 0=注册 1=改密
    if (!/^1\d{10}$/.test(phone)) return fail(res, 1001, '手机号格式不正确')
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0')
    db.codes[phone] = { code, type, expire: now() + 5 * 60 * 1000 }
    saveDb()
    // 本地服务没有短信通道：把验证码放到响应里，方便离线完成注册
    return ok(res, { phone, expire: 300, dev_code: code })
  }

  // ---- 注册：赠送 1 天体验会员 ----
  if (p === '/api/user/register' && req.method === 'POST') {
    const account = String(b.account || '').trim()
    const passwd = String(b.passwd || '')
    const phone = String(b.phone || '')
    const code = String(b.code || '')
    if (!account || passwd.length < 6) return fail(res, 1001, '账号不能为空且密码至少 6 位')
    if (db.users[account]) return fail(res, 1002, '账号已存在')
    const rec = db.codes[phone]
    if (!rec || rec.type !== 0 || rec.expire < now() || rec.code !== code) {
      return fail(res, 1003, '验证码错误或已过期')
    }
    const salt = crypto.randomBytes(16).toString('hex')
    const user = {
      account,
      nick_name: account,
      phone,
      salt,
      hash: hashPassword(passwd, salt),
      create_time: now(),
      is_vip: 0,
      vip_end_time: 0,
      points: 0
    }
    // 新用户注册获得 1 天会员体验资格（与 Thief 注册页文案一致）
    user.is_vip = 1
    user.vip_end_time = now() + TRIAL_MS
    db.users[account] = user
    delete db.codes[phone]
    const token = makeToken()
    db.tokens[token] = account
    addJf(account, '注册赠送', 10)
    return ok(res, { token, ...publicUser(account) })
  }

  // ---- 登录 ----
  if (p === '/api/user/login' && req.method === 'POST') {
    const account = String(b.account || '').trim()
    const passwd = String(b.passwd || '')
    const user = db.users[account]
    if (!user || user.hash !== hashPassword(passwd, user.salt)) {
      return fail(res, 1001, '账号或密码错误')
    }
    const token = makeToken()
    db.tokens[token] = account
    return ok(res, { token, ...publicUser(account) })
  }

  // ---- 修改密码 ----
  if (p === '/api/user/update' && req.method === 'POST') {
    if (!requireLogin(res, sess)) return
    const user = db.users[sess.account]
    if (user.hash !== hashPassword(String(b.passwd || ''), user.salt)) {
      return fail(res, 1001, '原密码错误')
    }
    const newPasswd = String(b.new_passwd || '')
    if (!newPasswd.trim() || newPasswd.trim().length < 6) {
      return fail(res, 1001, '新密码不能为空且至少 6 位')
    }
    const salt = crypto.randomBytes(16).toString('hex')
    user.salt = salt
    user.hash = hashPassword(newPasswd, salt)
    saveDb()
    return ok(res, {})
  }

  // ---- 退出登录：服务端吊销 token ----
  if (p === '/api/user/logout' && req.method === 'POST') {
    const token = String(b.token || (sess && sess.token) || '')
    if (token) delete db.tokens[token]
    saveDb()
    return ok(res, {})
  }

  // ---- 校验 token（客户端进入付费功能前调用，服务端在此判定到期）----
  if (p === '/api/user/check_token' && (req.method === 'GET' || req.method === 'POST')) {
    // 只接受 Authorization 头或 body，杜绝 token 出现在 URL query（易进日志/历史）
    const token = String((sess && sess.token) || b.token || '')
    const account = db.tokens[token]
    if (!account) return fail(res, 1001, '登录已失效')
    return ok(res, { token, ...publicUser(account) })
  }

  // ---- 用户信息 ----
  if (p === '/api/user/token' && req.method === 'POST') {
    const token = String(b.token || (sess && sess.token) || '')
    const account = db.tokens[token]
    if (!account) return fail(res, 1001, '登录已失效')
    return ok(res, publicUser(account))
  }

  // ---- 心跳：客户端每小时一次，服务端顺带结算到期 ----
  if (p === '/api/user/timer' && req.method === 'POST') {
    const token = String(b.token || (sess && sess.token) || '')
    const account = db.tokens[token]
    if (!account) return fail(res, 1001, '登录已失效')
    const info = publicUser(account)
    return ok(res, { is_vip: info.is_vip, is_permanent: info.is_permanent, vip_end_time: info.vip_end_time })
  }

  // ---- 创建支付订单（微信 / 支付宝）----
  if ((p === '/api/user/pay' || p === '/api/user/alipay') && req.method === 'POST') {
    // 只认登录态账号，杜绝在 body 里指定他人账号下单
    if (!requireLogin(res, sess)) return
    const account = sess.account
    if (!db.users[account]) return fail(res, 1001, '请先登录')
    const type = Number(b.type || 1)
    const plan = PLANS[type]
    if (!plan) return fail(res, 1002, '套餐不存在')
    const channel = PAY_CHANNEL[p]
    const order = {
      out_trade_no: outTradeNo(),
      account,
      type,
      pay_name: plan.name,
      pay_price: (plan.price / 100).toFixed(2),
      channel,
      status: 0,
      create_time: now(),
      pay_time: 0
    }
    db.orders.unshift(order)
    saveDb()
    // 二维码内容只含数字订单号，扫码/模拟支付后走 confirm 完成发货
    const payload = String(order.out_trade_no).replace(/\D/g, '').slice(0, 40)
    const img = qrPng(payload).toString('base64')
    return ok(res, { img, out_trade_no: order.out_trade_no, pay_price: order.pay_price, pay_name: plan.name, type })
  }

  // ---- 模拟支付回调（真实环境应由支付平台服务端 notify 调用并验签）----
  // 本地演示无商户私钥，改为强制登录态 + 订单归属校验，避免任意调用给自己发货
  if (p === '/api/user/pay/confirm' && req.method === 'POST') {
    if (!requireLogin(res, sess)) return
    const outTradeNoValue = String(b.out_trade_no || '')
    const order = db.orders.find((o) => o.out_trade_no === outTradeNoValue)
    if (!order) return fail(res, 1001, '订单不存在')
    if (order.account !== sess.account) return fail(res, 1003, '无权操作此订单')
    if (order.status === 1) return ok(res, { already: true, ...publicUser(order.account) })
    order.status = 1
    order.pay_time = now()
    const plan = PLANS[order.type] || PLANS[1]
    const user = db.users[order.account]
    if (user) {
      grantVip(user, plan.days, plan.permanent)
      addJf(order.account, '会员充值', plan.permanent ? 365 : plan.days)
    }
    saveDb()
    return ok(res, publicUser(order.account))
  }

  // ---- 订单列表 ----
  if (p === '/api/user/pay/list' && req.method === 'POST') {
    if (!requireLogin(res, sess)) return
    const list = db.orders
      .filter((o) => o.account === sess.account)
      .slice(0, 50)
      .map((o) => ({
        out_trade_no: o.out_trade_no,
        pay_name: o.pay_name,
        pay_price: o.pay_price,
        status: o.status,
        create_time: o.create_time,
        channel: o.channel
      }))
    return ok(res, list)
  }

  // ---- 兑换码 ----
  if (p === '/api/user/dhm' && req.method === 'POST') {
    if (!requireLogin(res, sess)) return
    const code = String(b.code || '').trim().toUpperCase()
    const rec = db.dhm[code]
    if (!rec) return fail(res, 1002, '兑换码不存在')
    if (rec.used) return fail(res, 1003, '兑换码已被使用')
    const user = db.users[sess.account]
    if (!user) return fail(res, 1001, '账号不存在')
    rec.used = true
    grantVip(user, rec.days)
    saveDb()
    return ok(res, publicUser(sess.account))
  }

  // ---- 签到 / 积分 ----
  if (p === '/api/user/qd' && req.method === 'POST') {
    if (!requireLogin(res, sess)) return
    const d = new Date()
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    if (db.qd[sess.account] === today) return fail(res, 1002, '今天已签到')
    db.qd[sess.account] = today
    addJf(sess.account, '每日签到', 1)
    return ok(res, { integral: 1 })
  }
  if (p === '/api/user/jf_list' && req.method === 'POST') {
    if (!requireLogin(res, sess)) return
    return ok(res, db.jf[sess.account] || [])
  }

  // ---- 健康检查 / 管理接口 ----
  if (p === '/api/health') return ok(res, { ok: true, time: now() })
  if (p === '/api/admin/grant' && req.method === 'POST') {
    if (!isAdmin(req)) return fail(res, 1003, '管理接口鉴权失败')
    const account = String(b.account || '')
    const days = validDays(b.days, 1)
    if (!db.users[account]) return fail(res, 1001, '账号不存在')
    grantVip(db.users[account], days)
    return ok(res, publicUser(account))
  }
  if (p === '/api/admin/dhm' && req.method === 'POST') {
    if (!isAdmin(req)) return fail(res, 1003, '管理接口鉴权失败')
    const code = String(b.code || '').toUpperCase()
    const days = validDays(b.days, 7)
    if (!code) return fail(res, 1001, '兑换码不能为空')
    db.dhm[code] = { days, used: false }
    saveDb()
    return ok(res, { code, days })
  }

  return fail(res, 404, '接口不存在: ' + p)
}

loadDb()
const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error('[auth] 请求处理失败', e)
    fail(res, 500, '服务内部错误')
  })
})
server.listen(PORT, '127.0.0.1', () => {
  console.log(`[auth] 本地用户服务已启动 http://127.0.0.1:${PORT}`)
  console.log(`[auth] 数据文件 ${DATA_FILE}`)
  if (!process.env.AUTH_ADMIN_KEY) {
    console.log(`[auth] 管理接口临时密钥(X-Admin-Key): ${ADMIN_KEY}`)
  }
})
