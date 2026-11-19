import { app, Menu, nativeImage, screen, Tray } from 'electron'
import path from 'node:path'
import {
  focusWindow,
  setQuitting,
  setTrayMenuOpen,
  toggleBoss
} from './windows'

let tray: Tray | null = null
let contextMenu: Menu | null = null

function buildMenu(): Menu {
  const menu = Menu.buildFromTemplate([
    // 固定文案「打开网页窗口」：菜单只在构建时取值，无法跟随窗口状态实时更新；
    // 隐藏/显示切换交给托盘图标左键（老板键），这里保持纯打开语义，避免出现"打开"却隐藏
    { label: '打开网页窗口', click: () => focusWindow('web') },
    { label: '打开网页设置', click: () => focusWindow('setting') },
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

type IconBounds = { x: number; y: number; width: number; height: number }

/**
 * 不用 setContextMenu：那样菜单弹出位置完全由 Windows 决定，固定贴在托盘图标
 * 上/下方（用户看到的"在下方"）。改为 right-click 里手动 popUpContextMenu，
 * 把菜单弹到图标右侧。Windows 上 position 是屏幕坐标。
 * 若图标贴近屏幕右缘、右侧放不下菜单，则钳制到工作区内保证菜单完整可见。
 * Windows 的 TrackPopupMenu 自身也会避开屏幕边缘，这里只做粗钳制兜底。
 * iconBounds 用右键事件自带的图标矩形（贴合点击时刻），无效时回退 getBounds。
 */
function popMenuToRight(iconBounds?: IconBounds): void {
  if (!tray || tray.isDestroyed() || !contextMenu) return
  const b =
    iconBounds && iconBounds.width > 0 && iconBounds.height > 0
      ? iconBounds
      : tray.getBounds()
  const area = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea
  // 三项菜单的估算尺寸，仅用于边界钳制，不参与实际绘制
  const menuW = 160
  const menuH = 110
  let x = Math.round(b.x + b.width)
  let y = Math.round(b.y)
  // 上界用 max 包一层，防止工作区比菜单还小时上下界倒挂
  x = Math.min(Math.max(x, area.x), Math.max(area.x, area.x + area.width - menuW))
  y = Math.min(Math.max(y, area.y), Math.max(area.y, area.y + area.height - menuH))
  tray.popUpContextMenu(contextMenu, { x, y })
}

export function createTray(): Tray {
  const icon = nativeImage.createFromPath(path.join(app.getAppPath(), 'resources/tray.png'))
  tray = new Tray(icon)
  tray.setToolTip('网页设置')
  // 不再用 setContextMenu 交给系统定位；手动在右键时弹到右侧
  contextMenu = buildMenu()
  tray.on('right-click', (_event, bounds) => popMenuToRight(bounds))
  tray.on('click', () => toggleBoss())
  return tray
}
