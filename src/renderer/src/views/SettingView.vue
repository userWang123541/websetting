<script setup lang="ts">
import { onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { flash, settings, status, updateSettings } from '../store'
import { DEFAULT_SETTINGS, OPACITY_MAX, OPACITY_MIN } from '../shared'
import type { AppSettings } from '../shared'
import ResizeEdges from '../components/ResizeEdges.vue'
import appIcon from '../assets/app-icon.png'

import { auth } from '../auth'

type Tab = 'shortcut' | 'web' | 'window' | 'account'

const tabs: { key: Tab; label: string }[] = [
  { key: 'shortcut', label: '快捷键' },
  { key: 'web', label: '网页设置' },
  { key: 'window', label: '窗口控制' },
  { key: 'account', label: '账号' }
]

const tab = ref<Tab>('shortcut')

function set(key: keyof AppSettings, value: unknown): void {
  const patch: Partial<AppSettings> = {}
  ;(patch as Record<string, unknown>)[key] = value
  updateSettings(patch)
}

function onStr(key: keyof AppSettings, event: Event): void {
  set(key, (event.target as HTMLInputElement).value)
}

function onNum(key: keyof AppSettings, event: Event, min: number, max: number): void {
  const raw = Number((event.target as HTMLInputElement).value)
  set(key, Math.min(max, Math.max(min, Number.isFinite(raw) ? raw : min)))
}

function toggle(key: keyof AppSettings): void {
  set(key, !(settings[key] as unknown as boolean))
}

const shortcutFields: { key: keyof AppSettings; label: string; hint: string }[] = [
  { key: 'bossKey', label: '隐藏窗口键', hint: '隐藏 / 显示网页设置窗口' },
  { key: 'focusKey', label: '鼠标焦点回到窗口', hint: '鼠标焦点回到网页，可用上下键控制网页' },
  { key: 'settingKey', label: '打开网页设置', hint: '按下后显示或隐藏网页设置窗口' },
  { key: 'toolbarKey', label: '切换工具条', hint: '显示 / 收起网页工具条' }
]

const recording = ref<keyof AppSettings | null>(null)

function toAccelerator(event: KeyboardEvent): string | null {
  const parts: string[] = []
  if (event.ctrlKey) parts.push('Ctrl')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  if (event.metaKey) parts.push('Meta')
  const key = event.key
  if (['Control', 'Alt', 'Shift', 'Meta', 'Unidentified'].includes(key)) return null
  const special: Record<string, string> = {
    ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
    ' ': 'Space', Enter: 'Enter', Escape: 'Escape', Backspace: 'Backspace',
    Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown'
  }
  let main = special[key] ?? ''
  if (!main) {
    if (/^[a-zA-Z]$/.test(key)) main = key.toUpperCase()
    else if (/^[0-9]$/.test(key)) main = key
    else if (/^F\d{1,2}$/.test(key)) main = key
    else if (key.length === 1 && ".,/;'[]\\-=".includes(key)) main = key
    else return null
  }
  // 全局快捷键至少要带 Ctrl/Alt/Meta（或 F1-F24）：注册单个字母/方向键会
  // 在整个系统范围内吞掉该按键，导致其它程序里无法输入。
  if (!event.ctrlKey && !event.altKey && !event.metaKey) {
    if (!/^F([1-9]|1[0-9]|2[0-4])$/.test(main)) {
      flash('快捷键需要包含 Ctrl 或 Alt')
      return null
    }
  }
  parts.push(main)
  return parts.join('+')
}

function onKeydown(event: KeyboardEvent): void {
  if (!recording.value) return
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'Backspace' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    recording.value = null
    flash('已取消录入')
    return
  }
  const accelerator = toAccelerator(event)
  if (!accelerator) return
  const key = recording.value
  recording.value = null
  set(key, accelerator)
  flash(`快捷键已更新：${accelerator}`)
}

const winSize = reactive({ width: 1000, height: 700 })

function applyWindowSize(): void {
  const width = Math.max(1, Math.round(Number(winSize.width) || 1))
  const height = Math.max(1, Math.round(Number(winSize.height) || 1))
  window.api.resizeWindow(width, height)
  flash(`窗口已设为 ${width} × ${height}`)
}

function syncWinSize(): void {
  const saved = settings.bounds?.web
  if (!saved) return
  winSize.width = saved.width
  winSize.height = saved.height
}

// 网页窗口可能已被拖拽缩放；每次切到窗口页都重新读取，避免「应用」把窗口改回旧尺寸
watch(tab, (value) => {
  if (value === 'window') syncWinSize()
})

