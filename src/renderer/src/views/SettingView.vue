<script setup lang="ts">
import { onMounted, onUnmounted, reactive, ref } from 'vue'
import { appInfo, flash, settings, status, updateSettings } from '../store'
import { DEFAULT_BOOKMARKS, DEFAULT_SETTINGS } from '../shared'
import type { AppSettings, Bookmark, WindowKind } from '../shared'
import ResizeEdges from '../components/ResizeEdges.vue'

type Tab = 'general' | 'shortcut' | 'web' | 'window' | 'about'

const tabs: { key: Tab; label: string }[] = [
  { key: 'general', label: '通 用' },
  { key: 'shortcut', label: '快捷键' },
  { key: 'web', label: '网页设置' },
  { key: 'window', label: '窗口控制' },
  { key: 'about', label: '关 于' }
]

const tab = ref<Tab>('general')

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
  const value = !(settings[key] as unknown as boolean)
  // 纯文字模式与网页文字淡化互斥：开一个另一个自动关闭
  if (key === 'textOnly' && value) {
    updateSettings({ textOnly: true, unstickHeader: false })
    return
  }
  if (key === 'unstickHeader' && value) {
    updateSettings({ unstickHeader: true, textOnly: false })
    return
  }
  set(key, value)
}

const shortcutFields: { key: keyof AppSettings; label: string; hint: string }[] = [
  { key: 'bossKey', label: '老板键', hint: '隐藏 / 显示网页窗口（Alt+/）' },
  { key: 'destroyKey', label: '销毁键', hint: '关闭网页窗口，避免被看到进程' },
  { key: 'focusKey', label: '回到窗口', hint: '拉回前台、鼠标移回中心并把焦点交给网页，之后 ↑↓ 可滚动页面（Alt+.）' }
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

function onZoomValue(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value) || value <= 0) return
  updateSettings({ webZoom: value })
  flash(`页面缩放已设为 ${value}×`)
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, true)
  const saved = settings.bounds?.web
  if (saved) {
    winSize.width = saved.width
    winSize.height = saved.height
  }
})
onUnmounted(() => window.removeEventListener('keydown', onKeydown, true))

function normalizeUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

const newBookmarkName = ref('')
const newBookmarkUrl = ref('')

function saveBookmarks(list: Bookmark[]): void {
  updateSettings({ bookmarks: list })
}

function addBookmark(): void {
  const url = normalizeUrl(newBookmarkUrl.value)
  if (!url) {
    flash('请填写网址')
    return
  }
  saveBookmarks([
    ...settings.bookmarks.map((item) => ({ ...item })),
    { name: newBookmarkName.value.trim() || '新网址', url }
  ])
  newBookmarkName.value = ''
  newBookmarkUrl.value = ''
  flash('已添加常用网址')
}

function removeBookmark(index: number): void {
  saveBookmarks(settings.bookmarks.filter((_, i) => i !== index))
}

function onBookmarkName(index: number, event: Event): void {
  const list = settings.bookmarks.map((item) => ({ ...item }))
  list[index].name = (event.target as HTMLInputElement).value
  saveBookmarks(list)
}

function onBookmarkUrl(index: number, event: Event): void {
  const list = settings.bookmarks.map((item) => ({ ...item }))
  list[index].url = normalizeUrl((event.target as HTMLInputElement).value)
  saveBookmarks(list)
}

function resetBookmarks(): void {
  saveBookmarks(DEFAULT_BOOKMARKS.map((item) => ({ ...item })))
  flash('已恢复默认网址')
}

function openUrl(url: string): void {
  updateSettings({ webUrl: url })
  window.api.openWindow('web')
}

function clearHistory(): void {
  updateSettings({ history: [] })
  flash('已清空历史记录')
}

function useCurrentAsHome(): void {
  updateSettings({ homeUrl: settings.webUrl })
  flash('已把当前地址设为主页')
}

function open(kind: WindowKind): void {
  window.api.openWindow(kind)
}

function close(): void {
  window.api.windowControl('close')
}

function showAll(): void {
  window.api.showAll()
}

function hideAll(): void {
  window.api.hideAll()
}

