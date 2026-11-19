<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { auth, authApi, authStatus, checkIsVip, flashAuth } from '../auth'
import { formatRemain } from '../../../shared/auth'
import type { AuthServerInfo } from '../../../shared/api'
import ResizeEdges from '../components/ResizeEdges.vue'
import appIcon from '../assets/app-icon.png'

type Mode = 'login' | 'register'
const mode = ref<Mode>('login')
const form = reactive({ account: '', passwd: '', phone: '', code: '' })
const countdown = ref(0)
let countdownTimer: number | null = null

const pay = reactive({ type: 1, channel: 'pay' as 'pay' | 'alipay', qr: '', orderNo: '', price: '', planName: '' })
const plans = [
  { type: 1, name: '月卡', price: '9.90', days: 30 },
  { type: 2, name: '季卡', price: '25.00', days: 90 },
  { type: 3, name: '年卡', price: '68.00', days: 365 }
]
const orders = ref<Array<Record<string, unknown>>>([])
const redeemCode = ref('')
const serverInfo = ref<AuthServerInfo | null>(null)
const vipRemain = ref('')

function tick(): void {
  vipRemain.value = auth.is_vip ? formatRemain(auth.vip_end_time) : ''
}
let tickTimer: number | null = null

onMounted(async () => {
  tick()
  tickTimer = window.setInterval(tick, 1000)
  await refreshMeta()
  if (auth.is_login) void refreshOrders()
})
onUnmounted(() => {
  if (tickTimer !== null) window.clearInterval(tickTimer)
  if (countdownTimer !== null) window.clearInterval(countdownTimer)
})

const statusText = computed(() => {
  if (!auth.is_login) return '未登录'
  return auth.is_vip ? `会员 · 剩余 ${vipRemain.value}` : '普通用户'
})

async function refreshMeta(): Promise<void> {
  serverInfo.value = await window.api.authServerStatus()
}

async function refreshOrders(): Promise<void> {
  const res = await authApi<Array<Record<string, unknown>>>('/api/user/pay/list', 'POST', {
    account: auth.account
  })
  if (res.code === 0) orders.value = res.data || []
}

async function sendCode(): Promise<void> {
  if (!/^1\d{10}$/.test(form.phone)) return flashAuth('请输入 11 位手机号')
  const res = await authApi<{ dev_code?: string }>('/api/user/code', 'POST', {
    phone: form.phone,
    type: mode.value === 'register' ? 0 : 1
  })
  if (res.code === 0) {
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
}

async function submit(): Promise<void> {
  if (!form.account || form.passwd.length < 6) return flashAuth('账号不能为空，密码至少 6 位')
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
    // 登录/注册成功后不再停留在账号中心：直接进入网页浏览主页。
    // 账号窗口由主进程收起，后续只从托盘进入。
    await window.api.authOpenWeb()
  }
}

async function logout(): Promise<void> {
  await window.api.logout()
  orders.value = []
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
    await refreshOrders()
  }
}

async function confirmPay(): Promise<void> {
  if (!pay.orderNo) return flashAuth('请先创建订单')
  const res = await authApi('/api/user/pay/confirm', 'POST', { out_trade_no: pay.orderNo })
  if (res.code === 0) {
    pay.qr = ''
    flashAuth(auth.is_vip ? '支付成功，会员已到账' : '支付成功')
    await refreshOrders()
  }
}

async function redeem(): Promise<void> {
  if (!redeemCode.value.trim()) return flashAuth('请输入兑换码')
  const res = await authApi('/api/user/dhm', 'POST', { code: redeemCode.value.trim() })
  if (res.code === 0) {
    redeemCode.value = ''
    flashAuth('兑换成功，会员时长已延长')
  }
}

async function tryVipFeature(): Promise<void> {
  const allowed = await checkIsVip()
  if (allowed) flashAuth('会员校验通过，可以使用付费功能')
}

