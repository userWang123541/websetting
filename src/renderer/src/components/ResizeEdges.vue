<script setup lang="ts">
import { ref } from 'vue'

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
</script>

<template>
  <div
    class="rz rz-n"
    @pointerdown="onDown($event, 'n')"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
  />
  <div
    class="rz rz-s"
    @pointerdown="onDown($event, 's')"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
  />
  <div
    class="rz rz-e"
    @pointerdown="onDown($event, 'e')"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
  />
  <div
    class="rz rz-w"
    @pointerdown="onDown($event, 'w')"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
  />
  <div
    class="rz rz-ne"
    @pointerdown="onDown($event, 'ne')"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
  />
  <div
    class="rz rz-nw"
    @pointerdown="onDown($event, 'nw')"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
  />
  <div
    class="rz rz-se"
    @pointerdown="onDown($event, 'se')"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
  />
  <div
    class="rz rz-sw"
    @pointerdown="onDown($event, 'sw')"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
  />
</template>

<style scoped>
.rz {
  position: absolute;
  z-index: 30;
  touch-action: none;
  user-select: none;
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
