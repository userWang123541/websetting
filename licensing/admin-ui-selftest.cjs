const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const resultPath = join(tmpdir(), 'qingyue-admin-ui-selftest.json')
const { adminToken } = JSON.parse(readFileSync(join(process.env.APPDATA, '轻阅授权', 'secrets.json'), 'utf8'))
let win
let testCodeId

async function until(expression, timeout = 35000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await win.webContents.executeJavaScript(expression)
    if (result) return result
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  throw new Error('页面操作超时')
}

function revoke(id) {
  const data = JSON.stringify({ id }).replaceAll('"', '\\"')
  const config = [
    'url = "https://license.wereadwork.site/admin/revoke"',
    'request = "POST"',
    `header = "Authorization: Bearer ${adminToken}"`,
    'header = "Content-Type: application/json"',
    `data = "${data}"`
  ].join('\n')
  const response = spawnSync('curl.exe', ['--silent', '--show-error', '--max-time', '25', '--config', '-'], {
    input: config, encoding: 'utf8'
  })
  if (response.status !== 0 || !JSON.parse(response.stdout).ok) throw new Error('测试码停用失败')
}

app.whenReady().then(async () => {
  try {
    win = new BrowserWindow({ show: false, webPreferences: { partition: `admin-test-${Date.now()}` } })
    await win.loadURL('https://license.wereadwork.site/admin')
    const title = await win.webContents.executeJavaScript('document.title')
    assert.equal(title, '轻阅 · 兑换码管理')
    await win.webContents.executeJavaScript(`document.getElementById('admin-token').value = ${JSON.stringify(adminToken)}; document.getElementById('login-form').requestSubmit()`)
    await until("!document.getElementById('dashboard').hidden", 30000)
    await win.webContents.executeJavaScript(`document.getElementById('code-name').value = 'TEST_${Date.now()}'`)
    await win.webContents.executeJavaScript("document.getElementById('create').click()")
    const entry = await until("JSON.parse(localStorage.getItem('qingyue-admin-last-code-v1') || 'null')", 5000)
    testCodeId = entry.id
    let created
    try {
      created = await until("(() => { const entry = JSON.parse(localStorage.getItem('qingyue-admin-last-code-v1') || 'null'); return entry && !entry.pending ? entry : null })()", 30000)
    } catch {
      await win.webContents.executeJavaScript("document.getElementById('retry').click()")
      created = await until("(() => { const entry = JSON.parse(localStorage.getItem('qingyue-admin-last-code-v1') || 'null'); return entry && !entry.pending ? entry : null })()", 30000)
    }
    assert.match(created.code, /^[A-F0-9]{32}$/)
    assert.match(created.id, /^TEST_[0-9]+$/)
    const visible = await win.webContents.executeJavaScript("document.getElementById('last-value').textContent")
    assert.equal(visible, created.code)
    revoke(testCodeId)
    writeFileSync(resultPath, JSON.stringify({ ok: true, login: true, created: true, visible: true, revoked: true }))
  } catch (error) {
    if (testCodeId) {
      try { revoke(testCodeId) } catch { /* 留给人工核对 */ }
    }
    writeFileSync(resultPath, JSON.stringify({ ok: false, error: String(error), testCodeId }))
  } finally {
    win?.destroy()
    app.quit()
  }
})
