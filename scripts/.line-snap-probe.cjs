const { app, BrowserWindow } = require('electron')

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 420,
    height: 80,
    show: true,
    webPreferences: { webviewTag: true, nodeIntegration: true, contextIsolation: false, sandbox: false }
  })
  const guest = 'data:text/html,' + encodeURIComponent('<body style="margin:0"><div style="height:900px">正文</div></body>')
  const host = `<body style="margin:0;height:32px;overflow:hidden"><webview id="reader" src="${guest}" style="display:block;width:100%;min-height:320px"></webview></body>`
  await win.loadURL('data:text/html,' + encodeURIComponent(host))
  const result = await win.webContents.executeJavaScript(`(async () => {
    const el = document.getElementById('reader');
    if (!el.getWebContentsId()) await new Promise((resolve, reject) => {
      el.addEventListener('dom-ready', resolve, { once: true });
      setTimeout(() => reject(new Error('webview timeout')), 8000);
    });
    const innerHeight = await el.executeJavaScript('window.innerHeight');
    const captureHeight = (await el.capturePage()).getSize().height;
    const fullCaptureHeight = (await el.capturePage({ x: 0, y: 0, width: 300, height: 320 })).getSize().height;
    return { hostHeight: document.body.getBoundingClientRect().height, webviewHeight: el.getBoundingClientRect().height, innerHeight, captureHeight, fullCaptureHeight };
  })()`)
  console.log(JSON.stringify(result))
  app.quit()
}).catch((error) => { console.error(error); app.exit(1) })
