<script setup lang="ts">
import { closeWindow, hideWindow } from '../windowControl'
</script>

<template>
  <div class="chrome drag">
    <slot name="leading" />
    <span class="grow" />
    <div class="chrome-actions no-drag">
      <slot name="actions" />
      <button class="icon-btn" type="button" title="隐藏到托盘" aria-label="隐藏到托盘" @click="hideWindow">−</button>
      <button class="icon-btn close" type="button" title="退出系统" aria-label="退出系统" @click="closeWindow">×</button>
    </div>
  </div>
</template>
