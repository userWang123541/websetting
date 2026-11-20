import { app, Menu, nativeImage, screen, Tray } from 'electron'
import path from 'node:path'
import {
  focusWindow,
  setQuitting,
  setTrayMenuOpen,
  showWebToolbar,
  toggleBoss
} from './windows'
import { getAuthState } from './auth'

let tray: Tray | null = null
let contextMenu: Menu | null = null

function buildMenu(): Menu {
  const auth = getAuthState()
  const status = !auth.is_login ? '未登录' : auth.is_vip ? '会员' : '已登录'
  const menu = Menu.buildFromTemplate([
    // 主入口跟随登录态：未登录先进品牌登录页，已登录直接回低显眼的网页窗口。
    // 隐藏/显示切换交给托盘图标左键（老板键），这里保持纯打开语义。
    {
      label: auth.is_login ? '打开网页窗口' : '登录 / 注册',
      click: () => focusWindow(auth.is_login ? 'web' : 'account')
    },
    // 设置面板入口：登录系统那次改动把它误删了，导致设置只剩快捷键能进。
    // 这里恢复为常驻二级入口，未登录/已登录都能打开（调透明度、老板键、纯文字等）。
    { label: '打开网页设置', click: () => focusWindow('setting') },
    // 网页窗口可在收起状态下只留网页；这里给出鼠标入口，显式展开顶部工具条
    { label: '显示工具条', click: () => showWebToolbar() },
    // 账号中心固定为二级入口（会员、支付、兑换、订单）
    { label: '账号中心', click: () => focusWindow('account') },
    { label: `登录状态：${status}`, enabled: false },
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

export function refreshTrayMenu(): void {
  if (!tray || tray.isDestroyed()) return
  contextMenu = buildMenu()
  tray.setContextMenu(contextMenu)
}

type IconBounds = { x: number; y: number; width: number; height: number }

/**
 * 不用 setContextMenu：那样菜单弹出位置完全由 Windows 决定，固定贴在托盘图标
 * 上/下方（用户看到的"在下方"）。改为 right-click 里手动 popUpContextMenu，
 * 把菜单弹到图标右侧。Windows 上 position 是屏幕坐标。
 * 若图标贴近屏幕右缘、右侧放不下菜单，则钳制到工作区内保证菜单完整可见。
 * iconBounds 用右键事件自带的图标矩形（贴合点击时刻），无效时回退 getBounds。
 */
function popMenuToRight(iconBounds?: IconBounds): void {
  if (!tray || tray.isDestroyed() || !contextMenu) return
  const b =
    iconBounds && iconBounds.width > 0 && iconBounds.height > 0
      ? iconBounds
      : tray.getBounds()
  const area = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea
  // 六项菜单的估算尺寸，仅用于边界钳制，不参与实际绘制
  const menuW = 180
  const menuH = 210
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
