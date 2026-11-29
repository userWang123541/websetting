<script setup lang="ts">
import { ref } from 'vue'
import { settings, updateSettings } from '../store'

/** 首页：网址/搜索与我的站点。此页与设置/我的共用同一个面板窗口。 */
interface MySite {
  name: string
  url: string
}
const MY_SITES_KEY = 'webpage-setting-my-sites'
const HISTORY_KEY = 'webpage-setting-history'

interface HistoryEntry {
  url: string
  name: string
  time: number
}

const homeInput = ref('')
const editingSites = ref(false)
const historyOpen = ref(false)
const historyEntries = ref<HistoryEntry[]>([])

/** 默认预置站点：微信读书。用户在编辑模式删掉后记录标记，不再恢复。 */
const DEFAULT_SITE: MySite = { name: '微信读书', url: 'https://weread.qq.com' }
const DEFAULT_REMOVED_KEY = 'webpage-setting-default-site-removed'

function readMySites(): MySite[] {
  const raw = localStorage.getItem(MY_SITES_KEY)
  let sites: MySite[] = []
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        sites = parsed.filter(
          (item): item is MySite =>
            !!item && typeof item.name === 'string' && typeof item.url === 'string' && /^https?:\/\//i.test(item.url)
        )
      }
    } catch {
      sites = []
    }
  }
  if (localStorage.getItem(DEFAULT_REMOVED_KEY) === '1') return sites
  return sites.some((site) => site.url === DEFAULT_SITE.url) ? sites : [DEFAULT_SITE, ...sites]
}
const mySites = ref<MySite[]>(readMySites())

function persistMySites(): void {
  localStorage.setItem(MY_SITES_KEY, JSON.stringify(mySites.value))
}

function normalize(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return settings.webUrl
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

/** 打开独立的阅读窗口；网址先写回设置，阅读窗口创建时按它加载。 */
async function openReader(rawUrl?: string): Promise<void> {
  const url = rawUrl ? normalize(rawUrl) : settings.webUrl
  await updateSettings({ webUrl: url })
  await window.api.openWindow('web')
}

async function openHomeInput(): Promise<void> {
  const raw = homeInput.value.trim()
  if (!raw) return
  const looksUrl = /^https?:\/\//i.test(raw) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(raw)
  const url = looksUrl ? normalize(raw) : `https://www.bing.com/search?q=${encodeURIComponent(raw)}`
  homeInput.value = ''
  await openReader(url)
}

function removeMySite(index: number): void {
  const removed = mySites.value[index]
  mySites.value.splice(index, 1)
  persistMySites()
  // 删掉的是默认站点：记标记，之后不再自动补回
  if (removed && removed.url === DEFAULT_SITE.url) {
    localStorage.setItem(DEFAULT_REMOVED_KEY, '1')
  }
}

/* ── 添加站点弹窗：输入名称与网址，网址填好后自动搜索站点标题回填名称 ── */
const addOpen = ref(false)
const formName = ref('')
const formUrl = ref('')
const searching = ref(false)
/** 名称是否为自动搜索回填的，回填后允许后续搜索覆盖，用户手改则不再覆盖 */
const autoNamed = ref(false)
let searchTimer: ReturnType<typeof setTimeout> | null = null
let searchSeq = 0

function toSiteUrl(raw: string): string {
  const trimmed = raw.trim()
  return /^https?:\/\//i.test(trimmed) ? trimmed : trimmed ? `https://${trimmed}` : ''
}

function openAddDialog(): void {
  formName.value = ''
  formUrl.value = ''
  autoNamed.value = false
  searching.value = false
  addOpen.value = true
}

function closeAddDialog(): void {
  addOpen.value = false
  searchSeq += 1
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
}

/** 自动搜索：主进程抓网页标题（og:title / title），成功则回填名称 */
async function lookupSiteTitle(raw: string): Promise<void> {
  const url = toSiteUrl(raw)
  if (!url) return
  const seq = ++searchSeq
  searching.value = true
  try {
    const title = await window.api.fetchSiteTitle(url)
    if (seq !== searchSeq || !addOpen.value) return
    if (title && (!formName.value.trim() || autoNamed.value)) {
      formName.value = title
      autoNamed.value = true
    }
  } finally {
    if (seq === searchSeq) searching.value = false
  }
}

function onFormUrlInput(): void {
  if (formName.value.trim() && !autoNamed.value) return // 用户自己起的名称不覆盖
  autoNamed.value = false
  if (searchTimer) clearTimeout(searchTimer)
  const raw = formUrl.value
  if (!toSiteUrl(raw)) return
  searchTimer = setTimeout(() => {
    searchTimer = null
    void lookupSiteTitle(raw)
  }, 700)
}

async function confirmAddSite(): Promise<void> {
  const url = toSiteUrl(formUrl.value)
  if (!url) return
  let name = formName.value.trim()
  if (!name) {
    // 一直没搜索到标题，确认时再兜底搜一次
    const title = await window.api.fetchSiteTitle(url)
    if (title) name = title
  }
  if (!name) {
    try {
      name = new URL(url).hostname.replace(/^www\./, '')
    } catch {
      name = url.slice(0, 20)
    }
  }
  mySites.value = [...mySites.value, { name, url }]
  persistMySites()
  closeAddDialog()
}

function readHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is HistoryEntry =>
        !!item && typeof item.url === 'string' && typeof item.name === 'string' && typeof item.time === 'number'
    )
  } catch {
    return []
  }
}

