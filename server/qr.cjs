'use strict'
/**
 * 极简 QR Code（Model 2 / Version 1 / 纠错级别 L / 数字模式）生成器。
 * 只依赖 Node 内置 zlib，用来给本地支付服务生成可扫描的订单二维码。
 * Version 1-L 数字模式最多 41 位数字，足够编码订单号。
 */

const zlib = require('node:zlib')

const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x
  LOG[x] = i
  x <<= 1
  if (x & 0x100) x ^= 0x11d
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]
}

/** 生成 deg 次 RS 生成多项式，低次项在前 */
function rsGenerator(deg) {
  let g = [1]
  for (let i = 0; i < deg; i++) {
    const next = new Array(g.length + 1).fill(0)
    for (let j = 0; j < g.length; j++) {
      next[j] ^= gfMul(g[j], EXP[i])
      next[j + 1] ^= g[j]
    }
    g = next
  }
  return g
}

const GEN = rsGenerator(7) // Version 1-L: 19 data codewords + 7 ecc codewords
const GEN_HIGH = GEN.slice(0, 7).reverse()

function rsEcc(data) {
  const ecc = new Array(7).fill(0)
  for (const b of data) {
    const factor = b ^ ecc[0]
    ecc.shift()
    ecc.push(0)
    for (let i = 0; i < 7; i++) ecc[i] ^= gfMul(GEN_HIGH[i], factor)
  }
  return ecc
}

function appendBits(num, len, out) {
  for (let i = len - 1; i >= 0; i--) out.push((num >>> i) & 1)
}

/** 返回 21x21 的布尔矩阵（true=黑） */
function makeMatrix(digits) {
  if (!/^\d{1,41}$/.test(digits)) throw new Error('QR numeric payload must be 1-41 digits')

  const bits = []
  appendBits(0x1, 4, bits) // 数字模式
  appendBits(digits.length, 10, bits) // Version 1 数字模式字符计数位宽 = 10
  for (let i = 0; i < digits.length; ) {
    const n = Math.min(3, digits.length - i)
    appendBits(Number(digits.slice(i, i + n)), n === 3 ? 10 : n === 2 ? 7 : 4, bits)
    i += n
  }
  const capacity = 19 * 8
  appendBits(0, Math.min(4, capacity - bits.length), bits)
  while (bits.length % 8 !== 0) bits.push(0)
  const data = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]
    data.push(byte)
  }
  for (let pad = 0xec; data.length < 19; pad ^= 0xec ^ 0x11) data.push(pad)

  const codewords = data.concat(rsEcc(data))
  const size = 21
  const isFunc = Array.from({ length: size }, () => new Array(size).fill(false))
  const modules = Array.from({ length: size }, () => new Array(size).fill(false))

  const setFunc = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return
    isFunc[y][x] = true
    modules[y][x] = dark
  }

  // 三个定位图形 + 分隔符
  for (const [cx, cy] of [[3, 3], [17, 3], [3, 17]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        setFunc(cx + dx, cy + dy, dist !== 2 && dist !== 4)
      }
    }
  }
  // 定时图形
  for (let i = 8; i <= 12; i++) {
    setFunc(i, 6, i % 2 === 0)
    setFunc(6, i, i % 2 === 0)
  }
  // 固定黑模块
  setFunc(8, 13, true)
  // 格式信息区占位
  for (let i = 0; i <= 8; i++) {
    if (!isFunc[i][8]) setFunc(i, 8, false)
    if (!isFunc[8][i]) setFunc(8, i, false)
  }
  for (let i = size - 8; i < size; i++) {
    if (!isFunc[i][8]) setFunc(i, 8, false)
    if (!isFunc[8][i]) setFunc(8, i, false)
  }
  // 预留格式信息（占位后仍算功能图形，数据填充会跳过）

  // 数据填充：右上开始，两列一组蛇形
  let bitPos = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0
      const y = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j++) {
        const x = right - j
        if (isFunc[y][x]) continue
        let dark = false
        if (bitPos < codewords.length * 8) {
          dark = ((codewords[bitPos >>> 3] >>> (7 - (bitPos & 7))) & 1) === 1
        }
        if ((x + y) % 2 === 0) dark = !dark // 掩码 0
        modules[y][x] = dark
        bitPos++
      }
    }
  }

  // 格式信息：ECC L = 01，掩码 0，BCH(15,5) + 0x5412
  const data5 = (0b01 << 3) | 0
  let rem = data5
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  const format = (((data5 << 10) | rem) ^ 0x5412) & 0x7fff
  const bit = (i) => ((format >>> i) & 1) === 1
  for (let i = 0; i <= 5; i++) modules[8][i] = bit(i)
  modules[8][7] = bit(6)
  modules[8][8] = bit(7)
  modules[7][8] = bit(8)
  for (let i = 9; i < 15; i++) modules[14 - i][8] = bit(i)
  for (let i = 0; i < 8; i++) modules[size - 1 - i][8] = bit(i)
  for (let i = 8; i < 15; i++) modules[8][size - 15 + i] = bit(i)
  modules[size - 8][8] = true // 固定黑模块

  return modules
}

function crc32(buf) {
  let table = crc32.table
  if (!table) {
    table = crc32.table = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[i] = c >>> 0
    }
  }
  let c = 0xffffffff
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** 生成 PNG Buffer（灰度，6 倍放大 + 4 模块静区） */
function qrPng(digits, scale = 6) {
  const m = makeMatrix(String(digits))
  const modules = m.length + 8
  const width = modules * scale
  const raw = Buffer.alloc((width + 1) * width)
  for (let y = 0; y < width; y++) {
    const row = y * (width + 1)
    raw[row] = 0 // filter: none
    const my = Math.floor(y / scale) - 4
    for (let x = 0; x < width; x++) {
      const mx = Math.floor(x / scale) - 4
      const dark = my >= 0 && my < m.length && mx >= 0 && mx < m.length && m[my][mx]
      raw[row + 1 + x] = dark ? 0 : 255
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(width, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 0 // grayscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

module.exports = { qrPng, makeMatrix }
