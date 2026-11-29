import { app, Menu, nativeImage, screen, Tray } from 'electron'
import path from 'node:path'
import {
  getWindow,
  hideAll,
  openPanel,
  setQuitting,
  setTrayMenuOpen,
  showAll,
  showWebToolbar
} from './windows'
import { getAuthState } from './auth'

let tray: Tray | null = null
let contextMenu: Menu | null = null

function openMainView(): void {
  hideAll()
  openPanel(getAuthState().is_login ? '/home' : '/account')
}

/**
 * 托盘左键（再次唤起）：只要阅读窗口还在（哪怕被「点击别处」隐藏过），就原样
 * 恢复上次的阅读页面——窗口只是 hide 过，webview 状态原封不动，不会丢阅读进度。
 * 阅读窗口不存在（首次打开，或已被面板页销毁）才进面板首页。
 * 之前每次都 openPanel('/home') 会销毁阅读窗口，表现为「闪一下变成首页」。
 */
function reopenApp(): void {
  const reader = getWindow('web')
  if (getAuthState().is_login && reader && !reader.isDestroyed()) {
    showAll()
    return
  }
  openMainView()
}

function buildMenu(): Menu {
  const auth = getAuthState()
  const status = !auth.is_login ? '未登录' : auth.is_vip ? '会员' : '已登录'
  const menu = Menu.buildFromTemplate([
    // 菜单项是显式入口：就是要进首页/登录页，与托盘左键的「恢复上次阅读」分开
    {
      label: auth.is_login ? '打开首页' : '登录 / 注册',
      click: openMainView
    },
    // 设置与账号共用同一个面板窗口，不再各自新建窗口
    { label: '打开网页设置', click: () => openPanel('/setting'), enabled: auth.is_login },
    // 网页窗口可在收起状态下只留网页；这里给出鼠标入口，显式展开顶部工具条
    { label: '显示工具条', click: () => showWebToolbar(), enabled: auth.is_login },
    // 账号中心固定为二级入口（会员、支付、兑换、订单）
    { label: '账号中心', click: () => openPanel('/account') },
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
  tray.on('click', reopenApp)
  return tray
}