async function sign(): Promise<void> {
  const res = await authApi('/api/user/qd', 'POST', {})
  if (res.code === 0) flashAuth('签到成功 +1 积分')
}

async function toggleServer(): Promise<void> {
  await window.api.authServerControl(serverInfo.value?.running ? 'stop' : 'start')
  await refreshMeta()
}

function close(): void {
  window.api.windowControl('close')
}
</script>

<template>
  <div class="panel account-panel">
    <div class="panel-head drag">
      <img class="logo" :src="appIcon" alt="账号中心" />
      <span class="title">{{ auth.is_login ? '账号中心' : '登录 / 注册' }}</span>
      <span v-if="auth.is_login" class="vip-pill" :class="{ vip: auth.is_vip }">{{ statusText }}</span>
      <span style="flex: 1" />
      <button class="icon-btn close" title="关闭" @click="close">×</button>
    </div>

    <div class="panel-body">
      <div class="hint-bar" :class="{ off: !serverInfo?.running }">
        <span class="dot" />
        <span>本地用户服务 {{ serverInfo?.running ? '运行中' : '未启动' }} · 端口 {{ serverInfo?.port || '—' }}</span>
        <button class="link" @click="toggleServer">{{ serverInfo?.running ? '停止' : '启动' }}</button>
      </div>

      <!-- 未登录：登录 / 注册 -->
      <template v-if="!auth.is_login">
        <div class="content account-content">
          <div class="brand-block">
            <div class="brand-logo">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 6.5C10.5 5 8.5 4.5 5 4.5v13c3.5 0 5.5.5 7 2 1.5-1.5 3.5-2 7-2v-13c-3.5 0-5.5.5-7 2Z" />
                <path d="M12 6.5v13" />
              </svg>
            </div>
            <h2>最适配微信读书的<br /><b>摸鱼软件</b></h2>
            <div class="brand-tag">新用户注册即送 1 天会员</div>
            <p>登录后解锁完整功能 · 到期后可续费开通</p>
          </div>

          <div class="card login-card">
            <div class="mode-tabs">
              <button :class="{ active: mode === 'login' }" @click="mode = 'login'">登录</button>
              <button :class="{ active: mode === 'register' }" @click="mode = 'register'">注册</button>
            </div>
            <div class="field-row">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                <circle cx="12" cy="8" r="3.5" /><path d="M5 20c0-3.6 3-6 7-6s7 2.4 7 6" />
              </svg>
              <input v-model="form.account" type="text" placeholder="账号 / 用户名" autocomplete="username" />
            </div>
            <div class="field-row">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" />
              </svg>
              <input v-model="form.passwd" type="password" placeholder="密码（至少 6 位）" autocomplete="current-password"
                     @keyup.enter="submit" />
            </div>
            <template v-if="mode === 'register'">
              <div class="field-row">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <rect x="3" y="5" width="18" height="14" rx="3" /><path d="M7 15h3" />
                </svg>
                <input v-model="form.phone" type="text" placeholder="11 位手机号" maxlength="11" />
                <button class="btn small code-btn" :disabled="countdown > 0 || authStatus.busy" @click="sendCode">
                  {{ countdown > 0 ? `${countdown}s` : '验证码' }}
                </button>
              </div>
              <div class="field-row">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <path d="M4 7h16M4 12h16M4 17h10" />
                </svg>
                <input v-model="form.code" type="text" placeholder="6 位验证码" maxlength="6" />
              </div>
            </template>
            <button class="btn primary block" :disabled="authStatus.busy" @click="submit">
              {{ mode === 'login' ? '登 录' : '注册并领取 1 天体验' }}
            </button>
            <p class="foot-note">本地演示服务：无短信通道，验证码会直接填入输入框。</p>
          </div>

          <div class="login-svc"><span class="d" />本地服务 {{ serverInfo?.running ? '运行中' : '未启动' }} · 端口 {{ serverInfo?.port || '—' }}</div>
        </div>
      </template>

      <!-- 已登录 -->
      <template v-else>
        <div class="content account-content">
          <div class="vip-card">
            <div class="vip-top">
              <div class="vip-avatar">{{ (auth.nick_name || auth.account).slice(0, 1).toUpperCase() }}</div>
              <div class="vip-meta">
                <div class="vip-name">{{ auth.nick_name || auth.account }}</div>
                <div class="vip-sub">{{ auth.account }} · 积分 {{ auth.points }}</div>
              </div>
              <button class="vip-out" @click="logout">退出</button>
            </div>
            <div class="vip-mid">
              <span class="vip-lab">{{ auth.is_vip ? '会员剩余' : '当前状态' }}</span>
              <span class="vip-time">{{ auth.is_vip ? vipRemain : '非会员' }}</span>
            </div>
            <div class="vip-bar"><i :style="{ width: auth.is_vip ? '78%' : '0%' }" /></div>
          </div>

          <div class="panel-title">开通会员<span class="panel-title-extra">到期时间由服务端判定</span></div>
          <div class="card">
            <div class="plan-row">
              <button v-for="p in plans" :key="p.type" class="plan" :class="{ active: pay.type === p.type }"
                      @click="pay.type = p.type; pay.qr = ''">
                <span v-if="p.type === 1" class="plan-tag">推荐</span>
                <span class="plan-name">{{ p.name }}</span>
                <span class="plan-price">¥{{ p.price }}</span>
                <span class="plan-days">{{ p.days }} 天</span>
              </button>
            </div>
            <div class="channel-row">
              <button :class="{ active: pay.channel === 'pay' }" @click="pay.channel = 'pay'; pay.qr = ''">微信支付</button>
              <button :class="{ active: pay.channel === 'alipay' }" @click="pay.channel = 'alipay'; pay.qr = ''">支付宝</button>
            </div>
            <div class="pay-actions">
              <button class="btn primary block" :disabled="authStatus.busy" @click="createOrder">生成支付二维码</button>
            </div>
            <div v-if="pay.qr" class="qr-box">
              <img :src="`data:image/png;base64,${pay.qr}`" alt="支付二维码" />
              <div class="qr-info">
                <div class="qr-title">{{ pay.planName }} · ¥{{ pay.price }}</div>
                <div class="order-no">订单号 {{ pay.orderNo }}</div>
                <div class="qr-tip">扫码后点下方按钮确认到账</div>
              </div>
            </div>
            <button v-if="pay.qr" class="btn confirm-pay" :disabled="authStatus.busy" @click="confirmPay">模拟支付完成</button>
          </div>

          <div class="panel-title">更多功能</div>
          <div class="tool-grid">
            <div class="tool-card">
              <div class="tool-head">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M4 12h16M4 17h10" /></svg>
                <span>兑换码</span>
              </div>
              <div class="tool-body">
                <input v-model="redeemCode" type="text" placeholder="输入兑换码" />
                <button class="btn small" :disabled="authStatus.busy" @click="redeem">兑换</button>
              </div>
            </div>
            <div class="tool-card">
              <div class="tool-head">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3v18M5 8l7-5 7 5" /></svg>
                <span>每日签到</span>
              </div>
              <div class="tool-body">
                <span class="tool-hint">每日 +1 积分</span>
                <button class="btn small" :disabled="authStatus.busy" @click="sign">签到</button>
              </div>
            </div>
            <div class="tool-card">
              <div class="tool-head">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 8h6M9 12h6M9 16h4" /></svg>
                <span>订单记录</span>
              </div>
              <div class="tool-body">
                <span class="tool-hint">{{ orders.length }} 条 · 已支付 {{ orders.filter((o) => o.status === 1).length }}</span>
              </div>
            </div>
            <div class="tool-card">
              <div class="tool-head">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3l2.5 6.5H21l-5.5 4 2 6.5L12 16l-5.5 4 2-6.5L3 9.5h6.5z" /></svg>
                <span>会员校验</span>
              </div>
              <div class="tool-body">
                <span class="tool-hint">测试付费门禁</span>
                <button class="btn small" :disabled="authStatus.busy" @click="tryVipFeature">测试</button>
              </div>
            </div>
          </div>

          <div class="card order-card">
            <p class="section-title">订单明细</p>
            <div v-if="!orders.length" class="empty">暂无订单</div>
            <div v-for="o in orders" :key="String(o.out_trade_no)" class="order-row">
              <div>
                <div class="order-name">{{ o.pay_name }} · ¥{{ o.pay_price }}</div>
                <div class="order-no">{{ o.out_trade_no }}</div>
              </div>
              <span class="order-status" :class="{ paid: o.status === 1 }">
                {{ o.status === 1 ? '已支付' : '未支付' }}
              </span>
            </div>
          </div>
        </div>
      </template>
    </div>

    <div v-if="authStatus.message" class="toast">{{ authStatus.message }}</div>
    <div class="account-footnote">会员到期由服务端统一判定 · 客户端仅同步状态</div>
    <ResizeEdges />
  </div>
