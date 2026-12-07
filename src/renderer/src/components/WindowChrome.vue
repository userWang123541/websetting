<script setup lang="ts">
function close(): void {
  window.api.windowControl('close')
}
</script>

<template>
  <div class="chrome drag">
    <slot name="leading" />
    <span class="grow" />
    <div class="chrome-actions no-drag">
      <button class="icon-btn close" title="关闭窗口" @click="close">×</button>
    </div>
  </div>
</template>