onMounted(() => {
  window.addEventListener('keydown', onKeydown, true)
  syncWinSize()
})
onUnmounted(() => window.removeEventListener('keydown', onKeydown, true))

function close(): void {
  window.api.windowControl('close')
}

function reset(): void {
  updateSettings({ ...DEFAULT_SETTINGS })
  flash('已恢复默认设置')
}
</script>

<template>
  <div class="panel">
    <div class="panel-head drag">
      <img class="logo" :src="appIcon" alt="网页设置" />
      <span class="title">网页设置</span>
      <span style="flex: 1" />
      <div class="no-drag" style="display: flex; gap: 4px">
        <button class="icon-btn close" title="关闭窗口" @click="close">×</button>
      </div>
    </div>

    <div class="panel-body">
      <nav class="nav">
        <button
          v-for="item in tabs"
          :key="item.key"
          :class="{ active: tab === item.key }"
          @click="tab = item.key"
        >
          {{ item.label }}
        </button>
        <span class="spacer" />
        <span class="ver">网页设置 · 精简版</span>
      </nav>

      <div class="content" :class="{ 'window-settings': tab === 'window' }">
        <!-- 快捷键 -->
        <template v-if="tab === 'shortcut'">
          <div class="card">
            <p class="section-title">全局快捷键</p>
            <div v-for="item in shortcutFields" :key="item.key" class="row">
              <span class="label">{{ item.label }}</span>
              <div class="control">
                <span class="badge" style="min-width: 130px; text-align: center">{{ settings[item.key] }}</span>
                <button
                  class="btn small"
                  :class="{ recording: recording === item.key }"
                  @click="recording = recording === item.key ? null : item.key"
                >
                  {{ recording === item.key ? '按下按键…' : '录入' }}
                </button>
                <span class="hint">{{ item.hint }}</span>
              </div>
            </div>
          </div>
          <div class="card">
            <p class="section-title">通 用</p>
            <div class="row">
              <span class="label">开机启动</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.autoLaunch }" @click="toggle('autoLaunch')" />
                <span class="hint">开机自动启动，窗口由托盘唤起</span>
              </div>
            </div>
          </div>
        </template>

        <!-- 网页 -->
        <template v-else-if="tab === 'web'">
          <div class="card">
            <p class="section-title">地址与外观</p>
            <div class="row">
              <span class="label">默认打开地址</span>
              <div class="control address-control">
                <input type="text" :value="settings.webUrl" placeholder="https://…" @change="onStr('webUrl', $event)" />
                <button class="btn small" @click="window.api.openWindow('web')">打开窗口</button>
              </div>
            </div>
            <div class="row">
              <span class="label">页面缩放</span>
              <div class="control">
                <input type="range" min="0.1" max="5" step="0.05" :value="settings.webZoom" @input="onNum('webZoom', $event, 0.1, 5)" />
                <span class="value">{{ Math.round(settings.webZoom * 100) }}%</span>
                <span class="hint">调节网页内容大小</span>
              </div>
            </div>
            <div class="row">
              <span class="label">用户代理</span>
              <div class="control">
                <select class="compact-select ua-select" :value="settings.userAgent" @change="onStr('userAgent', $event)">
                  <option value="desktop">桌面版（默认）</option>
                  <option value="mobile">移动版（iPhone）</option>
                </select>
                <span class="hint">切换后网页会重新加载；小窗口下移动版排版通常更合适</span>
              </div>
            </div>
            <div class="row">
              <span class="label">整行显示</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.lineSnap }" @click="toggle('lineSnap')" />
                <span class="hint">小条模式下自动对齐整行：滚动停止后把当前文字行的顶边贴到窗口最上面，不改窗口大小和位置</span>
              </div>
            </div>
            <div class="row">
              <span class="label">自动播放</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.autoScroll }" @click="toggle('autoScroll')" />
                <span class="hint">自动滚动网页；到页面底部自动停止，适配微信读书</span>
              </div>
            </div>
            <div class="row">
              <span class="label">播放速度</span>
              <div class="control">
                <input type="range" min="0.2" max="5" step="0.1" :value="settings.autoScrollSpeed" @input="onNum('autoScrollSpeed', $event, 0.2, 5)" />
                <span class="value">{{ Number(settings.autoScrollSpeed).toFixed(1) }} 行/秒</span>
              </div>
            </div>
          </div>

          <div class="card">
            <p class="section-title">纯文字模式</p>
            <div class="row">
              <span class="label">启用</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.textOnly }" @click="toggle('textOnly')" />
                <span class="hint">开启后按下面设置处理网页</span>
              </div>
            </div>
            <div class="row">
              <span class="label">处理模式</span>
              <div class="control">
                <select class="compact-select" :value="settings.textOnlyMode" @change="onStr('textOnlyMode', $event)">
                  <option value="removeBg">去背景</option>
                  <option value="textOnly">只留文字</option>
                </select>
                <span class="hint">去背景：保留排版只去掉底色；只留文字：隐藏图片视频只显示文字（普通网页有效）</span>
              </div>
            </div>
            <div class="row">
              <span class="label">文字颜色</span>
              <div class="control">
                <input type="color" :value="settings.textOnlyColor" style="width: 44px; height: 26px; padding: 0; border: 1px solid var(--line); border-radius: 8px; background: #fff; cursor: pointer" @input="onStr('textOnlyColor', $event)" />
                <span class="hint">点色块选择颜色</span>
              </div>
            </div>
            <div class="row">
              <span class="label">文字透明度</span>
              <div class="control">
                <input class="text-opacity-range" type="range" min="0" max="100" step="1" :value="settings.textOnlyOpacity" @input="onNum('textOnlyOpacity', $event, 0, 100)" />
                <span class="value">{{ settings.textOnlyOpacity }}%</span>
                <span class="hint">0 完全透明，100 不透明</span>
              </div>
            </div>
          </div>

        </template>

        <!-- 窗口 -->
        <template v-else-if="tab === 'window'">
          <div class="card">
            <p class="section-title">窗口外观</p>
            <div class="row">
              <span class="label">窗口透明度</span>
              <div class="control">
                <input type="range" :min="OPACITY_MIN" :max="OPACITY_MAX" step="0.01" :value="settings.opacity" @input="onNum('opacity', $event, OPACITY_MIN, OPACITY_MAX)" />
                <span class="value">{{ Math.round(settings.opacity * 100) }}%</span>
                <span class="hint">整个网页（含文字）一起变淡</span>
              </div>
            </div>
            <div class="row">
              <span class="label">置顶窗口</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.alwaysOnTop }" @click="toggle('alwaysOnTop')" />
                <span class="hint">网页设置窗口保持在最前；显示 / 拉回前台时会重新压住 z-order</span>
              </div>
            </div>
            <div class="row">
              <span class="label">点击窗口外自动隐藏</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.hideOnBlur }" @click="toggle('hideOnBlur')" />
                <span class="hint">鼠标点到别的程序或桌面即隐藏；切到本应用的设置窗口不会隐藏</span>
              </div>
            </div>
            <div class="row">
              <span class="label">窗口尺寸 / 裁剪</span>
              <div class="control">
                <input v-model.number="winSize.width" type="number" min="1" style="width: 84px; flex: 0 0 84px" title="宽" />
                <span>×</span>
                <input v-model.number="winSize.height" type="number" min="1" style="width: 84px; flex: 0 0 84px" title="高" />
                <button class="btn small" @click="applyWindowSize">应用</button>
                <span class="hint">也可直接拖窗口边缘，已移除最小尺寸限制</span>
              </div>
            </div>
          </div>
          <div class="card">
            <p class="section-title">恢复默认</p>
            <div class="row">
              <span class="label">设置</span>
              <div class="control">
                <button class="btn small" @click="reset">恢复全部默认设置</button>
              </div>
            </div>
          </div>
        </template>

        <!-- 账号 -->
        <template v-else>
          <div class="card">
            <p class="section-title">账号与会员</p>
            <div class="row">
              <span class="label">登录状态</span>
              <div class="control">
                <span class="badge">{{ auth.is_login ? (auth.is_vip ? '会员' : '已登录') : '未登录' }}</span>
                <span class="hint">{{ auth.is_login ? auth.account : '登录后可同步会员状态' }}</span>
              </div>
            </div>
            <div class="row">
              <span class="label">本地服务端口</span>
              <div class="control">
                <input type="number" min="1024" max="65535" :value="settings.authPort" style="width: 100px; flex: 0 0 100px" @change="onNum('authPort', $event, 1024, 65535)" />
                <button class="btn small" @click="window.api.openAccount()">打开账号中心</button>
              </div>
            </div>
            <div class="row">
              <span class="label">自动启动服务</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.authAutoStart }" @click="toggle('authAutoStart')" />
                <span class="hint">应用启动时自动拉起本地用户服务</span>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <div v-if="status.message" class="toast">{{ status.message }}</div>

    <!-- 自定义边缘缩放热区（透明窗口不支持系统级边缘缩放，与网页设置窗口一致） -->
    <ResizeEdges />
  </div>
</template>