</template>

<style scoped>
.account-panel { position: relative; }
.vip-pill {
  font-size: 11px; font-weight: 600; padding: 3px 11px; border-radius: 999px;
  background: var(--navy-soft); color: var(--navy-deep);
}
.vip-pill.vip { background: var(--navy-soft); color: var(--navy-deep); border: 1px solid var(--navy); }
.hint-bar {
  flex: 0 0 auto; display: flex; align-items: center; gap: 6px;
  padding: 7px 12px; font-size: 11px; color: var(--muted); background: var(--surface-2);
  border-bottom: 1px solid var(--line);
}
.hint-bar .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--navy); }
.hint-bar.off .dot { background: #d99a3a; }
.hint-bar .link {
  margin-left: auto; border: none; background: none; color: var(--navy-deep);
  font-size: 11px; font-weight: 600; cursor: pointer;
}
.account-content { padding: 18px 16px 34px; }

/* 登录页：品牌区 */
.brand-block { text-align: center; margin-bottom: 20px; }
.brand-logo {
  width: 58px; height: 58px; margin: 0 auto 14px; border-radius: 16px;
  background: linear-gradient(145deg, rgba(160, 205, 238, 0.92), rgba(74, 134, 200, 0.94));
  display: flex; align-items: center; justify-content: center; color: #fff;
  box-shadow: 0 14px 28px rgba(90, 140, 190, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.28);
}
.brand-logo svg { width: 29px; height: 29px; }
.brand-block h2 { font-size: 20px; line-height: 1.4; margin: 0; color: var(--text); }
.brand-block h2 b { color: var(--navy-deep); }
.brand-tag {
  display: inline-block; margin-top: 11px; font-size: 10px; color: var(--navy-deep);
  background: var(--navy-soft); border: 1px solid var(--navy); border-radius: 999px; padding: 4px 12px;
}
.brand-block p { font-size: 11px; line-height: 1.8; color: var(--muted); margin: 11px 0 0; }

/* 登录表单 */
.login-card { padding: 15px 16px 14px; box-shadow: 0 14px 34px rgba(90, 140, 190, 0.07); }
.mode-tabs {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px; margin-bottom: 15px; padding: 3px;
  border: 1px solid var(--line); border-radius: 9px; background: var(--surface-2);
}
.mode-tabs button {
  height: 30px; border: 1px solid transparent; border-radius: 7px;
  background: transparent; color: var(--muted); font-size: 13px; font-weight: 600; cursor: pointer;
}
.mode-tabs button.active {
  background: #fff; color: var(--navy-deep); border-color: var(--navy);
  font-weight: 700; box-shadow: 0 2px 8px rgba(90, 140, 190, 0.07);
}
.field-row {
  display: flex; align-items: center; gap: 10px;
  height: 42px; border: 1px solid var(--line); border-radius: 9px;
  background: var(--surface-2); padding: 0 12px; margin-bottom: 10px;
}
.field-row:focus-within { border-color: var(--navy); background: #fff; box-shadow: 0 0 0 3px rgba(124, 180, 228, 0.12); }
.field-row svg { width: 16px; height: 16px; color: var(--muted); flex: 0 0 16px; }
.field-row input {
  flex: 1; min-width: 0; height: 100%; border: none; background: transparent;
  outline: none; font-size: 13px; color: var(--text); padding: 0;
}
.field-row input::placeholder { color: #b0b0b8; }
.code-btn { flex: 0 0 auto; }
.btn.block { width: 100%; height: 40px; margin-top: 13px; font-size: 13px; }
.foot-note { font-size: 10px; color: var(--muted); margin: 12px 0 0; line-height: 16px; text-align: center; }
.login-svc {
  display: flex; align-items: center; justify-content: center; gap: 7px;
  font-size: 10px; color: var(--muted); margin-top: 16px;
}
.login-svc .d { width: 6px; height: 6px; border-radius: 50%; background: var(--navy); }

/* 账号中心：会员卡 */
.vip-card {
  border-radius: 13px; padding: 16px 17px; position: relative; overflow: hidden; color: #fff;
  background: linear-gradient(135deg, rgba(124, 180, 228, 0.88), rgba(74, 134, 200, 0.9) 55%, rgba(58, 112, 168, 0.92));
  box-shadow: 0 14px 28px rgba(90, 140, 190, 0.16);
  margin-bottom: 6px;
}
.vip-card::before {
  content: ''; position: absolute; right: -40px; top: -60px; width: 210px; height: 210px;
  background: radial-gradient(circle, rgba(255, 255, 255, 0.15), transparent 66%);
}
.vip-top { display: flex; align-items: center; gap: 11px; position: relative; }
.vip-avatar {
  width: 40px; height: 40px; flex: 0 0 40px; border-radius: 11px;
  background: rgba(255, 255, 255, 0.16); border: 1px solid rgba(255, 255, 255, 0.22);
  display: flex; align-items: center; justify-content: center; font-size: 17px; font-weight: 700;
}
.vip-meta { flex: 1; min-width: 0; }
.vip-name { font-size: 14px; font-weight: 700; }
.vip-sub { font-size: 10px; color: rgba(255, 255, 255, 0.68); margin-top: 3px; }
.vip-out {
  align-self: flex-start; font-size: 10px; padding: 5px 10px; border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.3); background: rgba(255, 255, 255, 0.1);
  color: #fff; cursor: pointer;
}
.vip-mid { margin-top: 15px; position: relative; display: flex; align-items: flex-end; gap: 8px; }
.vip-lab { font-size: 10px; color: rgba(255, 255, 255, 0.72); margin-bottom: 3px; }
.vip-time { font-size: 20px; font-weight: 700; letter-spacing: 0.5px; line-height: 1; color: #eaf5ff; }
.vip-bar { height: 4px; border-radius: 99px; background: rgba(255, 255, 255, 0.2); margin-top: 11px; overflow: hidden; position: relative; }
.vip-bar i { display: block; height: 100%; border-radius: 99px; background: linear-gradient(90deg, #a8cdf0, #eaf5ff); }

.panel-title {
  font-size: 12px; font-weight: 700; color: var(--text);
  margin: 17px 0 10px; display: flex; align-items: center; justify-content: space-between;
}
.panel-title::before { content: ''; width: 3px; height: 13px; border-radius: 99px; background: var(--navy-deep); margin-right: 7px; }
.panel-title-extra { margin-left: auto; font-size: 10px; font-weight: 400; color: var(--muted); }
.plan-row { display: flex; gap: 8px; }
.plan {
  flex: 1; display: flex; flex-direction: column; align-items: center; gap: 3px;
  padding: 11px 0 10px; border: 1px solid var(--line); border-radius: 10px;
  background: #fff; cursor: pointer; transition: 0.16s; position: relative;
}
.plan:hover { border-color: var(--navy); }
.plan.active { border: 1.5px solid var(--navy); background: var(--navy-soft); box-shadow: 0 6px 14px rgba(90, 140, 190, 0.08); }
.plan-tag {
  position: absolute; top: -8px; left: 50%; transform: translateX(-50%);
  font-size: 8px; color: #fff; background: var(--navy-deep);
  padding: 2px 7px; border-radius: 99px; white-space: nowrap;
}
.plan-name { font-size: 12px; font-weight: 700; color: var(--text); }
.plan-price { font-size: 16px; color: var(--price); font-weight: 800; margin-top: 3px; }
.plan.active .plan-price { color: var(--navy-deep); }
.plan-days { font-size: 10px; color: var(--muted); }
.channel-row { display: flex; gap: 8px; margin: 11px 0 0; }
.channel-row button {
  flex: 1; height: 32px; border: 1px solid var(--line); border-radius: 8px;
  background: #fff; font-size: 12px; font-weight: 600; color: var(--muted); cursor: pointer;
}
.channel-row button.active { border-color: var(--navy); color: var(--navy-deep); background: var(--navy-soft); }
.pay-actions { margin-top: 9px; }
.qr-box { display: flex; gap: 12px; align-items: center; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--soft-line); }
.qr-box img { width: 112px; height: 112px; image-rendering: pixelated; border: 1px solid var(--line); border-radius: 8px; background: #fff; }
.qr-info { font-size: 11px; line-height: 1.7; min-width: 0; color: var(--muted); }
.qr-title { font-size: 12px; font-weight: 700; color: var(--text); }
.order-no { font-size: 10px; color: var(--muted); word-break: break-all; }
.qr-tip { font-size: 10px; color: var(--muted); margin-top: 5px; }
.confirm-pay { width: 100%; height: 30px; margin-top: 9px; font-size: 11px; }

/* 功能宫格 */
.tool-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.tool-card {
  background: #fff; border: 1px solid var(--line); border-radius: 10px;
  padding: 11px 12px; min-width: 0;
}
.tool-head { display: flex; align-items: center; gap: 8px; font-size: 11.5px; font-weight: 700; color: var(--text); }
.tool-head svg { width: 15px; height: 15px; color: var(--navy-deep); flex: 0 0 15px; }
.tool-body { display: flex; align-items: center; gap: 6px; margin-top: 10px; }
.tool-body input {
  flex: 1; min-width: 0; height: 28px; padding: 0 8px; font-size: 11px;
  border: 1px solid var(--line); border-radius: 7px; background: var(--surface-2);
  outline: none; color: var(--text);
}
.tool-body input:focus { border-color: var(--navy); background: #fff; }
.tool-hint { flex: 1; min-width: 0; font-size: 10px; color: var(--muted); }
.tool-body .btn.small { height: 27px; padding: 0 9px; font-size: 10px; }

/* 订单 */
.order-card { margin-top: 9px; }
.empty { font-size: 11px; color: var(--muted); padding: 6px 0; }
.order-row { display: flex; align-items: center; justify-content: space-between; padding: 7px 0; border-bottom: 1px solid var(--soft-line); }
.order-row:last-child { border-bottom: none; }
.order-name { font-size: 12px; color: var(--text); }
.order-status { font-size: 11px; font-weight: 600; color: var(--muted); }
.order-status.paid { color: var(--navy-deep); }
.account-footnote {
  position: absolute; right: 12px; bottom: 6px; font-size: 10px; color: #a9adb6;
  pointer-events: none;
}
</style>
