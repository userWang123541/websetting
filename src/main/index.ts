import { app, globalShortcut, webContents } from 'electron'
import { enableLicenseControls, registerIpc } from './ipc'
import { applyAutoLaunch, broadcastToAll, getWindow, handleSessionEvents, openPanel, setQuitting, showAll } from './windows'
import { createTray } from './tray'
import { uninstallMouseHook } from './mousehook'
import { getSettings } from './settings'
import { watchWeread } from './weread'
import { IPC } from '../shared'
import { ensureActivated, isActivated } from './license'

function openDefaultView(): void {
  if (!isActivated()) {
    openPanel('/activate')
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

  app.whenReady().then(async () => {
    await ensureActivated()
    registerIpc()
    // 微信读书登录态：Cookie 一变就推给所有窗口（首页模块实时切换 未登录/已登录）
    watchWeread((loggedIn) => broadcastToAll(IPC.wereadState, { loggedIn }))
    applyAutoLaunch(getSettings().autoLaunch)
    enableLicenseControls()
    handleSessionEvents()
    createTray()

    openDefaultView()

    console.log('[轻阅] 启动完成，版本', app.getVersion())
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
})
