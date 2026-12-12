import { LICENSE_PUBLIC_KEY } from '../src/main/license-config.ts'
import { renderAdminPage } from './admin-page.mjs'

const encoder = new TextEncoder()

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function sha256(text) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))))
    .map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function respond(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
}

async function sign(payload, secret) {
  const bytes = Uint8Array.from(atob(secret), (char) => char.charCodeAt(0))
  const key = await crypto.subtle.importKey('pkcs8', bytes, 'Ed25519', false, ['sign'])
  const body = base64url(encoder.encode(JSON.stringify({
    ...payload, issuedAt: Date.now(), expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000
  })))
  const signature = await crypto.subtle.sign('Ed25519', key, encoder.encode(body))
  return `${body}.${base64url(new Uint8Array(signature))}`
}

async function verifyToken(token) {
  try {
    const [body, signature] = String(token).split('.')
    if (!body || !signature) return null
    const pem = LICENSE_PUBLIC_KEY.replace(/-----[^-]+-----/g, '').replace(/\s/g, '')
    const key = await crypto.subtle.importKey('spki', Uint8Array.from(atob(pem), (char) => char.charCodeAt(0)), 'Ed25519', false, ['verify'])
    const valid = await crypto.subtle.verify('Ed25519', key,
      Uint8Array.from(atob(signature.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0)), encoder.encode(body))
    return valid ? JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/'))) : null
  } catch { return null }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (request.method !== 'POST' && request.method !== 'GET') return respond({ error: '方法不支持' }, 405)
    if ((url.pathname === '/admin' || url.pathname === '/admin/') && request.method === 'GET') {
      const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)))
      return new Response(renderAdminPage(nonce), { headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
      } })
    }
    if (url.pathname === '/activate' && request.method === 'POST') {
      let input
      try { input = await request.json() } catch { return respond({ error: '请求格式无效' }, 400) }
      const code = String(input.code ?? '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase()
      const deviceId = String(input.deviceId ?? '')
      if (!/^[A-Z0-9]{32}$/.test(code) || !/^[a-f0-9-]{36}$/.test(deviceId)) return respond({ error: '兑换码无效' }, 400)
      const row = await env.DB.prepare('SELECT id FROM codes WHERE code_hash = ? AND revoked_at IS NULL')
        .bind(await sha256(code)).first()
      if (!row) return respond({ error: '兑换码无效或已停用' }, 403)
      const existing = await env.DB.prepare('SELECT 1 FROM activations WHERE code_id = ? AND device_id = ?')
        .bind(row.id, deviceId).first()
      if (!existing) {
        const result = await env.DB.prepare(`INSERT INTO activations (code_id, device_id, created_at)
          SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM activations WHERE code_id = ?) < 2`)
          .bind(row.id, deviceId, new Date().toISOString(), row.id).run()
        if (!result.meta.changes) return respond({ error: '此兑换码已激活两台电脑，请联系卖家解绑' }, 409)
      }
      return respond({ license: await sign({ v: 1, codeId: row.id, deviceId }, env.SIGNING_KEY) })
    }
    if (url.pathname === '/renew' && request.method === 'POST') {
      let input
      try { input = await request.json() } catch { return respond({ error: '请求格式无效' }, 400) }
      const claims = await verifyToken(input.license)
      if (claims?.v !== 1 || typeof claims.codeId !== 'string' || typeof claims.deviceId !== 'string') {
        return respond({ error: '授权凭证无效' }, 403)
      }
      const active = await env.DB.prepare(`SELECT 1 FROM activations a JOIN codes c ON c.id = a.code_id
        WHERE a.code_id = ? AND a.device_id = ? AND c.revoked_at IS NULL`)
        .bind(claims.codeId, claims.deviceId).first()
      if (!active) return respond({ error: '此设备的授权已失效' }, 403)
      return respond({ license: await sign({ v: 1, codeId: claims.codeId, deviceId: claims.deviceId }, env.SIGNING_KEY) })
    }
    if (!url.pathname.startsWith('/admin/')) return respond({ error: '接口不存在' }, 404)
    if (!env.ADMIN_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.ADMIN_TOKEN}`) return respond({ error: '未授权' }, 401)
    if (url.pathname === '/admin/codes' && request.method === 'POST') {
      let input
      try { input = await request.json() } catch { return respond({ error: '请求格式无效' }, 400) }
      const code = String(input.code ?? '').toUpperCase()
      const id = String(input.id ?? '').trim().toUpperCase()
      if (!/^[A-F0-9]{32}$/.test(code) || !/^[A-Z][A-Z0-9_]{2,31}$/.test(id)) {
        return respond({ error: '名称需为 3–32 位，以字母开头，只能包含字母、数字和下划线' }, 400)
      }
      const hash = await sha256(code)
      const existing = await env.DB.prepare('SELECT code_hash, revoked_at FROM codes WHERE id = ?').bind(id).first()
      if (existing && existing.code_hash !== hash) return respond({ error: '名称已被使用，请换一个名称' }, 409)
      if (existing?.revoked_at) return respond({ error: '这个名称已停用，不能重复使用' }, 409)
      if (!existing) await env.DB.prepare('INSERT INTO codes (id, code_hash, created_at) VALUES (?, ?, ?)')
        .bind(id, hash, new Date().toISOString()).run()
      return respond({ id })
    }
    if (url.pathname === '/admin/codes' && request.method === 'GET') {
      const rows = await env.DB.prepare(`SELECT c.id, c.created_at, c.revoked_at,
        GROUP_CONCAT(a.device_id) AS device_ids
        FROM codes c LEFT JOIN activations a ON a.code_id = c.id GROUP BY c.id ORDER BY c.created_at DESC`).all()
      return respond({ codes: rows.results })
    }
    if (request.method === 'POST' && (url.pathname === '/admin/revoke' || url.pathname === '/admin/unbind')) {
      let input
      try { input = await request.json() } catch { return respond({ error: '请求格式无效' }, 400) }
      if (typeof input.id !== 'string') return respond({ error: '缺少编号' }, 400)
      if (url.pathname === '/admin/revoke') {
        await env.DB.prepare('UPDATE codes SET revoked_at = ? WHERE id = ?').bind(new Date().toISOString(), input.id).run()
      } else {
        if (typeof input.deviceId !== 'string') return respond({ error: '缺少设备编号' }, 400)
        await env.DB.prepare('DELETE FROM activations WHERE code_id = ? AND device_id = ?').bind(input.id, input.deviceId).run()
      }
      return respond({ ok: true })
    }
    return respond({ error: '接口不存在' }, 404)
  }
}
