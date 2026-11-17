import { app, Menu, nativeImage, Tray } from 'electron'
import path from 'node:path'
import { getSettings, setSettings } from './settings'
import {
  applyAlwaysOnTop,
  clampOpacity,
  focusWindow,
  hideAll,
  isBossHidden,
  openWindow,
  restoreFocus,
  sendCommand,
  setQuitting,
  setTrayMenuOpen,
  showAll,
  toggleBoss
} from './windows'

let tray: Tray | null = null

function adjust(delta: number): void {
  const value = getSettings().opacity + delta
  setSettings({ opacity: clampOpacity(Math.round(value * 100) / 100) })
}

function buildMenu(): Menu {
  const settings = getSettings()
  const menu = Menu.buildFromTemplate([
    {
      label: isBossHidden() ? '显示网页设置窗口' : '隐藏网页设置窗口',
      click: () => toggleBoss()
    },
    { type: 'separator' },
    { label: '打开网页设置窗口', click: () => openWindow('web') },
    { label: '回到窗口（恢复焦点）', click: () => restoreFocus() },
    { label: '展开 / 收起工具条', click: () => sendCommand('toolbar') },
    { label: '网页设置', click: () => focusWindow('setting') },
    { type: 'separator' },
    {
      label: '沉浸模式（隐藏上方工具条）',
      type: 'checkbox',
      checked: settings.immersive,
      click: () => {
        setSettings({ immersive: !getSettings().immersive })
        refreshMenu()
      }
    },
    {
      label: '窗口透明度',
      submenu: [
        { label: '提高透明度', click: () => adjust(-0.1) },
        { label: '降低透明度', click: () => adjust(0.1) },
        { label: '透明度最高', click: () => setSettings({ opacity: 0.2 }) },
        { label: '透明度最低', click: () => setSettings({ opacity: 1 }) }
      ]
    },
    {
      label: settings.alwaysOnTop ? '取消置顶' : '置顶窗口',
      click: () => {
        const value = !getSettings().alwaysOnTop
        setSettings({ alwaysOnTop: value })
        applyAlwaysOnTop(value)
        refreshMenu()
      }
    },
    {
      label: '点击窗口外自动隐藏',
      type: 'checkbox',
      checked: settings.hideOnBlur,
      click: () => {
        setSettings({ hideOnBlur: !getSettings().hideOnBlur })
        refreshMenu()
      }
    },
    { type: 'separator' },
    { label: '全部显示', click: () => showAll() },
    { label: '全部隐藏', click: () => hideAll() },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        setQuitting(true)
        app.quit()
      }
    }
  ])
  menu.on('menu-will-show', () => setTrayMenuOpen(true))
  menu.on('menu-will-close', () => setTrayMenuOpen(false))
  return menu
}

function refreshMenu(): void {
  if (tray && !tray.isDestroyed()) tray.setContextMenu(buildMenu())
}

export function createTray(): Tray {
  const icon = nativeImage.createFromPath(path.join(app.getAppPath(), 'resources/tray.png'))
  tray = new Tray(icon)
  tray.setToolTip('网页设置')
  tray.setContextMenu(buildMenu())
  tray.on('click', () => toggleBoss())
  return tray
}
