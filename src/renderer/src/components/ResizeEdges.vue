<script setup lang="ts">
import { computed, ref } from 'vue'

/**
 * 自定义边缘缩放热区。
 *
 * 背景：主窗口是 frameless + transparent，Windows 下 Electron 会剥离
 * WS_THICKFRAME，系统级「拖拽窗口边缘缩放」不可用（Electron 官方文档的
 * transparent 窗口已知限制）。这里在窗口四周铺 8 条隐形热区，拖拽时把
 * 增量交给主进程的 windowResizeBy 逐帧应用，等效原生边缘缩放，且支持
 * 任意小尺寸（不设最小宽高）。
 */
type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const EDGES: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']
const props = defineProps<{ horizontalOnly?: boolean }>()
const activeEdges = computed(() => props.horizontalOnly ? ['e', 'w'] as Edge[] : EDGES)

const dragging = ref<Edge | null>(null)
let lastX = 0
let lastY = 0

function onDown(event: PointerEvent, edge: Edge): void {
  if (event.button !== 0) return
  const el = event.currentTarget as HTMLElement
  try {
    el.setPointerCapture(event.pointerId)
  } catch {
    /* 合成事件不支持捕获时忽略 */
  }
  dragging.value = edge
  // 用屏幕绝对坐标：从左边/上边缩放时窗口位置会移动，clientX/Y 会反向漂移导致尺寸弹回
  lastX = event.screenX
  lastY = event.screenY
}

function onMove(event: PointerEvent): void {
  const edge = dragging.value
  if (!edge) return
  // 松开事件丢失时的兜底：真实鼠标移动事件自带按键状态，没有左键按着
  // 就说明这次缩放早已结束。否则窗口隐藏/失焦后状态残留，鼠标随便一动
  // 窗口就跟着变形、位置乱跑（看起来像「窗口自己移动」）。
  if ((event.buttons & 1) === 0) {
    dragging.value = null
    return
  }
  const dx = event.screenX - lastX
  const dy = event.screenY - lastY
  if (!dx && !dy) return
  lastX = event.screenX
  lastY = event.screenY
  window.api.resizeWindowBy(edge, dx, dy)
}

function onUp(event: PointerEvent): void {
  if (!dragging.value) return
  dragging.value = null
  const el = event.currentTarget as HTMLElement
  try {
    if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId)
  } catch {
    /* ignore */
  }
}

/** 指针捕获被系统收走（元素隐藏、焦点切换等）：松开事件不会再回来，直接结束。 */
function onLostCapture(): void {
  dragging.value = null
}
</script>

<template>
  <div
    v-for="edge in activeEdges"
    :key="edge"
    class="rz"
    :class="[`rz-${edge}`, { 'rz-horizontal': horizontalOnly }]"
    @pointerdown="onDown($event, edge)"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @lostpointercapture="onLostCapture"
  />
</template>

<style scoped>
.rz {
  position: absolute;
  z-index: 30;
  touch-action: none;
  user-select: none;
  /* 缩放热区必须显式 no-drag：否则会落在标题栏/顶部拖动带的热区内，鼠标事件被系统拖窗吞掉 */
  -webkit-app-region: no-drag;
}
.rz-n {
  top: 0;
  left: 8px;
  right: 8px;
  height: 6px;
  cursor: ns-resize;
}
.rz-s {
  bottom: 0;
  left: 8px;
  right: 8px;
  height: 6px;
  cursor: ns-resize;
}
.rz-e {
  right: 0;
  top: 8px;
  bottom: 8px;
  width: 5px;
  cursor: ew-resize;
}
.rz-w {
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 6px;
  cursor: ew-resize;
}
.rz-horizontal {
  top: 0;
  bottom: 0;
}
.rz-ne {
  top: 0;
  right: 0;
  width: 14px;
  height: 14px;
  cursor: nesw-resize;
}
.rz-nw {
  top: 0;
  left: 0;
  width: 14px;
  height: 14px;
  cursor: nwse-resize;
}
.rz-se {
  bottom: 0;
  right: 0;
  width: 14px;
  height: 14px;
  cursor: nwse-resize;
}
.rz-sw {
  bottom: 0;
  left: 0;
  width: 14px;
  height: 14px;
  cursor: nesw-resize;
}
</style>
