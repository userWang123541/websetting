<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { auth, authApi, authStatus, flashAuth } from '../auth'
import { formatRemain } from '../../../shared/auth'
import type { AuthServerInfo } from '../../../shared/api'
import ResizeEdges from '../components/ResizeEdges.vue'

type Mode = 'login' | 'register'

const mode = ref<Mode>('login')
const agreed = ref(false)
const form = reactive({ account: '', passwd: '', phone: '', code: '' })
const countdown = ref(0)
let countdownTimer: number | null = null

const pay = reactive({ type: 1, channel: 'pay' as 'pay' | 'alipay', qr: '', orderNo: '', price: '', planName: '' })
const plans = [
  { type: 1, name: '半年卡', price: '9.90', days: 180 },
  { type: 2, name: '年卡', price: '17.90', days: 365 },
  { type: 3, name: '永久卡', price: '29.90', days: 0 }
]
const serverInfo = ref<AuthServerInfo | null>(null)
const vipRemain = ref('')

const canSubmit = computed(() => {
  if (!agreed.value || !form.account || form.passwd.length < 6) return false
  if (mode.value === 'register') return /^1\d{10}$/.test(form.phone) && form.code.length >= 4
  return true
})

function tick(): void {
  vipRemain.value = auth.is_permanent ? '永久有效' : auth.is_vip ? formatRemain(auth.vip_end_time) : ''
}

let tickTimer: number | null = null

async function refreshMeta(): Promise<void> {
  serverInfo.value = await window.api.authServerStatus()
}

async function sendCode(): Promise<void> {
  if (countdown.value > 0) return
  if (!/^1\d{10}$/.test(form.phone)) return flashAuth('请输入 11 位手机号')
  const res = await authApi<{ dev_code?: string }>('/api/user/code', 'POST', {
    phone: form.phone,
    type: mode.value === 'register' ? 0 : 1
  })
  if (res.code !== 0) return
  if (res.data?.dev_code) {
    form.code = res.data.dev_code
    flashAuth('本地服务验证码已自动填入')
  } else {
    flashAuth('验证码已发送')
  }
  countdown.value = 60
  countdownTimer = window.setInterval(() => {
    countdown.value -= 1
    if (countdown.value <= 0 && countdownTimer !== null) {
      window.clearInterval(countdownTimer)
      countdownTimer = null
    }
  }, 1000)
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return flashAuth('请完整填写信息并同意用户协议')
  const path = mode.value === 'login' ? '/api/user/login' : '/api/user/register'
  const body: Record<string, unknown> = { account: form.account, passwd: form.passwd }
  if (mode.value === 'register') {
    body.phone = form.phone
    body.code = form.code
  }
  const res = await authApi(path, 'POST', body)
  if (res.code === 0) {
    form.passwd = ''
    form.code = ''
    // 主进程会随响应同步登录态；确认后才放行进入主界面
    if (!auth.is_login) return flashAuth('登录状态未同步，请重试')
    await window.api.authOpenWeb()
  }
}

async function logout(): Promise<void> {
  await window.api.logout()
  pay.qr = ''
  flashAuth('已退出登录')
}

async function createOrder(): Promise<void> {
  const path = pay.channel === 'pay' ? '/api/user/pay' : '/api/user/alipay'
  const res = await authApi<{ img: string; out_trade_no: string; pay_price: string; pay_name: string }>(path, 'POST', {
    account: auth.account,
    type: pay.type,
    invite_user: ''
  })
  if (res.code === 0) {
    pay.qr = res.data.img || ''
    pay.orderNo = res.data.out_trade_no || ''
    pay.price = res.data.pay_price || ''
    pay.planName = res.data.pay_name || ''
    flashAuth('订单已创建，请扫码支付')
  }
}

async function confirmPay(): Promise<void> {
  if (!pay.orderNo) return flashAuth('请先创建订单')
  const res = await authApi('/api/user/pay/confirm', 'POST', { out_trade_no: pay.orderNo })
  if (res.code === 0) {
    pay.qr = ''
    flashAuth(auth.is_vip ? '支付成功，会员已到账' : '支付成功')
  }
}