function openHistory(): void {
  historyEntries.value = readHistory()
  historyOpen.value = true
}

function clearHistory(): void {
  localStorage.removeItem(HISTORY_KEY)
  historyEntries.value = []
}

function formatHistoryTime(time: number): string {
  const date = new Date(time)
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  if (sameDay) {
    return `今天 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return '昨天'
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`
}

function close(): void {
  void window.api.windowControl('close')
}
</script>

<template>
  <div class="panel">
    <header class="panel-head drag">
      <span class="head-label">首页</span>
      <span class="head-spacer" />
      <button class="icon-btn close no-drag" type="button" title="收起窗口" aria-label="收起窗口" @click="close">×</button>
    </header>

    <main class="web-home home-v2">
      <div class="home-search no-drag">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="m15.5 15.5 4.5 4.5" />
      </svg>
      <input
        v-model="homeInput"
        type="text"
        placeholder="输入网址或搜索内容…"
        aria-label="输入网址或搜索内容"
        @keydown.enter="openHomeInput"
      />
      <button type="button" title="打开" aria-label="打开" @click="openHomeInput">→</button>
    </div>

    <div class="home-links no-drag">
      <button type="button" @click="openHistory">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
        历史记录
      </button>
    </div>

    <section class="home-my-sites no-drag">
      <div class="home-my-head">
        <h3>我的站点</h3>
        <span class="home-site-actions no-drag">
          <button type="button" @click="editingSites = !editingSites">{{ editingSites ? '完成' : '编辑' }}</button>
          <button type="button" title="添加站点" @click="openAddDialog">＋</button>
        </span>
      </div>
      <div v-if="!mySites.length" class="home-empty">还没有站点，点右上角 ＋ 添加</div>
      <div v-else class="home-site-grid">
        <button
          v-for="(site, index) in mySites"
          :key="`${site.url}-${index}`"
          class="home-site-chip mine"
          type="button"
          @click="editingSites ? removeMySite(index) : openReader(site.url)"
        >
          {{ site.name }}
          <span v-if="editingSites" class="home-site-del">×</span>
        </button>
      </div>
    </section>

    <button class="home-continue no-drag" type="button" @click="openReader()">继续阅读当前网页</button>
    </main>

    <!-- no-drag 必须只在弹层打开时挂：app-region 按布局树收集，常驻的全屏
         no-drag 蒙层会把整个窗口（含顶部拖动栏）挖成洞，导致窗口拖不动 -->
    <div
      class="sheet-mask"
      :class="{ show: historyOpen, 'no-drag': historyOpen }"
      @click="historyOpen = false"
    />
    <section class="sheet" :class="{ show: historyOpen, 'no-drag': historyOpen }" :aria-hidden="!historyOpen">
      <div class="sheet-head">
        <span class="sheet-title">历史记录</span>
        <button v-if="historyEntries.length" class="sheet-clear" type="button" @click="clearHistory">清空</button>
        <button class="sheet-close" type="button" aria-label="关闭弹层" @click="historyOpen = false">×</button>
      </div>
      <div v-if="!historyEntries.length" class="empty">还没有历史记录，去阅读页逛一逛吧</div>
      <button
        v-for="item in historyEntries"
        :key="item.url"
        class="order-item history-item"
        type="button"
        @click="openReader(item.url)"
      >
        <div class="order-copy">
          <div class="order-name">{{ item.name }}</div>
          <div class="order-date">{{ formatHistoryTime(item.time) }} · {{ item.url }}</div>
        </div>
      </button>
      <div v-if="historyEntries.length" class="sheet-tip">点击任意一条即可打开；同一网址只保留最近一次</div>
    </section>

    <!-- 添加站点弹窗：名称 + 网址，网址填好后自动搜索站点标题 -->
    <!-- no-drag 只在弹窗打开时挂：常驻的全屏 no-drag 蒙层会让整个窗口拖不动 -->
    <div class="dialog-mask" :class="{ show: addOpen, 'no-drag': addOpen }" @click="closeAddDialog" />
    <section class="site-dialog" :class="{ show: addOpen, 'no-drag': addOpen }" :aria-hidden="!addOpen">
      <div class="site-dialog-box">
        <input
          v-model="formName"
          class="site-dialog-input"
          type="text"
          placeholder="名称"
          aria-label="站点名称"
        />
        <textarea
          v-model="formUrl"
          class="site-dialog-textarea"
          rows="2"
          placeholder="网址"
          aria-label="站点网址"
          @input="onFormUrlInput"
          @keydown.enter.exact.prevent="confirmAddSite"
        />
        <div class="site-dialog-status" :class="{ on: searching }">
          {{ searching ? '正在自动搜索站点信息…' : '输入网址后会自动搜索站点名称' }}
        </div>
        <div class="site-dialog-actions">
          <button class="site-dialog-cancel" type="button" @click="closeAddDialog">取消</button>
          <button
            class="site-dialog-ok"
            type="button"
            :disabled="!toSiteUrl(formUrl)"
            @click="confirmAddSite"
          >
            确认
          </button>
        </div>
      </div>
    </section>
  </div>
</template>
