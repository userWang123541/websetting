<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { flash, settings, status, updateSettings } from '../store'
import { DEFAULT_SETTINGS, OPACITY_MAX, OPACITY_MIN } from '../shared'
import type { AppSettings } from '../shared'
import ResizeEdges from '../components/ResizeEdges.vue'

function set(key: keyof AppSettings, value: unknown): void {
  const patch: Partial<AppSettings> = {}
  ;(patch as Record<string, unknown>)[key] = value
  void updateSettings(patch)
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

// ---------- 分类入口（仿墨鱼阅读：列表卡片，点击进入详情页） ----------
type SectionKey = 'shortcut' | 'reading' | 'window' | 'size' | 'background' | 'general'

const sections: Array<{ key: SectionKey; icon: string; title: string; desc: string }> = [
  { key: 'shortcut', icon: 'keyboard', title: '快捷键', desc: '老板键、设置与工具条等全局快捷键' },
  { key: 'reading', icon: 'sliders', title: '阅读设置', desc: '自动播放、纯文字模式与网页缩放' },
  { key: 'window', icon: 'window', title: '网页窗口', desc: '透明度、置顶与点击外隐藏' },
  { key: 'size', icon: 'size', title: '默认窗口尺寸', desc: '软件窗口与网页窗口的默认大小' },
  { key: 'background', icon: 'palette', title: '背景色', desc: '软件界面与工具栏的主题配色' },
  { key: 'general', icon: 'set', title: '通用', desc: '开机启动、历史记录与关闭按钮行为' }
]

const active = ref<SectionKey | null>(null)
const activeTitle = computed(() => sections.find((s) => s.key === active.value)?.title ?? '设置')

// ---------- 快捷键 ----------
const shortcutFields: Array<{
  key: keyof AppSettings
  label: string
  hint: string
  icon: string
}> = [
  { key: 'bossKey', label: '隐藏窗口', hint: '一键隐藏或显示窗口', icon: 'eye' },
  { key: 'focusKey', label: '焦点回到网页', hint: '用方向键继续翻页', icon: 'book' },
  { key: 'settingKey', label: '打开设置', hint: '显示或收起设置窗口', icon: 'set' },
  { key: 'toolbarKey', label: '切换工具条', hint: '显示或收起网页工具条', icon: 'list' }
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
  if (!event.ctrlKey && !event.altKey && !event.metaKey && !/^F([1-9]|1[0-9]|2[0-4])$/.test(main)) {
    flash('快捷键需要包含 Ctrl 或 Alt')
    return null
  }
  parts.push(main)
  return parts.join('+')
}

function onKeydown(event: KeyboardEvent): void {
  if (!recording.value) return
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'Escape') {
    recording.value = null
    flash('已取消录入')
    return
  }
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

// ---------- 默认窗口尺寸：网页窗口 ----------
const webSize = reactive({ width: 1000, height: 700 })

function syncWebSize(): void {
  const saved = settings.bounds?.web
  if (!saved) return
  webSize.width = saved.width
  webSize.height = saved.height
}

watch(() => settings.bounds?.web, syncWebSize, { deep: true })

function applyWebSize(): void {
  const width = Math.max(1, Math.round(Number(webSize.width) || 1))
  const height = Math.max(1, Math.round(Number(webSize.height) || 1))
  void window.api.resizeWindow(width, height, 'web')
  flash(`网页窗口已设为 ${width} × ${height}`)
}

// ---------- 默认窗口尺寸：软件（面板）窗口 ----------
const panelSize = reactive({ width: 500, height: 700 })

function syncPanelSize(): void {
  panelSize.width = Math.round(window.innerWidth)
  panelSize.height = Math.round(window.innerHeight)
}

function applyPanelSize(): void {
  // 面板窗口太窄会被压缩得没法用，防御一个下限
  const width = Math.max(320, Math.round(Number(panelSize.width) || 320))
  const height = Math.max(240, Math.round(Number(panelSize.height) || 240))
  void window.api.resizeWindow(width, height, 'panel')
  flash(`软件窗口已设为 ${width} × ${height}`)
}

// ---------- 背景色 ----------
const BG_PRESETS = [
  { name: '薰衣草', from: '#d9d4f1', to: '#f3e2ee' },
  { name: '薄荷', from: '#d7f0e4', to: '#eafaf0' },
  { name: '蜜桃', from: '#fbe3d7', to: '#fdeee2' },
  { name: '天空', from: '#d7e8f7', to: '#e8f4fc' },
  { name: '奶油', from: '#f7ecd9', to: '#fdf6e8' }
]

const activePreset = computed(
  () => BG_PRESETS.find((p) => p.from === settings.bgFrom && p.to === settings.bgTo)?.name ?? '自定义'
)

function applyPreset(preset: (typeof BG_PRESETS)[number]): void {
  void updateSettings({ bgEnabled: true, bgFrom: preset.from, bgTo: preset.to })
  flash(`已应用${preset.name}背景`)
}

// ---------- 通用 ----------
function reset(): void {
  void updateSettings({ ...DEFAULT_SETTINGS })
  flash('已恢复默认设置')
}

function close(): void {
  void window.api.windowControl('close')
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('resize', onPanelResize)
  syncWebSize()
  syncPanelSize()
})

