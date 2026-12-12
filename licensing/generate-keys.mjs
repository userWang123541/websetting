import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.env.APPDATA, '轻阅授权')
const publicPath = join(import.meta.dirname, '..', 'src', 'main', 'license-config.ts')
const secretPath = join(dir, 'secrets.json')
if (existsSync(secretPath) || existsSync(publicPath)) throw new Error('授权密钥已存在，拒绝覆盖')

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const signingKey = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
const verifyKey = publicKey.export({ format: 'pem', type: 'spki' }).toString()
const adminToken = randomBytes(32).toString('hex')
mkdirSync(dir, { recursive: true })
writeFileSync(secretPath, JSON.stringify({ signingKey, adminToken }, null, 2), { mode: 0o600 })
writeFileSync(publicPath, `export const LICENSE_PUBLIC_KEY = ${JSON.stringify(verifyKey)}\nexport const LICENSE_API_URL = ''\n`)
console.log(`密钥已生成；管理密钥保存在 ${secretPath}`)
