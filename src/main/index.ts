import { app, globalShortcut, webContents } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { registerIpc } from './ipc'
import {
  applyAutoLaunch,
  broadcastToAll,
  createWindow,
  getCursorPosition,
  getWindow,
  handleOutsideClick,
  handleSessionEvents,
  hideAll,
  openPanel,
  restoreFocus,
  sendCommand,
  setCursorPosition,
  setQuitting,
  showAll,
  toggleBoss
} from './windows'
import { createTray, refreshTrayMenu } from './tray'
import { registerAll } from './shortcuts'
import { installMouseHook, isMouseHookActive, uninstallMouseHook } from './mousehook'
import { getSettings, setSettings } from './settings'
import { watchWeread } from './weread'
import { getAuthState, initAuth, onAuthStateChanged, registerAuthIpc, stopServer } from './auth'
import { IPC, normalizeAccelerator, VIEW_WINDOWS } from '../shared'

/**
 * 启动时按登录态决定落地页：
 * - 未登录 → 登录/注册页；
 * - 已登录 → 微信读书连接首页（与点底部「首页」一致），由用户决定是否进入阅读网页。
 */
function openDefaultView(): void {
  if (!getAuthState().is_login) {
    createWindow('account')
    return
  }
  // 再次唤起（二次启动实例/Dock 激活）：阅读窗口还在就恢复上次的阅读页面，
  // 与托盘左键一致；没有阅读窗口才进面板首页。
  const reader = getWindow('web')
  if (reader && !reader.isDestroyed()) showAll()
  else openPanel('/home')
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => openDefaultView())

  // 被控网页里所有「新开标签页」的链接（target=_blank / window.open）一律
  // 加载进同一个 webview，不弹新窗口、不转给系统浏览器
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url) && !contents.isDestroyed()) {
        void contents.loadURL(url).catch(() => {})
      }
      return { action: 'deny' }
    })
  })

  app.whenReady().then(() => {
    registerIpc()
    registerAuthIpc()
    // 微信读书登录态：Cookie 一变就推给所有窗口（首页模块实时切换 未登录/已登录）
    watchWeread((loggedIn) => broadcastToAll(IPC.wereadState, { loggedIn }))
    applyAutoLaunch(getSettings().autoLaunch)
    registerAll()
    installMouseHook(handleOutsideClick)
    handleSessionEvents()
    onAuthStateChanged(() => {
      refreshTrayMenu()
      // 退出/登录失效时，主进程已销毁浏览窗口；这里确保登录窗口立刻可见
      if (!getAuthState().is_login && process.env.WEBPAGE_SETTING_SELFTEST !== '1') {
        openPanel('/account')
      }
    })
    createTray()

    // initAuth() 先同步 loadState()，再异步拉起本地服务；所以这里可以立刻按
    // 登录态开窗，不必等服务端校验，避免冷启动时窗口迟迟不出现。
    const authReady = initAuth()
    const wasLogin = getAuthState().is_login
    void authReady.then(() => {
      // 保存的 token 校验失败会被清空：补一次窗口纠正，从网页页退回登录首页。
      // 自检模式会主动创建全部窗口，不要在那里干扰检查。
      if (
        wasLogin &&
        !getAuthState().is_login &&
        process.env.WEBPAGE_SETTING_SELFTEST !== '1' &&
        !getWindow('account') &&
        getWindow('web')?.isVisible()
      ) {
        getWindow('web')?.hide()
        openPanel('/account')
      }
    })
    openDefaultView()

    // 可选自检：WEBPAGE_SETTING_SELFTEST=1 npm start，打开网页设置窗口并核验状态后自动退出。
    if (process.env.WEBPAGE_SETTING_SELFTEST === '1') {
      const root = app.getAppPath()
      const holdSeconds = Math.max(6, Number(process.env.WEBPAGE_SETTING_SELFTEST_HOLD ?? 12))
      const originalOpacity = getSettings().opacity
      for (const kind of VIEW_WINDOWS) createWindow(kind)

      setTimeout(async () => {
        setSettings({ opacity: 0.4 })
        const win = getWindow('web')
        console.log('[selftest] 网页设置窗口透明度:', win ? win.getOpacity().toFixed(2) : 'n/a')
        const boss = getSettings().bossKey
        console.log(
          '[selftest] 老板键:',
          boss,
          '→',
          normalizeAccelerator(boss),
          '注册状态:',
          globalShortcut.isRegistered(normalizeAccelerator(boss))
        )
        const focusKey = getSettings().focusKey
        console.log(
          '[selftest] 回到窗口键:',
          focusKey,
          '注册状态:',
          globalShortcut.isRegistered(normalizeAccelerator(focusKey))
        )
        if (process.env.WEBPAGE_SETTING_SELFTEST_BOSS === '1' && win) {
          hideAll()
          console.log('[selftest] 窗口显隐逻辑（直接调用）隐藏后可见:', win.isVisible())
          showAll()
          console.log('[selftest] 窗口显隐逻辑（直接调用）显示后可见:', win.isVisible())
        }
        if (process.env.WEBPAGE_SETTING_SELFTEST_FOCUS === '1' && win) {
          hideAll()
          restoreFocus(false)
          console.log('[selftest] 恢复焦点后可见:', win.isVisible(), '聚焦:', win.isFocused())
          await new Promise((resolve) => setTimeout(resolve, 600))
          try {
            const id = await win.webContents.executeJavaScript(
              'document.querySelector("webview")?.getWebContentsId?.() ?? 0'
            )
            const guest = Number(id) ? webContents.fromId(Number(id)) : null
            if (guest) {
              const info = await guest.executeJavaScript(`
                (function () {
                  var active = document.activeElement ? document.activeElement.tagName : 'none';
                  return JSON.stringify({
                    active: active,
                    focused: document.hasFocus(),
                    scroll: window.scrollY || document.documentElement.scrollTop || 0
                  });
                })()
              `)
              console.log('[selftest] 网页焦点:', info)
              const before = await guest.executeJavaScript(
                'window.scrollY || document.documentElement.scrollTop || 0'
              )
              try {
                const down = {
                  type: 'keyDown' as const,
                  keyCode: 'Down' as const,
                  code: 'ArrowDown',
                  windowsVirtualKeyCode: 40,
                  nativeVirtualKeyCode: 40
                }
                guest.sendInputEvent(down)
                guest.sendInputEvent({ ...down, type: 'keyUp' as const })
              } catch (error) {
                console.warn('[selftest] 方向键注入失败', error)
              }
              await new Promise((resolve) => setTimeout(resolve, 350))
              const after = await guest.executeJavaScript(
                'window.scrollY || document.documentElement.scrollTop || 0'
              )
              console.log('[selftest] ↓ 键滚动:', `${before}->${after}`)
            } else {
              console.log('[selftest] 未取得 webview guest')
            }
          } catch (error) {
            console.warn('[selftest] 网页焦点验证失败', error)
          }
        }
        if (process.env.WEBPAGE_SETTING_SELFTEST_WINDOW === '1' && win) {
          await new Promise((resolve) => setTimeout(resolve, 900))
          try {
            const id = await win.webContents.executeJavaScript(
              'document.querySelector("webview")?.getWebContentsId?.() ?? 0'
            )
            const guest = Number(id) ? webContents.fromId(Number(id)) : null
            if (guest) {
              await guest.executeJavaScript('window.scrollTo(0, 40); true')
              const before = await guest.executeJavaScript('window.scrollY || 0')
              sendCommand('focus-web')
              await new Promise((resolve) => setTimeout(resolve, 500))
              const after = await guest.executeJavaScript('window.scrollY || 0')
              console.log(
                '[selftest] 焦点归还前后滚动位置:',
                `${before}->${after}`,
                Number(before) === Number(after) ? '保持(未跳回页首)' : '被改动'
              )
            }
          } catch (error) {
            console.warn('[selftest] 滚动位置验证失败', error)
          }
          console.log('[selftest] 置顶状态:', win.isAlwaysOnTop())
          showAll()
          await new Promise((resolve) => setTimeout(resolve, 200))
          console.log(
            '[selftest] 重新显示后:',
            '可见=',
            win.isVisible(),
            '置顶=',
            win.isAlwaysOnTop(),
            '聚焦=',
            win.isFocused()
          )
          console.log('[selftest] 点击窗口外隐藏需真实鼠标点击，见外部验证（程序内 blur 无法模拟）')
        }
        if (process.env.WEBPAGE_SETTING_SELFTEST_CURSOR === '1' && win) {
          const before = await getCursorPosition()
          restoreFocus(true)
          await new Promise((resolve) => setTimeout(resolve, 1400))
          const after = await getCursorPosition()
          console.log(
            '[selftest] 鼠标指针:',
            before ? `${before.x},${before.y}` : 'n/a',
            '->',
            after ? `${after.x},${after.y}` : 'n/a'
          )
          if (before) {
            setCursorPosition(before.x, before.y)
            console.log('[selftest] 指针已还原')
          }
        }
        if (win) {
          try {
            const before = win.getBounds()
            await win.webContents.executeJavaScript('window.api.moveWindowBy(40, 25)')
            await new Promise((resolve) => setTimeout(resolve, 250))
            const after = win.getBounds()
            console.log('[selftest] 窗口位移:', `${before.x},${before.y}`, '->', `${after.x},${after.y}`)
          } catch (error) {
            console.warn('[selftest] 位移验证失败', error)
          }
        }
        if (win) {
          const inspect = await win.webContents.executeJavaScript(`
            (function () {
              const t = document.querySelector('.toolbar-stack');
              const h = document.querySelector('.toolbar-handle');
              const s = document.querySelector('.drag-strip');
              return 'toolbar=' + (t ? 'visible' : 'hidden') +
                     ' handle=' + (h ? 'present' : 'absent') +
                     ' dragStrip=' + (s ? 'present' : 'removed');
            })()
          `)
          console.log('[selftest] 窗口层状态:', inspect)
        }
        if (process.env.WEBPAGE_SETTING_SELFTEST_TOOLBAR === '1') {
          const clickHandle = async (): Promise<string> => {
            const result = await win?.webContents.executeJavaScript(`
              (function () {
                const el = document.querySelector('.toolbar-handle');
                if (!el) return 'no handle';
                el.click();
                return 'clicked';
              })()
            `)
            await new Promise((resolve) => setTimeout(resolve, 250))
            return String(result)
          }
          await clickHandle()
          const collapsed = await win?.webContents.executeJavaScript(`
            (function () {
              return (document.querySelector('.toolbar-stack') ? 'toolbar=visible' : 'toolbar=hidden') +
                ' dragStrip=' + (document.querySelector('.drag-strip') ? 'present' : 'absent');
            })()
          `)
          console.log('[selftest] 点击箭头收起后:', collapsed)
          await clickHandle()
          const expanded = await win?.webContents.executeJavaScript(
            `document.querySelector('.toolbar-stack') ? 'toolbar=visible' : 'toolbar=hidden'`
          )
          console.log('[selftest] 再次点击箭头展开后:', expanded)
        }
        if (process.env.WEBPAGE_SETTING_SELFTEST_RESIZE === '1' && win) {
          showAll()
          await new Promise((resolve) => setTimeout(resolve, 400))
          const before = win.getBounds()
          const result = await win.webContents
            .executeJavaScript(`
              (function () {
                const el = document.querySelector('.rz-e');
                if (!el) return 'no resize zone';
                const rect = el.getBoundingClientRect();
                const cx = rect.left + rect.width / 2;
                const cy = rect.top + rect.height / 2;
                const mk = (type, x) => new PointerEvent(type, {
                  bubbles: true, pointerId: 7, pointerType: 'mouse',
                  clientX: x, clientY: cy, button: 0
                });
                el.dispatchEvent(mk('pointerdown', cx));
                for (let i = 1; i <= 6; i++) el.dispatchEvent(mk('pointermove', cx + i * 8));
                el.dispatchEvent(mk('pointerup', cx + 48));
                return 'ok';
              })()
            `)
            .catch((e) => 'js-fail:' + String(e).slice(0, 80))
          await new Promise((resolve) => setTimeout(resolve, 400))
          const after = win.getBounds()
          console.log(
            '[selftest] 边缘缩放:',
            result,
            '宽度',
            `${before.width} -> ${after.width}`,
            after.width > before.width ? '(已放大)' : '(未变化?)'
          )
        }
        // 纯文字模式诊断：钻进 guest 网页，把注入状态挖出来落盘，
        // 用于排查「设置了黑字但页面看不到/颜色不对」一类问题
        if (win) {
          try {
            const id = await win.webContents.executeJavaScript(
              'document.querySelector("webview")?.getWebContentsId?.() ?? 0'
            )
            const guest = Number(id) ? webContents.fromId(Number(id)) : null
            if (guest) {
              const diag = await guest.executeJavaScript(`
                (function () {
                  var sheetInfo = 'none';
                  try {
                    sheetInfo = window.__webpage_setting_text_sheet
                      ? window.__webpage_setting_text_sheet.cssRules.length + ' rules'
                      : 'none';
                  } catch (e) { sheetInfo = 'err:' + e.message; }
                  var canvasG = window.__webpage_setting_text_canvas;
                  var canvasInfo = null;
                  if (canvasG) {
                    var ov = [];
                    for (var i = 0; i < canvasG.overlays.length; i++) {
                      var o = canvasG.overlays[i];
                      ov.push({
                        w: o.width, h: o.height,
                        opacity: o.style.opacity,
                        srcOpacity: o.__src ? o.__src.style.opacity : null,
                        srcW: o.__src ? o.__src.width : null,
                        srcH: o.__src ? o.__src.height : null
                      });
                    }
                    canvasInfo = { overlays: ov, timer: !!canvasG.timer, params: canvasG.params };
                  }
                  var bodyBg = '', htmlBg = '', sampleColor = '';
                  try { bodyBg = getComputedStyle(document.body).backgroundColor; } catch (e) { bodyBg = 'err:' + e.message; }
                  try { htmlBg = getComputedStyle(document.documentElement).backgroundColor; } catch (e) { htmlBg = 'err:' + e.message; }
                  try {
                    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                    var node = null;
                    while ((node = walker.nextNode())) {
                      if (node.textContent.trim().length > 4) {
                        var el = node.parentElement;
                        var st = getComputedStyle(el);
                        sampleColor = st.color + ' | fill:' + st.webkitTextFillColor + ' | tag:' + el.tagName +
                          ' | fs:' + st.fontSize + ' | text:' + node.textContent.trim().slice(0, 12);
                        break;
                      }
                    }
                  } catch (e) { sampleColor = 'err:' + e.message; }
                  return JSON.stringify({
                    url: location.href.slice(0, 90),
                    visibility: document.visibilityState,
                    adoptedSheets: (document.adoptedStyleSheets || []).length,
                    textSheet: sheetInfo,
                    bodyBg: bodyBg,
                    htmlBg: htmlBg,
                    sampleText: sampleColor,
                    canvasCount: document.querySelectorAll('canvas').length,
                    canvas: canvasInfo
                  });
                })()
              `)
              console.log('[selftest] guest 纯文字诊断:', diag)
              fs.writeFileSync(path.join(root, '_diag_guest.json'), String(diag))
              try {
                const image = await guest.capturePage()
                fs.writeFileSync(path.join(root, '_capture_guest.png'), image.toPNG())
                console.log('[selftest] guest 截图已保存')
              } catch (error) {
                console.warn('[selftest] guest 截图失败', error)
              }
            } else {
              console.log('[selftest] 未取得 guest（纯文字诊断跳过）')
            }
          } catch (error) {
            console.warn('[selftest] 纯文字诊断失败', error)
          }
        }
        for (const kind of ['setting', 'web'] as const) {
          const target = getWindow(kind)
          if (!target) continue
          try {
            const image = await target.webContents.capturePage()
            const file = path.join(root, `_capture_${kind}.png`)
            fs.writeFileSync(file, image.toPNG())
            console.log('[selftest] 截图已保存', file)
          } catch (error) {
            console.warn('[selftest] 截图失败', kind, error)
          }
        }
        if (process.env.WEBPAGE_SETTING_SELFTEST_CLICK === '1' && win) {
          await new Promise((resolve) => setTimeout(resolve, 600))
          console.log('[selftest] 鼠标钩子:', isMouseHookActive() ? 'active' : 'inactive')
          showAll()
          await new Promise((resolve) => setTimeout(resolve, 450))
          const b = win.getBounds()
          handleOutsideClick(b.x + Math.floor(b.width / 2), b.y + Math.floor(b.height / 2))
          await new Promise((resolve) => setTimeout(resolve, 250))
          console.log('[selftest] 点击窗口内部后可见(应为 true):', win.isVisible())
          handleOutsideClick(b.x - 80, b.y - 80)
          await new Promise((resolve) => setTimeout(resolve, 250))
          console.log('[selftest] 点击窗口外部后可见(应为 false):', win.isVisible())
          showAll()
          await new Promise((resolve) => setTimeout(resolve, 500))
          handleOutsideClick(b.x - 80, b.y - 80)
          await new Promise((resolve) => setTimeout(resolve, 250))
          console.log(
            '[selftest] Alt+/ 重新显示后再次点击外部(应 false，即已再次隐藏):',
            win.isVisible()
          )
        }
        if (process.env.WEBPAGE_SETTING_SELFTEST_INPUT === '1' && win) {
          // 分层输入定位：guest 页面挂 mousedown 计数器，先 OS 真实点击（外部注入），
          // 再 Chromium sendInputEvent 注入，对比 guest.__c 计数即可判断断在哪一层。
          showAll()
          await new Promise((resolve) => setTimeout(resolve, 900))
          try {
            const id = await win.webContents.executeJavaScript(
              'document.querySelector("webview")?.getWebContentsId?.() ?? 0'
            )
            const guest = Number(id) ? webContents.fromId(Number(id)) : null
            if (!guest) {
              console.log('[selftest-input] 未取得 webview guest')
            } else {
              await guest.executeJavaScript(
                'window.__c=0; document.addEventListener("mousedown",function(){window.__c++;},true); "hooked"'
              )
              const b = win.getBounds()
              console.log(
                `[selftest-input] 等待外部真实点击 窗口物理中心约 DIP(${b.x + b.width / 2},${b.y + b.height / 2})`
              )
              await new Promise((resolve) => setTimeout(resolve, 6000))
              const afterOs = await guest.executeJavaScript('window.__c')
              console.log(`[selftest-input] OS 真实点击后 guest 计数: ${afterOs}`)
              try {
                guest.sendInputEvent({
                  type: 'mouseDown' as const,
                  x: Math.floor(b.width / 2),
                  y: Math.floor(b.height / 2),
                  button: 'left' as const,
                  clickCount: 1
                })
                guest.sendInputEvent({
                  type: 'mouseUp' as const,
                  x: Math.floor(b.width / 2),
                  y: Math.floor(b.height / 2),
                  button: 'left' as const,
                  clickCount: 1
                })
              } catch (error) {
                console.warn('[selftest-input] sendInputEvent 失败', error)
              }
              await new Promise((resolve) => setTimeout(resolve, 800))
              const afterChromium = await guest.executeJavaScript('window.__c')
              console.log(
                `[selftest-input] Chromium 注入后 guest 计数: ${afterChromium}（比 OS 后多 1 = guest 输入链路正常）`
              )
              console.log(
                `[selftest-input] 窗口聚焦状态: focused=${win.isFocused()} fg可拿到=${win.webContents.isFocused()}`
              )
              // 持续监控：每 10s 重查 guest（页面导航会换 id），记录输入死亡时间点
              // 同时在宿主页记录 mousedown 落点元素（判断点击被谁吃掉）
              await win.webContents
                .executeJavaScript(
                  `window.__h=[]; document.addEventListener("mousedown",function(e){
                     var el = document.elementFromPoint(e.clientX, e.clientY);
                     window.__h.push((el?el.tagName:'?')+'/'+String(el&&el.className||'').slice(0,40));
                   }, true); "host-hooked"`
                )
                .catch(() => {})
              const holdSec = Math.max(30, Number(process.env.WEBPAGE_SETTING_SELFTEST_HOLD ?? 60))
              const monitor = setInterval(() => {
                win.webContents
                  .executeJavaScript(
                    `(function(){
                       var wv = document.querySelector('webview');
                       var r = wv ? wv.getBoundingClientRect() : null;
                       return JSON.stringify({
                         clicks: window.__h.length,
                         last: window.__h.slice(-3),
                         wvRect: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null,
                         win: [innerWidth, innerHeight]
                       });
                     })()`
                  )
                  .then((s) => console.log('[selftest-input] 宿主:', s))
                  .catch((e) => console.log('[selftest-input] 宿主查询失败:', String(e).slice(0, 100)))
                win.webContents
                  .executeJavaScript('document.querySelector("webview")?.getWebContentsId?.() ?? 0')
                  .then((id) => {
                    const g = Number(id) ? webContents.fromId(Number(id)) : null
                    if (!g) return console.log('[selftest-input] 无 guest')
                    return g.executeJavaScript('String(window.__c ?? 0) + "|" + location.href.slice(0,60)')
                      .then((s) => console.log('[selftest-input] guest.__c =', s))
                      .catch((e) => console.log('[selftest-input] guest 查询失败:', String(e).slice(0, 100)))
                  })
                  .catch((e) => console.log('[selftest-input] 宿主查询失败:', String(e).slice(0, 100)))
              }, 10000)
              setTimeout(() => clearInterval(monitor), Math.max(10, holdSec - 4) * 1000)
            }
          } catch (error) {
            console.warn('[selftest-input] 失败', error)
          }
        }
        // 放在最后：老板键切换会隐藏/显示窗口，避免影响上面的检查
        if (process.env.WEBPAGE_SETTING_SELFTEST_TOGGLE === '1') {
          showAll()
          await new Promise((resolve) => setTimeout(resolve, 1700))
          console.log('[selftest] 起始可见:', getWindow('web')?.isVisible())
          toggleBoss()
          await new Promise((resolve) => setTimeout(resolve, 200))
          console.log('[selftest] 第 1 次老板键后可见:', getWindow('web')?.isVisible())
          toggleBoss()
          await new Promise((resolve) => setTimeout(resolve, 300))
          console.log('[selftest] 第 2 次老板键后可见:', getWindow('web')?.isVisible())
          await new Promise((resolve) => setTimeout(resolve, 1800))
          console.log('[selftest] 静置 1.8s 后可见(不应被自动隐藏):', getWindow('web')?.isVisible())
        }
      }, 2500)

      setTimeout(() => {
        setSettings({ opacity: originalOpacity })
        setQuitting(true)
        app.quit()
      }, holdSeconds * 1000)
    }

    console.log('[webpage-setting] 启动完成，版本', app.getVersion())

    // 主线程心跳：WEBPAGE_SETTING_HEARTBEAT=1 时每 250ms 打一行时间戳。
    // 分析日志里相邻 beat 的间隔即可定位「主线程停滞」发生的时间与时长。
    if (process.env.WEBPAGE_SETTING_HEARTBEAT === '1') {
      setInterval(() => console.log('[beat]', Date.now()), 250)
    }

    // 主线程冻结模拟：WEBPAGE_SETTING_SELFTEST_BLOCK_MS=15000 npm start → 启动 5 秒后
    // 主线程忙等 15 秒。修复验证点：主线程挂死期间，助手钩子回调不写管道
    // （事件压内存队列），系统鼠标必须全程流畅；恢复后 Alt+/ 仍能唤回窗口。
    const blockMs = Number(process.env.WEBPAGE_SETTING_SELFTEST_BLOCK_MS || 0)
    if (blockMs > 0) {
      setTimeout(() => {
        console.log('[selftest-block] 主线程开始忙等', blockMs, 'ms（此刻起可注入真实/合成鼠标按键）')
        const end = Date.now() + blockMs
        while (Date.now() < end) {
          /* 同步忙等：模拟主线程挂死、不读管道 */
        }
        console.log('[selftest-block] 主线程已恢复')
      }, 5000)
    }
  })
}

// 托盘常驻：关闭所有窗口不退出应用
app.on('window-all-closed', () => {
  /* intentionally empty */
})

app.on('activate', () => openDefaultView())

app.on('before-quit', () => {
  setQuitting(true)
  globalShortcut.unregisterAll()
  uninstallMouseHook()
  stopServer()
})
