import { app, globalShortcut, webContents } from 'electron'
import { registerIpc } from './ipc'
import { applyAutoLaunch, broadcastToAll, createWindow, getWindow, handleOutsideClick, handleSessionEvents, openPanel, setQuitting, showAll } from './windows'
import { createTray } from './tray'
import { registerAll } from './shortcuts'
import { installMouseHook, uninstallMouseHook } from './mousehook'
import { getSettings } from './settings'
import { watchWeread } from './weread'
import { getAuthState, initAuth, onAuthStateChanged, registerAuthIpc, stopServer } from './auth'
import { IPC } from '../shared'
import { startSelftest } from './selftest'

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
  if (reader) showAll()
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

    if (process.env.WEBPAGE_SETTING_SELFTEST === '1') startSelftest()

    console.log('[轻阅] 启动完成，版本', app.getVersion())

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
