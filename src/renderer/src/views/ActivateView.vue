<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { closeWindow, hideWindow } from '../windowControl'
import appIcon from '../assets/qingyue-icon.png'

const router = useRouter()
const code = ref('')
const busy = ref(false)
const error = ref('')

async function activate(): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await window.api.licenseActivate(code.value.trim())
    await router.replace('/home')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '激活失败，请稍后重试'
  } finally {
    busy.value = false
  }
}

async function retrySavedLicense(): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (await window.api.licenseStatus()) await router.replace('/home')
    else error.value = '尚未恢复授权，请联网后重试或输入兑换码。'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '验证失败，请稍后重试'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="activation">
    <header class="panel-head drag">
      <img class="head-app-icon" :src="appIcon" alt="" aria-hidden="true" />
      <span class="head-label">激活轻阅</span>
      <span class="head-spacer" />
      <button class="icon-btn no-drag" type="button" title="隐藏到托盘" aria-label="隐藏到托盘" @click="hideWindow">−</button>
      <button class="icon-btn close no-drag" type="button" title="退出系统" aria-label="退出系统" @click="closeWindow">×</button>
    </header>
    <div class="activation-body">
      <div class="activation-card">
        <span class="activation-mark">轻阅</span>
        <h1>激活轻阅</h1>
        <p>输入购买后收到的兑换码，即可使用全部功能。首次激活需要联网。</p>
        <form @submit.prevent="activate">
          <label for="redeem-code">兑换码</label>
          <input id="redeem-code" v-model="code" autocomplete="off" spellcheck="false" placeholder="请输入兑换码" :disabled="busy" />
          <p v-if="error" class="activation-error" role="alert">{{ error }}</p>
          <button type="submit" :disabled="busy || !code.trim()">{{ busy ? '正在激活…' : '立即激活' }}</button>
        </form>
        <button class="retry-button" type="button" :disabled="busy" @click="retrySavedLicense">已兑换过？重试验证</button>
        <small>一枚兑换码最多激活两台电脑；换机请联系卖家解绑。</small>
      </div>
    </div>
  </main>
</template>

<style scoped>
.activation { height: 100%; display: flex; flex-direction: column; background: #f5f4ee; color: #173329; }
.activation-body { flex: 1; min-height: 0; display: flex; overflow-y: auto; padding: 24px; }
.activation-card { width: min(100%, 390px); margin: auto; padding: 30px; border: 1px solid #d8e2d7; border-radius: 18px; background: white; box-shadow: 0 20px 50px #183b2012; }
.activation-mark { color: #408568; font-size: 13px; font-weight: 700; letter-spacing: .2em; }
h1 { margin: 16px 0 8px; font-size: 26px; }
p { margin: 0 0 25px; color: #63746a; line-height: 1.6; font-size: 13px; }
form { display: grid; gap: 11px; }
label { font-size: 13px; font-weight: 600; }
input { width: 100%; padding: 13px 14px; border: 1px solid #c9d7cb; border-radius: 10px; outline: none; font-size: 15px; text-transform: uppercase; }
input:focus { border-color: #408568; }
.activation-card button { padding: 13px; border: 0; border-radius: 10px; background: #347b60; color: white; font-size: 14px; font-weight: 600; cursor: pointer; }
.activation-card button:disabled { opacity: .55; cursor: default; }
.activation-error { margin: 0; color: #b23b3b; }
.activation-card .retry-button { width: 100%; margin-top: 10px; background: transparent; color: #347b60; }
small { display: block; margin-top: 21px; color: #829087; font-size: 11px; line-height: 1.5; }
</style>
