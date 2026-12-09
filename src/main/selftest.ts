import { app, globalShortcut, webContents } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { getSettings, setSettings } from './settings'
import {
  createWindow,
  getCursorPosition,
  getWindow,
  handleOutsideClick,
  hideAll,
  restoreFocus,
  sendCommand,
  setCursorPosition,
  setQuitting,
  showAll,
  toggleBoss
} from './windows'
import { isMouseHookActive } from './mousehook'
import { normalizeAccelerator } from '../shared'

/**
 * 自检模式（WEBPAGE_SETTING_SELFTEST=1，由 debug-selftest.bat 启动）：
 * 打开阅读窗口后逐项核验透明度、快捷键、显隐、焦点、缩放、点击隐藏等状态，
 * 结果打到控制台，并在应用目录落盘诊断文件；到时自动退出。
 * 只做诊断，不参与正常启动流程。
 */
export function startSelftest(): void {
    const root = app.getAppPath()
    const holdSeconds = Math.max(6, Number(process.env.WEBPAGE_SETTING_SELFTEST_HOLD ?? 12))
    const originalOpacity = getSettings().opacity
    createWindow('web')

    setTimeout(async () => {
      setSettings({ opacity: 0.4 })
      const win = getWindow('web')
      console.log('[selftest] 阅读透明度/窗口透明度:', getSettings().opacity.toFixed(2), win ? win.getOpacity().toFixed(2) : 'n/a')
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
      // 去背景诊断：钻进 guest 网页，把注入状态挖出来落盘，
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
            console.log('[selftest] guest 去背景诊断:', diag)
            fs.writeFileSync(path.join(root, '_diag_guest.json'), String(diag))
            try {
              const image = await guest.capturePage()
              fs.writeFileSync(path.join(root, '_capture_guest.png'), image.toPNG())
              console.log('[selftest] guest 截图已保存')
            } catch (error) {
              console.warn('[selftest] guest 截图失败', error)
            }
          } else {
            console.log('[selftest] 未取得 guest（去背景诊断跳过）')
          }
        } catch (error) {
          console.warn('[selftest] 去背景诊断失败', error)
        }
      }
      if (win) {
        try {
          const image = await win.webContents.capturePage()
          const file = path.join(root, '_capture_web.png')
          fs.writeFileSync(file, image.toPNG())
          console.log('[selftest] 截图已保存', file)
        } catch (error) {
          console.warn('[selftest] 截图失败', error)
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
