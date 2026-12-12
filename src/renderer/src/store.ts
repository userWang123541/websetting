import { reactive } from 'vue'
import { DEFAULT_SETTINGS } from '../../shared'
import type { AppSettings } from '../../shared'

export const settings = reactive<AppSettings>({
  ...DEFAULT_SETTINGS,
  bounds: {}
})
export const status = reactive({ message: '' })

// 乐观更新并发控制：快速连点开关/滑块时会有多个 setSettings 在途。
// 每个响应携带的是「该请求被处理时」的完整快照，旧响应会把后一次更新的
// 乐观值覆盖回去（开关闪一下回弹）。用序号只接受最新响应；未确认期间
// 忽略服务端广播的过期快照，由最新响应做权威校正。
let pendingUpdates = 0
let latestSeq = 0

function applySettings(next: AppSettings): void {
  Object.assign(settings, next)
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<void> {
  const seq = ++latestSeq
  pendingUpdates++
  // 先本地乐观更新：所有依赖 settings 的 watch（页面缩放、去背景、UA 等）
  // 才能在本次交互里立即触发，而不是等 IPC 往返写盘后才生效。
  applySettings(patch as AppSettings)
  try {
    const next = await window.api.setSettings(patch)
    // 只接受最新一次更新的完整结果（含主进程规范化，如空 webUrl 回退）
    if (seq === latestSeq) applySettings(next)
  } catch (error) {
    if (seq === latestSeq) applySettings(await window.api.getSettings())
    flash(error instanceof Error ? error.message : '设置更新失败')
  } finally {
    pendingUpdates--
  }
}

export async function initStore(): Promise<void> {
  applySettings(await window.api.getSettings())
  window.api.onSettingsChange((next: AppSettings) => {
    // 有未确认的乐观更新时忽略广播：它是早于最新更新的快照，覆盖会回弹。
    // 没有 pending 时正常应用，用于跨窗口同步（设置窗口改了网页窗口的设置）。
    if (pendingUpdates === 0) applySettings(next)
  })
}

let messageTimer: number | null = null

export function flash(message: string): void {
  status.message = message
  if (messageTimer !== null) window.clearTimeout(messageTimer)
  messageTimer = window.setTimeout(() => {
    if (status.message === message) status.message = ''
  }, 2200)
}
