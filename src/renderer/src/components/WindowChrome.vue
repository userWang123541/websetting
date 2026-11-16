<script setup lang="ts">
import { settings, updateSettings } from '../store'

defineProps<{ name: string }>()

async function togglePin(): Promise<void> {
  await updateSettings({ alwaysOnTop: !settings.alwaysOnTop })
}

function openSetting(): void {
  window.api.focusWindow('setting')
}

function close(): void {
  window.api.windowControl('close')
}
</script>

<template>
  <div class="chrome drag">
    <span class="name">{{ name }}</span>
    <slot name="center" />
    <span class="grow" />
    <div class="no-drag" style="display: flex; align-items: center; gap: 4px">
      <slot name="actions" />
      <button
        class="icon-btn"
        :style="settings.alwaysOnTop ? 'color:#3c6cdf;background:rgba(60,108,223,.1)' : ''"
        title="切换置顶"
        @click="togglePin"
      >
        顶
      </button>
      <button class="icon-btn" title="打开偏好设置" @click="openSetting">设</button>
      <button class="icon-btn close" title="关闭窗口" @click="close">×</button>
    </div>
  </div>
</template>
