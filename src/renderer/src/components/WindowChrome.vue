<script setup lang="ts">
import { settings } from '../store'

defineProps<{ name?: string }>()

function close(): void {
  window.api.windowControl('close')
}
</script>

<template>
  <div class="chrome drag">
    <slot name="leading" />
    <span v-if="name" class="name">{{ name }}</span>
    <span class="grow" />
    <div class="chrome-actions no-drag">
      <slot name="actions" />
      <button class="icon-btn close" title="关闭窗口" @click="close">×</button>
    </div>
  </div>
</template>
