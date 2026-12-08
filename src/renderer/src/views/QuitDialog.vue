<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

const busy = ref(false)

async function choose(choice: 'cancel' | 'quit'): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    await window.api.quitChoice(choice)
  } finally {
    busy.value = false
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') void choose('cancel')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <section class="quit-dialog" role="dialog" aria-modal="true" aria-labelledby="quit-title">
    <h1 id="quit-title">退出轻阅？</h1>
    <p>退出后将关闭所有窗口并停止本地服务。</p>
    <div class="actions">
      <button type="button" class="cancel" :disabled="busy" @click="choose('cancel')">取消</button>
      <button type="button" class="quit" :disabled="busy" @click="choose('quit')">退出</button>
    </div>
  </section>
</template>

<style scoped>
.quit-dialog {
  box-sizing: border-box;
  width: calc(100% - 24px);
  height: calc(100% - 24px);
  margin: 12px;
  padding: 24px;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 12px 34px rgba(20, 24, 28, .2);
}
h1 {
  margin: 0;
  color: #1b1b1b;
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
}
p {
  margin: 10px 0 0;
  color: #868686;
  font-size: 14px;
  line-height: 23px;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: auto;
}
.actions button {
  height: 30px;
  padding: 0 13px;
  border: 0;
  border-radius: 7px;
  font-size: 13px;
  cursor: pointer;
}
.actions button:disabled { opacity: .55; cursor: default; }
.cancel { background: #f1f1f1; color: #242424; }
.quit { background: #fff0f0; color: #ed5353; }
</style>
