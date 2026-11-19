<script setup lang="ts">
import { settings } from '../store'

defineProps<{ name: string; showSetting?: boolean }>()

function close(): void {
  window.api.windowControl('close')
}
</script>

<template>
  <div class="chrome drag">
    <slot name="leading" />
    <span class="name">{{ name }}</span>
    <span class="grow" />
    <div class="no-drag" style="display: flex; align-items: center; gap: 4px">
      <slot name="actions" />
      <button v-if="showSetting" class="icon-btn" title="打开网页设置" @click="window.api.focusWindow('setting')">设</button>
      <button class="icon-btn close" title="关闭窗口" @click="close">×</button>
    </div>
  </div>
</template>