function toggleBoss(): void {
  window.api.toggleBoss()
}

function destroyAll(): void {
  window.api.destroyAll()
}

function reset(): void {
  updateSettings({ ...DEFAULT_SETTINGS })
  flash('已恢复默认设置')
}
</script>

<template>
  <div class="panel">
    <div class="panel-head drag">
      <span class="logo">查</span>
      <span class="title">偏好设置</span>
      <span class="badge">网页版 v{{ appInfo.version || '1.0.0' }}</span>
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
        <span class="ver">网页窗口 · 精简版</span>
      </nav>

      <div class="content">
        <!-- 通用 -->
        <template v-if="tab === 'general'">
          <h2>基本设置</h2>
          <p class="desc">全局行为与伪装内容，修改后即时生效并自动保存。</p>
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
          <div class="card">
            <p class="section-title">伪装文字</p>
            <div class="row stack">
              <textarea
                :value="settings.hideText"
                placeholder="老板键后覆盖在网页窗口上的伪装文字，留空则直接隐藏窗口"
                @input="onStr('hideText', $event)"
              />
              <span class="hint">填写后，按老板键不会隐藏窗口，而是用这段文字盖住网页内容；再按一次恢复。</span>
            </div>
          </div>
        </template>

        <!-- 快捷键 -->
        <template v-else-if="tab === 'shortcut'">
          <h2>快捷键</h2>
          <p class="desc">老板键 Alt+/ 隐藏 / 显示窗口；Alt+. 把窗口拉回前台、鼠标移回窗口中心，并把键盘焦点交给网页 —— 之后直接按 ↑ / ↓ 就能滚动页面，且保持原来的阅读位置不跳回页首。Shift+方向键在 Windows 全局热键下注册成功却不会触发，因此改用这两个普通按键组合；右侧可一键切换，或点「录入」自定义，按 Backspace 取消。</p>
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
                <template v-if="item.key === 'bossKey'">
                  <button class="btn small" @click="set('bossKey', 'Alt+/')">Alt+/</button>
                  <button class="btn small" @click="set('bossKey', 'Escape')">Esc</button>
                  <button class="btn small" @click="set('bossKey', 'F12')">F12</button>
                </template>
                <template v-if="item.key === 'focusKey'">
                  <button class="btn small" @click="set('focusKey', 'Alt+.')">Alt+.</button>
                </template>
                <span class="hint">{{ item.hint }}</span>
              </div>
            </div>
          </div>
          <div class="card">
            <p class="section-title">内置组合键</p>
            <div class="row">
              <span class="label">启用</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.builtinComboKeys }" @click="toggle('builtinComboKeys')" />
                <span class="hint">Ctrl+Alt+W 网页 · Ctrl+Alt+S 设置 · Ctrl+Alt+T 切换工具条 · Ctrl+Alt+↑ 回到窗口 · Ctrl+Alt+↓ 隐藏</span>
              </div>
            </div>
            <div class="row">
              <span class="label">窗口内快捷键</span>
              <div class="control">
                <span class="hint">Ctrl+L 聚焦地址栏 · Ctrl+R 刷新 · Alt+← 后退 · Alt+→ 前进</span>
              </div>
            </div>
          </div>
        </template>

        <!-- 网页 -->
        <template v-else-if="tab === 'web'">
          <h2>网页设置</h2>
          <p class="desc">主页、缩放、UA 与常用网址都保存在本地配置中，重启后保留。</p>
          <div class="card">
            <p class="section-title">地址与外观</p>
            <div class="row">
              <span class="label">主页地址</span>
              <div class="control">
                <input type="text" :value="settings.homeUrl" placeholder="https://…" @change="onStr('homeUrl', $event)" />
                <button class="btn small" @click="useCurrentAsHome">用当前地址</button>
              </div>
            </div>
            <div class="row">
              <span class="label">默认打开地址</span>
              <div class="control">
                <input type="text" :value="settings.webUrl" placeholder="https://…" @change="onStr('webUrl', $event)" />
                <button class="btn small" @click="open('web')">打开窗口</button>
              </div>
            </div>
            <div class="row">
              <span class="label">页面缩放</span>
              <div class="control">
                <input type="range" min="0.1" max="5" step="0.05" :value="settings.webZoom" @input="onNum('webZoom', $event, 0.1, 5)" />
                <span class="value">{{ Math.round(settings.webZoom * 100) }}%</span>
                <input
                  type="number"
                  :value="settings.webZoom"
                  step="0.05"
                  style="width: 74px; height: 26px; text-align: center"
                  title="任意大于 0 的倍数，不设最小限制"
                  @change="onZoomValue"
                />
                <span class="hint">输入框无最小限制</span>
              </div>
            </div>
            <div class="row">
              <span class="label">用户代理</span>
              <div class="control">
                <select :value="settings.userAgent" @change="onStr('userAgent', $event)">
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
            <div class="row">
              <span class="label">网页文字淡化</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.unstickHeader }" @click="toggle('unstickHeader')" />
                <span class="hint">只调整网页透明度，绝不改动网页布局，内容始终完整可见</span>
              </div>
            </div>
            <div class="row">
              <span class="label">文字淡化</span>
              <div class="control">
                <input type="range" min="0" max="100" step="5" :value="settings.textFadeStrength" @input="onNum('textFadeStrength', $event, 0, 100)" />
                <span class="value">{{ settings.textFadeStrength }}%</span>
                <span class="hint">调低窗口透明度时网页文字一起变淡；100 完全跟随，0 不处理</span>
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
                <select :value="settings.textOnlyMode" @change="onStr('textOnlyMode', $event)">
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
                <input type="range" min="0" max="100" step="1" :value="settings.textOnlyOpacity" @input="onNum('textOnlyOpacity', $event, 0, 100)" />
                <span class="value">{{ settings.textOnlyOpacity }}%</span>
                <span class="hint">0 完全透明，100 不透明</span>
              </div>
            </div>
            <div class="row">
              <span class="label">文字描边</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.textOnlyOutline }" @click="toggle('textOnlyOutline')" />
                <span class="hint">给文字加对比色描边，颜色按字色自动取反（亮字配黑边、暗字配白边），任何背景都清晰</span>
              </div>
            </div>
          </div>

          <div class="card">
            <p class="section-title">常用网址（{{ settings.bookmarks.length }}）</p>
            <div v-for="(item, index) in settings.bookmarks" :key="index" class="row">
              <span class="label">{{ index + 1 }}</span>
              <div class="control">
                <input type="text" :value="item.name" style="width: 110px; flex: 0 0 110px" @change="onBookmarkName(index, $event)" />
                <input type="text" :value="item.url" @change="onBookmarkUrl(index, $event)" />
                <button class="btn small" @click="openUrl(item.url)">打开</button>
                <button class="btn small" @click="removeBookmark(index)">删除</button>
              </div>
            </div>
            <div class="row">
              <span class="label">添加网址</span>
              <div class="control">
                <input v-model="newBookmarkName" type="text" placeholder="名称" style="width: 110px; flex: 0 0 110px" />
                <input v-model="newBookmarkUrl" type="text" placeholder="https://…" @keydown.enter="addBookmark" />
                <button class="btn small primary" @click="addBookmark">添加</button>
                <button class="btn small" @click="resetBookmarks">恢复默认</button>
              </div>
            </div>
          </div>

          <div class="card">
            <p class="section-title">最近访问（{{ settings.history.length }}）</p>
            <div v-if="!settings.history.length" class="row">
              <span class="hint">还没有记录，打开网页后会自动保存在这里。</span>
            </div>
            <div v-for="(url, index) in settings.history.slice(0, 10)" :key="index" class="row">
              <span class="label">{{ index + 1 }}</span>
              <div class="control">
                <span class="hint" style="flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ url }}</span>
                <button class="btn small" @click="openUrl(url)">打开</button>
              </div>
            </div>
            <div v-if="settings.history.length" class="row">
              <span class="label" />
              <div class="control"><button class="btn small" @click="clearHistory">清空历史</button></div>
            </div>
          </div>
        </template>

        <!-- 窗口 -->
        <template v-else-if="tab === 'window'">
          <h2>窗口控制</h2>
          <p class="desc">网页窗口的位置与大小自动记忆；显示期间会持续压在最前，不会被点击的其它程序盖住。开启「点击窗口外自动隐藏」后，鼠标点到别的程序/桌面时窗口会立刻隐藏，按 Alt+/ 或 Alt+. 再唤出。</p>
          <div class="card">
            <p class="section-title">窗口外观</p>
            <div class="row">
              <span class="label">窗口透明度</span>
              <div class="control">
                <input type="range" min="0.2" max="1" step="0.01" :value="settings.opacity" @input="onNum('opacity', $event, 0.2, 1)" />
                <span class="value">{{ Math.round(settings.opacity * 100) }}%</span>
                <span class="hint">整个网页（含文字）一起变淡</span>
              </div>
            </div>
            <div class="row">
              <span class="label">置顶窗口</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.alwaysOnTop }" @click="toggle('alwaysOnTop')" />
                <span class="hint">网页窗口保持在最前；显示 / 拉回前台时会重新压住 z-order</span>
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
              <span class="label">沉浸模式</span>
              <div class="control">
                <div class="switch" :class="{ on: settings.immersive }" @click="toggle('immersive')" />
                <span class="hint">隐藏上方工具条，网页铺满窗口；点侧边小把手展开或收起（鼠标悬停不会自动弹出）</span>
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
            <p class="section-title">窗口操作</p>
            <div class="row">
              <span class="label">打开</span>
              <div class="control">
                <button class="btn small primary" @click="open('web')">网页窗口</button>
                <button class="btn small" @click="toggleBoss">老板键</button>
              </div>
            </div>
            <div class="row">
              <span class="label">批量</span>
              <div class="control">
                <button class="btn small" @click="showAll">全部显示</button>
                <button class="btn small" @click="hideAll">全部隐藏</button>
                <button class="btn small" @click="destroyAll">销毁网页窗口</button>
              </div>
            </div>
            <div class="row">
              <span class="label">恢复默认</span>
              <div class="control">
                <button class="btn small" @click="reset">恢复全部默认设置</button>
                <span class="hint">会同时清空常用网址与历史记录</span>
              </div>
            </div>
          </div>
        </template>

        <!-- 关于 -->
        <template v-else>
          <h2>关于</h2>
          <p class="desc">这是从完整版裁剪出来的网页专用版本，只保留偏好设置与网页窗口两类窗口。</p>
          <div class="card">
            <p class="section-title">运行环境</p>
            <div class="row"><span class="label">应用版本</span><div class="control"><span class="hint">{{ appInfo.version || '1.0.0' }}</span></div></div>
            <div class="row"><span class="label">Electron</span><div class="control"><span class="hint">{{ appInfo.electron }}</span></div></div>
            <div class="row"><span class="label">Chromium</span><div class="control"><span class="hint">{{ appInfo.chrome }}</span></div></div>
            <div class="row"><span class="label">平台</span><div class="control"><span class="hint">{{ appInfo.platform }}</span></div></div>
          </div>
          <div class="card">
            <p class="section-title">已实现</p>
            <div class="row stack">
              <span class="hint">
                独立无边框网页窗口、地址栏与前进后退刷新、主页、常用网址、最近访问、
                页面缩放、桌面/移动 UA、窗口透明度与置顶、老板键与伪装文字、销毁键、
                托盘菜单与全局快捷键、配置持久化与窗口位置记忆、开机启动。
              </span>
            </div>
          </div>
          <div class="card">
            <p class="section-title">已移除</p>
            <div class="row stack">
              <span class="hint">其余内容窗口及其设置项、文件读取与字体枚举模块。裁剪前的完整源码备份在 D:\Me\websetting-backup-20261110.zip。</span>
            </div>
          </div>
        </template>
      </div>
    </div>

    <div v-if="status.message" class="toast">{{ status.message }}</div>

    <!-- 自定义边缘缩放热区（透明窗口不支持系统级边缘缩放，与网页窗口一致） -->
    <ResizeEdges />
  </div>
</template>