async function toggleServer(): Promise<void> {
  await window.api.authServerControl(serverInfo.value?.running ? 'stop' : 'start')
  await refreshMeta()
}

function hide(): void {
  void window.api.windowControl('hide')
}

function close(): void {
  void window.api.windowControl('close')
}

onMounted(async () => {
  tick()
  tickTimer = window.setInterval(tick, 1000)
  await refreshMeta()
})

onUnmounted(() => {
  if (tickTimer !== null) window.clearInterval(tickTimer)
  if (countdownTimer !== null) window.clearInterval(countdownTimer)
})
</script>

<template>
  <div class="panel account-panel">
    <svg class="sprite" aria-hidden="true">
      <symbol id="i-user" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></symbol>
      <symbol id="i-lock" viewBox="0 0 24 24"><rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></symbol>
      <symbol id="i-phone" viewBox="0 0 24 24"><rect x="6" y="2.5" width="12" height="19" rx="3" /><path d="M10 5.5h4M11 18.5h2" /></symbol>
      <symbol id="i-code" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10" /></symbol>
      <symbol id="i-check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7" /></symbol>
    </svg>

    <header v-if="auth.is_login" class="panel-head drag">
      <span class="head-label">我的</span>
      <span class="head-spacer" />
      <button class="icon-btn no-drag" type="button" title="隐藏到托盘" aria-label="隐藏到托盘" @click="hide">−</button>
      <button class="icon-btn close no-drag" type="button" title="退出系统" aria-label="退出系统" @click="close">×</button>
    </header>

    <header v-if="!auth.is_login" class="login-window-bar drag">
      <span class="head-spacer" />
      <button class="icon-btn no-drag" type="button" title="隐藏到托盘" aria-label="隐藏到托盘" @click="hide">−</button>
      <button class="icon-btn close no-drag" type="button" title="退出系统" aria-label="退出系统" @click="close">×</button>
    </header>

    <main v-if="!auth.is_login" class="login-page">
      <div class="mode-tabs no-drag" aria-label="登录或注册">
        <button :class="{ active: mode === 'login' }" type="button" @click="mode = 'login'">登录</button>
        <button :class="{ active: mode === 'register' }" type="button" @click="mode = 'register'">注册</button>
      </div>

      <form class="login-form no-drag" @submit.prevent="submit">
        <div class="field">
          <div class="field-label">账号</div>
          <div class="input-row">
            <input v-model="form.account" type="text" placeholder="请输入账号 / 用户名" autocomplete="username" />
          </div>
        </div>
        <div class="field">
          <div class="field-label">密码</div>
          <div class="input-row">
            <input v-model="form.passwd" type="password" placeholder="至少 6 位" autocomplete="current-password" />
          </div>
        </div>
        <template v-if="mode === 'register'">
          <div class="field">
            <div class="field-label">手机号</div>
            <div class="input-row">
              <span class="prefix">+86</span>
              <input v-model="form.phone" type="tel" inputmode="numeric" maxlength="11" placeholder="请输入手机号" autocomplete="tel" />
            </div>
          </div>
          <div class="field">
            <div class="field-label">验证码</div>
            <div class="input-row">
              <input v-model="form.code" type="text" inputmode="numeric" maxlength="6" placeholder="请输入验证码" autocomplete="one-time-code" />
              <button class="code-btn" type="button" :disabled="countdown > 0 || authStatus.busy" @click="sendCode">
                {{ countdown > 0 ? `${countdown}s` : '获取验证码' }}
              </button>
            </div>
          </div>
        </template>

        <button class="agree" type="button" role="checkbox" :aria-checked="agreed" @click="agreed = !agreed">
          <span class="checkbox" :class="{ on: agreed }"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-check" /></svg></span>
          <span>我已阅读并同意《用户协议》与《隐私政策》</span>
        </button>

        <button class="btn primary block login-submit" type="submit" :disabled="!canSubmit || authStatus.busy">
          {{ mode === 'login' ? '登录' : '注册并领取 1 天体验' }}
        </button>

        <div class="login-foot">
          <div class="login-hint">账号密码登录 · 新用户注册送 1 天会员</div>
        </div>
      </form>

      <div class="server-line">
        <span class="server-dot" :class="{ off: !serverInfo?.running }" />
        <span>本地服务 {{ serverInfo?.running ? '运行中' : '未启动' }} · 端口 {{ serverInfo?.port || '—' }}</span>
        <button class="server-toggle" type="button" @click="toggleServer">{{ serverInfo?.running ? '停止' : '启动' }}</button>
      </div>
    </main>

    <main v-else class="content account-content">
      <section class="me-card">
        <div class="me-top">
          <div class="me-avatar">{{ (auth.nick_name || auth.account || '闲').slice(0, 1).toUpperCase() }}</div>
          <div class="me-meta">
            <div class="me-name">{{ auth.nick_name || auth.account || '闲书用户' }}</div>
            <div class="me-sub">账号 {{ auth.account }}</div>
          </div>
          <span class="me-pill" :class="{ vip: auth.is_vip }">{{ auth.is_permanent ? '永久会员' : auth.is_vip ? '会员' : '普通用户' }}</span>
        </div>
        <div class="me-row">
          <span class="me-label">积分</span>
          <span class="me-chip">{{ auth.points }} 分</span>
        </div>
        <div class="me-row" :class="{ hl: auth.is_vip }">
          <span class="me-label">会员剩余</span>
          <span class="me-remain" :class="{ on: auth.is_vip }">{{ auth.is_vip ? vipRemain : '未开通会员' }}</span>
        </div>
        <div class="me-logout-row">
          <button class="me-logout" type="button" @click="logout">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4h4v16h-4M10 17l5-5-5-5M15 12H3" /></svg>
            退出登录
          </button>
        </div>
      </section>

      <div class="me-section-head">
        <h3>开通会员</h3>
      </div>
      <section class="me-pay-card">
        <button v-for="plan in plans" :key="plan.type" class="me-plan" :class="{ active: pay.type === plan.type }" type="button" @click="pay.type = plan.type; pay.qr = ''">
          <span class="me-plan-dot" />
          <span class="me-plan-name">{{ plan.name }}<i v-if="plan.type === 1" class="me-plan-tag">推荐</i></span>
          <span class="me-plan-price">¥{{ plan.price }}</span>
          <span class="me-plan-days">{{ plan.days ? `${plan.days} 天` : '永久' }}</span>
        </button>
        <div class="me-channel">
          <span class="me-channel-label">支付方式</span>
          <div class="me-channel-seg" aria-label="支付方式">
            <button :class="{ on: pay.channel === 'pay' }" type="button" @click="pay.channel = 'pay'; pay.qr = ''">微信支付</button>
            <button :class="{ on: pay.channel === 'alipay' }" type="button" @click="pay.channel = 'alipay'; pay.qr = ''">支付宝</button>
          </div>
        </div>
        <button class="btn primary block pay-action" type="button" :disabled="authStatus.busy" @click="createOrder">生成支付二维码</button>
        <div v-if="pay.qr" class="qr-box">
          <img :src="`data:image/png;base64,${pay.qr}`" alt="支付二维码" />
          <div class="qr-info">
            <div class="qr-title">{{ pay.planName }} · ¥{{ pay.price }}</div>
            <div class="order-no">订单号 {{ pay.orderNo }}</div>
            <div>扫码后点击下方按钮确认到账</div>
          </div>
        </div>
        <button v-if="pay.qr" class="btn soft block confirm-pay" type="button" :disabled="authStatus.busy" @click="confirmPay">模拟支付完成</button>
      </section>
    </main>

    <div v-if="authStatus.message" class="toast show">{{ authStatus.message }}</div>
    <ResizeEdges />
  </div>
</template>