function onPanelResize(): void {
  syncPanelSize()
}

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('resize', onPanelResize)
})
</script>

<template>
  <div class="panel">
    <svg class="sprite" aria-hidden="true">
      <symbol id="i-eye" viewBox="0 0 24 24"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" /><circle cx="12" cy="12" r="2.5" /></symbol>
      <symbol id="i-book" viewBox="0 0 24 24"><path d="M12 6.5C10.5 5 8.5 4.5 5 4.5v13c3.5 0 5.5.5 7 2 1.5-1.5 3.5-2 7-2v-13c-3.5 0-5.5.5-7 2Z" /><path d="M12 6.5v13" /></symbol>
      <symbol id="i-set" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06-2 2-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.56V21h-2.8v-.1a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06-2-2 .06-.06A1.7 1.7 0 0 0 7 15a1.7 1.7 0 0 0-1.56-1H5v-2.8h.1A1.7 1.7 0 0 0 6.65 10a1.7 1.7 0 0 0-.34-1.87l-.06-.06 2-2 .06.06A1.7 1.7 0 0 0 10.2 6.7 1.7 1.7 0 0 0 11.1 5.1V5h2.8v.1a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06 2 2-.06.06A1.7 1.7 0 0 0 18.4 10a1.7 1.7 0 0 0 1.56 1H20v2.8h-.1a1.7 1.7 0 0 0-1.5 1.2z" /></symbol>
      <symbol id="i-list" viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></symbol>
      <symbol id="i-play" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M10 8.5l5.5 3.5-5.5 3.5z" /></symbol>
      <symbol id="i-text" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10" /></symbol>
      <symbol id="i-window" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18" /></symbol>
      <symbol id="i-shield" viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /></symbol>
      <symbol id="i-power" viewBox="0 0 24 24"><path d="M12 3v9M6.3 5.8a8 8 0 1 0 11.4 0" /></symbol>
      <symbol id="i-link" viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.1 1.1M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.1-1.1" /></symbol>
      <symbol id="i-user" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></symbol>
      <symbol id="i-key" viewBox="0 0 24 24"><circle cx="8" cy="15" r="4" /><path d="M11 12l8-8M17 6l2 2" /></symbol>
      <symbol id="i-keyboard" viewBox="0 0 24 24"><rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M6 13.5h.01M16.5 13.5h.01M9 13.5h6" /></symbol>
      <symbol id="i-sliders" viewBox="0 0 24 24"><path d="M5 4v7M5 15v5M12 4v3M12 11v9M19 4v11M19 19v1" /><circle cx="5" cy="13" r="2" /><circle cx="12" cy="9" r="2" /><circle cx="19" cy="17" r="2" /></symbol>
      <symbol id="i-palette" viewBox="0 0 24 24"><path d="M12 21a9 9 0 1 1 9-9c0 2.5-2 3.5-3.8 3.5h-1.7a2 2 0 0 0-1.4 3.4c.5.6.2 2.1-2.1 2.1z" /><path d="M8.5 10.5h.01M12 7.5h.01M15.5 9.5h.01" /></symbol>
      <symbol id="i-size" viewBox="0 0 24 24"><path d="M4 4h7M4 4v7M20 20h-7M20 20v-7" /><rect x="4" y="4" width="16" height="16" rx="2" opacity="0.25" /></symbol>
      <symbol id="i-chevron" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6" /></symbol>
      <symbol id="i-back" viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6" /></symbol>
    </svg>

    <header class="panel-head drag">
      <button
        v-if="active"
        class="icon-btn back no-drag"
        type="button"
        title="返回设置列表"
        aria-label="返回设置列表"
        @click="active = null"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-back" /></svg>
      </button>
      <span class="head-label">{{ active ? activeTitle : '设置' }}</span>
      <span class="head-spacer" />
      <button class="icon-btn close no-drag" type="button" title="收起窗口" aria-label="收起窗口" @click="close">×</button>
    </header>

    <main class="content settings-content">
      <!-- 分类入口列表 -->
      <div v-if="!active" class="menu-list">
        <button
          v-for="s in sections"
          :key="s.key"
          class="menu-card no-drag"
          type="button"
          @click="active = s.key"
        >
          <span class="menu-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use :href="`#i-${s.icon}`" /></svg></span>
          <span class="menu-copy">
            <span class="menu-title">{{ s.title }}</span>
            <span class="menu-desc">{{ s.desc }}</span>
          </span>
          <span class="menu-chevron"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg></span>
        </button>
      </div>

      <!-- 快捷键 -->
      <template v-else-if="active === 'shortcut'">
        <section class="set-group">
          <p class="set-group-hint">点「录入」后直接按下新快捷键即可更换，Backspace 或 Esc 取消</p>
          <div class="set-card">
            <div v-for="item in shortcutFields" :key="item.key" class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use :href="`#i-${item.icon}`" /></svg></span>
              <div class="set-copy">
                <div class="set-title">{{ item.label }}</div>
                <div class="set-desc">{{ item.hint }}</div>
              </div>
              <div class="shortcut-control">
                <span class="set-value" :title="'当前快捷键'">{{ settings[item.key] }}</span>
                <button
                  class="btn small record-btn"
                  :class="{ recording: recording === item.key }"
                  type="button"
                  :title="recording === item.key ? '再次点击取消录入' : '点击后按下新快捷键'"
                  @click="recording = recording === item.key ? null : item.key"
                >
                  {{ recording === item.key ? '按下按键…' : '录入' }}
                </button>
              </div>
            </div>
          </div>
        </section>
      </template>

      <!-- 阅读设置 -->
      <template v-else-if="active === 'reading'">
        <section class="set-group">
          <p class="set-group-hint">改动即时生效，三组各管一件事</p>

          <div class="rd-group">
            <div class="rd-head">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-play" /></svg></span>
              <div class="rd-title">自动播放<small>匀速滚动，到页尾自动停止</small></div>
              <button class="switch" :class="{ on: settings.autoScroll }" role="switch" :aria-checked="settings.autoScroll" type="button" @click="toggle('autoScroll')" />
            </div>
            <div class="rd-slider" :class="{ 'is-off': !settings.autoScroll }">
              <span class="rd-slider-label">播放速度</span>
              <input type="range" min="0.2" max="5" step="0.1" :value="settings.autoScrollSpeed" :disabled="!settings.autoScroll" aria-label="播放速度" @input="onNum('autoScrollSpeed', $event, 0.2, 5)" />
              <span class="rd-slider-val">{{ Math.round(settings.autoScrollSpeed * 100) }}%</span>
            </div>
          </div>

          <div class="rd-group">
            <div class="rd-head">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-text" /></svg></span>
              <div class="rd-title">纯文字模式<small>透明背景，只保留文字</small></div>
              <button class="switch" :class="{ on: settings.textOnly }" role="switch" :aria-checked="settings.textOnly" type="button" @click="toggle('textOnly')" />
            </div>
            <div class="rd-sub" :class="{ 'is-off': !settings.textOnly }">
              <div class="rd-row">
                <span class="rd-row-label">处理模式<small>去背景或隐藏图片视频</small></span>
                <div class="seg" aria-label="纯文字处理模式">
                  <button :disabled="!settings.textOnly" :class="{ on: settings.textOnlyMode === 'removeBg' }" type="button" @click="set('textOnlyMode', 'removeBg')">去背景</button>
                  <button :disabled="!settings.textOnly" :class="{ on: settings.textOnlyMode === 'textOnly' }" type="button" @click="set('textOnlyMode', 'textOnly')">只留文字</button>
                </div>
              </div>
              <div class="rd-row">
                <span class="rd-row-label">文字颜色<small>点击色块选择字色</small></span>
                <input type="color" :value="settings.textOnlyColor" :disabled="!settings.textOnly" aria-label="文字颜色" @input="onStr('textOnlyColor', $event)" />
              </div>
              <div class="rd-slider">
                <span class="rd-slider-label">文字透明度</span>
                <input type="range" min="0" max="100" step="1" :value="settings.textOnlyOpacity" :disabled="!settings.textOnly" aria-label="文字透明度" @input="onNum('textOnlyOpacity', $event, 0, 100)" />
                <span class="rd-slider-val">{{ settings.textOnlyOpacity }}%</span>
              </div>
            </div>
          </div>

          <div class="rd-group">
            <div class="rd-head">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-book" /></svg></span>
              <div class="rd-title">网页显示</div>
            </div>
            <div class="rd-slider">
              <span class="rd-slider-label">网页缩放</span>
              <input type="range" min="0.1" max="5" step="0.05" :value="settings.webZoom" aria-label="网页缩放" @input="onNum('webZoom', $event, 0.1, 5)" />
              <span class="rd-slider-val">{{ Math.round(settings.webZoom * 100) }}%</span>
            </div>
            <div class="rd-row">
              <span class="rd-row-label">用户代理<small>切换后网页重新加载</small></span>
              <div class="seg" aria-label="用户代理">
                <button :class="{ on: settings.userAgent === 'desktop' }" type="button" @click="set('userAgent', 'desktop')">桌面</button>
                <button :class="{ on: settings.userAgent === 'mobile' }" type="button" @click="set('userAgent', 'mobile')">移动</button>
              </div>
            </div>
            <div class="rd-row">
              <span class="rd-row-label">专注模式 · 整行吸附<small>与「网页窗口 → 专注模式」是同一个开关。开启后收起工具条，停止滚动时对齐顶行，并隐藏底部显示不全的行（窗口高度由你拖拽决定）</small></span>
              <button class="switch" :class="{ on: settings.lineSnap }" role="switch" :aria-checked="settings.lineSnap" type="button" @click="toggle('lineSnap')" />
            </div>
          </div>
        </section>
      </template>

      <!-- 窗口 -->
      <template v-else-if="active === 'window'">
        <section class="set-group">
          <p class="set-group-hint">控制窗口的显隐、透明度与关闭行为</p>
          <div class="set-card">
            <div class="set-row stack">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-window" /></svg></span>
              <div class="set-copy">
                <div class="set-title">窗口透明度</div>
                <div class="set-desc">整个网页一起变淡</div>
              </div>
              <span class="set-value">{{ Math.round(settings.opacity * 100) }}%</span>
              <div class="range-row">
                <input type="range" :min="OPACITY_MIN" :max="OPACITY_MAX" step="0.01" :value="settings.opacity" aria-label="窗口透明度" @input="onNum('opacity', $event, OPACITY_MIN, OPACITY_MAX)" />
              </div>
            </div>
            <div class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-shield" /></svg></span>
              <div class="set-copy">
                <div class="set-title">置顶窗口</div>
                <div class="set-desc">保持在最前</div>
              </div>
              <button class="switch" :class="{ on: settings.alwaysOnTop }" role="switch" :aria-checked="settings.alwaysOnTop" type="button" @click="toggle('alwaysOnTop')" />
            </div>
            <div class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-eye" /></svg></span>
              <div class="set-copy">
                <div class="set-title">点击窗口外隐藏</div>
                <div class="set-desc">点别的程序时隐藏阅读窗口，软件窗口不受影响</div>
              </div>
              <button class="switch" :class="{ on: settings.hideOnBlur }" role="switch" :aria-checked="settings.hideOnBlur" type="button" @click="toggle('hideOnBlur')" />
            </div>
            <div class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-list" /></svg></span>
              <div class="set-copy">
                <div class="set-title">专注模式 · 整行吸附</div>
                <div class="set-desc">收起工具条，停止滚动时对齐顶行并隐藏底部残行；关闭即展开工具条</div>
              </div>
              <button class="switch" :class="{ on: settings.lineSnap }" role="switch" :aria-checked="settings.lineSnap" type="button" @click="toggle('lineSnap')" />
            </div>
          </div>
        </section>
      </template>

      <!-- 默认窗口尺寸 -->
      <template v-else-if="active === 'size'">
        <section class="set-group">
          <p class="set-group-hint">保存后即作为下次启动的默认尺寸，也可直接拖动窗口边缘</p>
          <div class="set-card">
            <div class="set-row stack">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-book" /></svg></span>
              <div class="set-copy">
                <div class="set-title">网页窗口尺寸</div>
                <div class="set-desc">阅读网页用的窗口</div>
              </div>
              <div class="size-control">
                <input v-model.number="webSize.width" type="number" min="1" aria-label="网页窗口宽度" />
                <span>×</span>
                <input v-model.number="webSize.height" type="number" min="1" aria-label="网页窗口高度" />
                <button class="btn small" type="button" @click="applyWebSize">应用</button>
              </div>
            </div>
            <div class="set-row stack">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-window" /></svg></span>
              <div class="set-copy">
                <div class="set-title">软件窗口尺寸</div>
                <div class="set-desc">首页/设置所在的面板窗口</div>
              </div>
              <div class="size-control">
                <input v-model.number="panelSize.width" type="number" min="320" aria-label="软件窗口宽度" />
                <span>×</span>
                <input v-model.number="panelSize.height" type="number" min="240" aria-label="软件窗口高度" />
                <button class="btn small" type="button" @click="applyPanelSize">应用</button>
              </div>
            </div>
          </div>
        </section>
      </template>

      <!-- 背景色 -->
      <template v-else-if="active === 'background'">
        <section class="set-group">
          <div class="set-card">
            <div class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-palette" /></svg></span>
              <div class="set-copy">
                <div class="set-title">背景色</div>
                <div class="set-desc">关闭时使用默认白色主题</div>
              </div>
              <button class="switch" :class="{ on: settings.bgEnabled }" role="switch" :aria-checked="settings.bgEnabled" type="button" @click="toggle('bgEnabled')" />
            </div>
            <div class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-palette" /></svg></span>
              <div class="set-copy">
                <div class="set-title">预设渐变</div>
                <div class="set-desc">当前：{{ activePreset }}</div>
              </div>
              <div class="swatch-row">
                <button
                  v-for="p in BG_PRESETS"
                  :key="p.name"
                  class="swatch"
                  :class="{ on: settings.bgFrom === p.from && settings.bgTo === p.to }"
                  type="button"
                  :style="{ background: `linear-gradient(135deg, ${p.from}, ${p.to})` }"
                  :title="p.name"
                  :aria-label="p.name"
                  @click="applyPreset(p)"
                />
              </div>
            </div>
            <div class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-palette" /></svg></span>
              <div class="set-copy">
                <div class="set-title">起始颜色</div>
                <div class="set-desc">渐变的开始色</div>
              </div>
              <input type="color" :value="settings.bgFrom" aria-label="背景起始颜色" @input="onStr('bgFrom', $event)" />
            </div>
            <div class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-palette" /></svg></span>
              <div class="set-copy">
                <div class="set-title">结束颜色</div>
                <div class="set-desc">渐变的结束色</div>
              </div>
              <input type="color" :value="settings.bgTo" aria-label="背景结束颜色" @input="onStr('bgTo', $event)" />
            </div>
          </div>
        </section>
      </template>

      <!-- 通用 -->
      <template v-else-if="active === 'general'">
        <section class="set-group">
          <div class="set-card">
            <div class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-power" /></svg></span>
              <div class="set-copy">
                <div class="set-title">开机启动</div>
                <div class="set-desc">开机自动启动，托盘唤起</div>
              </div>
              <button class="switch" :class="{ on: settings.autoLaunch }" role="switch" :aria-checked="settings.autoLaunch" type="button" @click="toggle('autoLaunch')" />
            </div>
            <div class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-power" /></svg></span>
              <div class="set-copy">
                <div class="set-title">关闭按钮行为</div>
                <div class="set-desc">点击关闭按钮后软件的行为；退出应用时阅读窗口一并退出</div>
              </div>
              <div class="seg" aria-label="关闭按钮行为">
                <button :class="{ on: settings.closeAction === 'hide' }" type="button" @click="set('closeAction', 'hide')">隐藏到托盘</button>
                <button :class="{ on: settings.closeAction === 'quit' }" type="button" @click="set('closeAction', 'quit')">退出应用</button>
              </div>
            </div>
            <div class="set-row">
              <span class="set-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-eye" /></svg></span>
              <div class="set-copy">
                <div class="set-title">显示历史记录</div>
                <div class="set-desc">首页「最近」区展示最近阅读的记录</div>
              </div>
              <button class="switch" :class="{ on: settings.showHistory }" role="switch" :aria-checked="settings.showHistory" type="button" @click="toggle('showHistory')" />
            </div>
          </div>
          <div class="set-actions">
            <button class="btn soft" type="button" @click="reset">恢复默认设置</button>
          </div>
        </section>
      </template>
    </main>

    <div v-if="status.message" class="toast show">{{ status.message }}</div>
    <ResizeEdges />
  </div>
</template>
