const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')

async function main() {
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/src/views/WebView.vue'), 'utf8')
  const template = source.split('const DOM_LINE_SCRIPT = `')[1].split('`')[0]
  const script = new Function(`return \`${template}\``)()
    .replace('__DELTA__', 'null')
    .replace('__ARROW_ENABLED__', 'true')
  await app.whenReady()
  const win = new BrowserWindow({ show: false, width: 800, height: 320, webPreferences: { offscreen: true } })
  const html = `<!doctype html><style>body{margin:0;font:20px/31px sans-serif}p{margin:0 0 24px}</style>
    ${Array.from({ length: 30 }, (_, i) => `<p>第${i + 1}行正文文字用于测量</p>`).join('')}`
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  await win.webContents.executeJavaScript(script)
  const result = await win.webContents.executeJavaScript(`
    (() => {
      const snap = window.__webpageSettingSnap;
      const positions = [];
      const targets = [1, 2, 1];
      for (const [index, key] of ['ArrowDown', 'ArrowDown', 'ArrowUp'].entries()) {
        if (!snap.navigateLine(key)) throw new Error('方向键未找到目标行');
        const range = document.createRange();
        range.selectNodeContents(document.querySelectorAll('p')[targets[index]]);
        const rect = range.getClientRects()[0];
        positions.push({ scrollY: window.scrollY, top: rect.top, bottom: rect.bottom });
      }
      return positions;
    })()
  `)
  assert.ok(result[1].scrollY > result[0].scrollY)
  assert.equal(result[2].scrollY, result[0].scrollY)
  for (const item of result) {
    assert.ok(Math.abs(item.top) <= 1, `目标行未贴顶：${item.top}`)
    assert.ok(item.bottom <= 31, `目标行底部超出单行可见高度：${item.bottom}`)
  }
  await win.webContents.executeJavaScript(`
    (() => {
      const fragment = document.createDocumentFragment();
      for (let i = 0; i < 4500; i++) {
        const paragraph = document.createElement('p');
        paragraph.textContent = '前面的正文';
        fragment.appendChild(paragraph);
      }
      for (let i = 0; i < 13; i++) {
        const paragraph = document.createElement('p');
        paragraph.textContent = '章节末尾正文';
        if (i === 0) paragraph.id = 'long-start';
        fragment.appendChild(paragraph);
      }
      document.body.appendChild(fragment);
    })()
  `)
  await win.webContents.executeJavaScript(`window.scrollTo(0, document.getElementById('long-start').offsetTop)`)
  const startTop = await win.webContents.executeJavaScript(`document.getElementById('long-start').getBoundingClientRect().top`)
  assert.ok(Math.abs(startTop) <= 1, `长章节测试未滚到起始行：${startTop}`)
  await win.webContents.executeJavaScript(script)
  const longChapter = await win.webContents.executeJavaScript(`
    (() => {
      const before = window.scrollY;
      const beforeTop = document.getElementById('long-start').getBoundingClientRect().top;
      if (!window.__webpageSettingSnap.navigateLine('ArrowDown')) throw new Error('长章节无法定位下一行');
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('long-start').nextElementSibling);
      return { before, beforeTop, after: window.scrollY, targetTop: range.getClientRects()[0].top };
    })()
  `)
  assert.ok(Math.abs(longChapter.targetTop) <= 1, `长章节末尾目标行未贴顶：${JSON.stringify(longChapter)}`)
  win.destroy()
  console.log('离屏浏览器逐行定位：通过')
  app.quit()
}

main().catch((error) => {
  console.error(error)
  app.exit(1)
})
