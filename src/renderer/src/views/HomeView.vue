<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { flash, settings, updateSettings } from '../store'
import type { WereadReadingPreferences } from '../../../shared'
import { closeWindow, hideWindow } from '../windowControl'
import SettingGearIcon from '../components/SettingGearIcon.vue'
import appIcon from '../assets/qingyue-icon.png'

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
  /** 用户手动改过的名称：重新访问同一网址时保留，不被自动抓取的域名覆盖 */
  customName?: boolean
}

const homeInput = ref('')
const editingSites = ref(false)
const recentEntries = ref<HistoryEntry[]>([])
const editingRecent = ref(false)
const recentEditingUrl = ref<string | null>(null)
const recentDraftName = ref('')

function isWereadUrl(url: string): boolean {
  try {
    return /(^|\.)weread\.qq\.com$/.test(new URL(url).hostname)
  } catch {
    return false
  }
}

/** 读出站点列表；老数据里残留的微信读书入口会顺手清掉并写回。 */
function loadMySites(): MySite[] {
  const raw = localStorage.getItem(MY_SITES_KEY)
  let parsed: unknown[] = []
  if (raw) {
    try {
      const value: unknown = JSON.parse(raw)
      if (Array.isArray(value)) parsed = value
    } catch {
      parsed = []
    }
  }
  const sites = parsed.filter(
    (item): item is MySite =>
      !!item && typeof item === 'object' &&
      typeof (item as MySite).name === 'string' &&
      typeof (item as MySite).url === 'string' &&
      /^https?:\/\//i.test((item as MySite).url) &&
      !isWereadUrl((item as MySite).url)
  )
  if (parsed.length !== sites.length) localStorage.setItem(MY_SITES_KEY, JSON.stringify(sites))
  return sites
}
const mySites = ref<MySite[]>(loadMySites())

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
  if (isWereadUrl(url)) wereadReadingLoading.value = true
  await updateSettings({ webUrl: url })
  await window.api.openWindow('web')
  if (isWereadUrl(url)) window.setTimeout(() => void refreshWereadReading(), 800)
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
  if (!removed) return
  mySites.value.splice(index, 1)
  persistMySites()
  undoAction.value = () => {
    mySites.value.splice(index, 0, removed)
    persistMySites()
  }
}

const undoAction = ref<(() => void) | null>(null)
let undoTimer: ReturnType<typeof setTimeout> | null = null

function offerUndo(): void {
  if (undoTimer) clearTimeout(undoTimer)
  undoTimer = setTimeout(() => { undoAction.value = null }, 5000)
}

function undoRemove(): void {
  undoAction.value?.()
  undoAction.value = null
  if (undoTimer) clearTimeout(undoTimer)
}

/* ── 添加站点弹窗：输入名称与网址，网址填好后自动搜索站点标题回填名称 ── */
const addOpen = ref(false)
const editingSiteIndex = ref<number | null>(null)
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
  editingSiteIndex.value = null
  formName.value = ''
  formUrl.value = ''
  autoNamed.value = false
  searching.value = false
  addOpen.value = true
}

function openEditDialog(index: number): void {
  const site = mySites.value[index]
  if (!site) return
  editingSiteIndex.value = index
  formName.value = site.name
  formUrl.value = site.url
  autoNamed.value = false
  searching.value = false
  addOpen.value = true
}

function closeAddDialog(): void {
  addOpen.value = false
  editingSiteIndex.value = null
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
  if (editingSiteIndex.value !== null) {
    mySites.value[editingSiteIndex.value] = { name, url }
  } else {
    mySites.value = [...mySites.value, { name, url }]
  }
  persistMySites()
  closeAddDialog()
}

function deleteEditingSite(): void {
  const index = editingSiteIndex.value
  if (index === null) return
  removeMySite(index)
  closeAddDialog()
  offerUndo()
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

function persistHistory(entries: HistoryEntry[]): void {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(entries))
}

function refreshRecent(): void {
  recentEntries.value = readHistory()
}

function removeRecent(url: string): void {
  const index = recentEntries.value.findIndex((item) => item.url === url)
  const removed = recentEntries.value[index]
  if (!removed) return
  persistHistory(recentEntries.value.filter((item) => item.url !== url))
  refreshRecent()
  undoAction.value = () => {
    const next = readHistory().filter((item) => item.url !== url)
    next.splice(index, 0, removed)
    persistHistory(next)
    refreshRecent()
  }
  offerUndo()
}

function startRecentRename(item: HistoryEntry): void {
  recentEditingUrl.value = item.url
  recentDraftName.value = item.name
}

function commitRecentRename(): void {
  const url = recentEditingUrl.value
  recentEditingUrl.value = null
  if (!url) return
  const name = recentDraftName.value.trim()
  if (!name) return
  const next = recentEntries.value.map((item) =>
    item.url === url ? { ...item, name, customName: true } : item
  )
  persistHistory(next)
  refreshRecent()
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

/* ── 微信读书独立模块：名称可改，登录态由主进程按 Cookie 判定 ── */
const WEREAD_URL = 'https://weread.qq.com'
const WEREAD_NAME_KEY = 'webpage-setting-weread-name'
const WEREAD_DEFAULT_NAME = '微信读书'

const wereadName = ref(localStorage.getItem(WEREAD_NAME_KEY) || WEREAD_DEFAULT_NAME)
const editingName = ref(false)
const nameDraft = ref('')
const nameInput = ref<HTMLInputElement | null>(null)

function startRename(): void {
  nameDraft.value = wereadName.value
  editingName.value = true
  void nextTick(() => {
    nameInput.value?.focus()
    nameInput.value?.select()
  })
}

function commitRename(): void {
  if (!editingName.value) return
  const next = nameDraft.value.trim() || WEREAD_DEFAULT_NAME
  wereadName.value = next
  localStorage.setItem(WEREAD_NAME_KEY, next)
  editingName.value = false
}

const wereadLoggedIn = ref(false)
const wereadSettingsOpen = ref(false)
const wereadReading = ref<WereadReadingPreferences>({
  windowOpen: false, available: false, theme: null, fontSizeLevel: null, fontSizeLevelCount: 0
})
const wereadReadingLoading = ref(false)
const wereadReadingBusy = ref(false)
const wereadWindowOpen = ref(false)
let offWereadState: (() => void) | null = null
let pendingFontSizeLevel: number | null = null
let fontSizeCommitTimer: number | null = null
let wereadReadingVersion = 0
let wereadReadingPoll: number | null = null

async function refreshWereadReading(silent = false): Promise<void> {
  const version = wereadReadingVersion
  if (!silent) wereadReadingLoading.value = true
  try {
    const result = await window.api.wereadReadingGet()
    if (version !== wereadReadingVersion) return
    wereadReading.value = pendingFontSizeLevel === null ? result : { ...result, fontSizeLevel: pendingFontSizeLevel }
    wereadWindowOpen.value = result.windowOpen
  } catch {
    if (version !== wereadReadingVersion) return
    wereadReading.value = { windowOpen: false, available: false, theme: null, fontSizeLevel: null, fontSizeLevelCount: 0 }
    wereadWindowOpen.value = false
  } finally {
    wereadReadingLoading.value = false
  }
}

function toggleWereadSettings(): void {
  wereadSettingsOpen.value = !wereadSettingsOpen.value
  if (wereadSettingsOpen.value) {
    void refreshWereadReading()
    wereadReadingPoll = window.setInterval(() => void refreshWereadReading(true), 2000)
  } else if (wereadReadingPoll !== null) {
    window.clearInterval(wereadReadingPoll)
    wereadReadingPoll = null
  }
}

async function setWereadReading(change: { theme: 'light' | 'dark' } | { fontSizeLevel: number }): Promise<void> {
  wereadReadingVersion += 1
  if ('fontSizeLevel' in change) {
    pendingFontSizeLevel = change.fontSizeLevel
    wereadReading.value.fontSizeLevel = change.fontSizeLevel
  }
  if (wereadReadingBusy.value) return
  wereadReadingBusy.value = true
  try {
    let next = change
    while (true) {
      const result = await window.api.wereadReadingSet(next)
      wereadReadingVersion += 1
      const pending = pendingFontSizeLevel
      wereadReading.value = pending === null ? result : { ...result, fontSizeLevel: pending }
      if (pending === null || pending === result.fontSizeLevel) {
        pendingFontSizeLevel = null
        break
      }
      if (fontSizeCommitTimer !== null) break
      next = { fontSizeLevel: pending }
    }
  } catch (error) {
    pendingFontSizeLevel = null
    flash(error instanceof Error ? error.message : '微信读书设置未生效')
    await refreshWereadReading()
  } finally {
    wereadReadingBusy.value = false
  }
}

function onFontSizeInput(event: Event): void {
  const level = Number((event.target as HTMLInputElement).value)
  wereadReadingVersion += 1
  pendingFontSizeLevel = level
  wereadReading.value.fontSizeLevel = level
  if (fontSizeCommitTimer !== null) clearTimeout(fontSizeCommitTimer)
  fontSizeCommitTimer = window.setTimeout(() => {
    fontSizeCommitTimer = null
    void setWereadReading({ fontSizeLevel: level })
  }, 250)
}

function onFontSizeChange(event: Event): void {
  if (fontSizeCommitTimer !== null) clearTimeout(fontSizeCommitTimer)
  fontSizeCommitTimer = null
  void setWereadReading({ fontSizeLevel: Number((event.target as HTMLInputElement).value) })
}

async function refreshWereadState(): Promise<void> {
  try {
    wereadLoggedIn.value = (await window.api.wereadGetState()).loggedIn
  } catch {
    /* 主进程暂不可用时保持原状态 */
  }
}

async function logoutWeread(): Promise<void> {
  await window.api.wereadLogout()
  await refreshWereadState()
}

/** 整行/名称：无论是否登录都直接进入阅读窗口；登录、退出走右侧独立按钮。 */
function onEntryClick(): void {
  if (editingName.value) return
  void openReader(isWereadUrl(settings.webUrl) ? settings.webUrl : WEREAD_URL)
}

/* ── 登录弹窗：隐藏 webview 加载微信读书网页，点出登录框后直接取二维码图片显示 ── */
interface LoginWebviewElement extends HTMLElement {
  executeJavaScript(code: string): Promise<unknown>
  reload(): void
}

interface ProbeInfo {
  stage: 'click' | 'nologin' | 'modal' | 'qr'
  /** 微信读书登录框里二维码 <img> 的 dataURL（原图，无需截图） */
  src?: string
  overlay?: string
  text?: string
}

/**
 * 在微信读书首页里：没有登录框就点右上「登录」；有就把二维码图片和状态文字带回来。
 * 注意：不要用 webview.capturePage(rect) 去截二维码——rect 是 CSS 像素，
 * 截图受 devicePixelRatio / 滚动 / 布局缩放影响会截偏（实测截到页面左上角 logo），
 * 而页面里的 <img> 本身就是一张完整的二维码原图，直接取 img.src 即可。
 */
const PROBE_SCRIPT = `
(function () {
  var modal = document.querySelector('.wr_login_modal_wrapper');
  if (!modal) {
    var links = document.querySelectorAll('a');
    var hit = null;
    for (var i = 0; i < links.length; i++) {
      if ((links[i].textContent || '').trim() === '登录') { hit = links[i]; break; }
    }
    if (hit) hit.click();
    return JSON.stringify({ stage: hit ? 'click' : 'nologin' });
  }
  var box = document.querySelector('.wr_login_modal_qr_wrapper')
    || document.querySelector('.wr_login_modal_qr_img')
    || document.querySelector('.login_qrcode_container');
  if (!box) return JSON.stringify({ stage: 'modal' });
  var img = box.querySelector('img');
  var src = img ? (img.src || '') : '';
  if (!src || src.indexOf('data:image') !== 0) return JSON.stringify({ stage: 'modal' });
  var overlay = document.querySelector('.wr_login_modal_qr_overlay_text');
  return JSON.stringify({
    stage: 'qr',
    src: src,
    overlay: overlay ? (overlay.textContent || '').trim() : '',
    text: (modal.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 160)
  });
})()
`

const loginOpen = ref(false)
const loginStatus = ref<'loading' | 'ready' | 'expired' | 'failed'>('loading')
const qrImage = ref('')
const pageHint = ref('')
const loginWebview = ref<LoginWebviewElement | null>(null)
let pollTimer: ReturnType<typeof setInterval> | null = null
let failTimer: ReturnType<typeof setTimeout> | null = null
let noLoginCount = 0

const qrTip = computed(() => {
  switch (loginStatus.value) {
    case 'ready':
      return '打开微信扫一扫'
    case 'expired':
      return '二维码已失效'
    case 'failed':
      return '未能获取二维码'
    default:
      return '正在获取二维码…'
  }
})

const qrSub = computed(() => {
  switch (loginStatus.value) {
    case 'ready':
      return pageHint.value || '扫码并在手机上确认后自动登录'
    case 'expired':
      return '点击下方「刷新二维码」重新获取'
    case 'failed':
      return '请检查网络后刷新重试'
    default:
      return '正在连接微信读书'
  }
})

function stopPolling(): void {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
  if (failTimer) clearTimeout(failTimer)
  failTimer = null
}

function onLoginDomReady(): void {
  loginStatus.value = 'loading'
  qrImage.value = ''
  pageHint.value = ''
  noLoginCount = 0
  stopPolling()
  pollTimer = setInterval(() => void probeLogin(), 1000)
  // 页面长时间拿不到二维码（网络差/结构变更）就报失败，给用户刷新入口
  failTimer = setTimeout(() => {
    if (loginOpen.value && !qrImage.value) loginStatus.value = 'failed'
  }, 15000)
  void probeLogin()
}

async function probeLogin(): Promise<void> {
  const webview = loginWebview.value
  if (!webview || !loginOpen.value) return
  let info: ProbeInfo
  try {
    info = JSON.parse(String(await webview.executeJavaScript(PROBE_SCRIPT))) as ProbeInfo
  } catch {
    return
  }
  if (info.stage === 'nologin') {
    // 页面上已经没有「登录」入口：多半已经登录成功，交给主进程的 Cookie 判定收尾
    noLoginCount += 1
    if (noLoginCount >= 3) await refreshWereadState()
    return
  }
  if (info.stage !== 'qr' || !info.src) return
  noLoginCount = 0
  qrImage.value = info.src
  const overlay = info.overlay || ''
  loginStatus.value = /失效|过期|刷新/.test(overlay) ? 'expired' : 'ready'
  const text = (info.text || '').replace('扫码登录微信读书', '').replace(overlay, '').trim()
  pageHint.value = text.length > 40 ? '' : text
}

function openLogin(): void {
  if (loginOpen.value) return
  loginOpen.value = true
  loginStatus.value = 'loading'
}

function closeLogin(): void {
  loginOpen.value = false
  stopPolling()
  qrImage.value = ''
  pageHint.value = ''
}

function refreshQr(): void {
  const webview = loginWebview.value
  if (!webview) return
  loginStatus.value = 'loading'
  qrImage.value = ''
  pageHint.value = ''
  webview.reload()
}

function onVisibilityChange(): void {
  // 面板收起后不再后台轮询微信读书；下次点「去登录」重新拉二维码
  if (document.hidden && loginOpen.value) closeLogin()
  // 从阅读窗口回到面板时，历史和微信读书登录态都要重新读一次
  if (!document.hidden) {
    refreshRecent()
    void refreshWereadState()
    void refreshWereadReading()
  }
}

/** 阅读窗口与面板共享同源存储，跨窗口变更要即时同步。 */
function onStorage(event: StorageEvent): void {
  if (event.key === HISTORY_KEY || event.key === null) refreshRecent()
}

onMounted(() => {
  refreshRecent()
  window.addEventListener('storage', onStorage)
  void refreshWereadState()
  void refreshWereadReading()
  // 渲染层热更新后主进程可能还是旧版（没有这两个接口）：等 dev 重启再接上，不在这里报错
  if (typeof window.api.wereadGetState === 'function') {
    offWereadState = window.api.onWereadState((state) => {
      wereadLoggedIn.value = state.loggedIn
      if (state.loggedIn && loginOpen.value) closeLogin()
    })
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onUnmounted(() => {
  stopPolling()
  if (wereadReadingPoll !== null) window.clearInterval(wereadReadingPoll)
  if (undoTimer) clearTimeout(undoTimer)
  if (fontSizeCommitTimer !== null) clearTimeout(fontSizeCommitTimer)
  offWereadState?.()
  window.removeEventListener('storage', onStorage)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})

</script>

<template>
  <div class="panel">
    <header class="panel-head drag">
      <img class="head-app-icon" :src="appIcon" alt="" aria-hidden="true" />
      <span class="head-label">首页</span>
      <span class="head-spacer" />
      <button class="icon-btn no-drag" type="button" title="隐藏到托盘" aria-label="隐藏到托盘" @click="hideWindow">−</button>
      <button class="icon-btn close no-drag" type="button" title="退出系统" aria-label="退出系统" @click="closeWindow">×</button>
    </header>

    <main class="web-home home-v2 no-drag">
      <div class="home-search">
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
        <button type="button" title="打开" aria-label="打开" @click="openHomeInput">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13M13 7l5 5-5 5" /></svg>
        </button>
      </div>

      <!-- 微信读书：首页唯一带状态的入口行，位于「我的站点」上方 -->
      <section class="home-sec">
        <div
          class="wx-entry"
          :class="{ 'is-editing': editingName }"
          role="button"
          tabindex="0"
          :aria-label="`${wereadName}（${wereadLoggedIn ? '已登录' : '未登录'}），点击进入`"
          @click="onEntryClick"
          @keydown.enter.self="onEntryClick"
        >
          <div class="wx-entry-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M12 6.5C10.5 5 8.5 4.5 5 4.5v13c3.5 0 5.5.5 7 2 1.5-1.5 3.5-2 7-2v-13c-3.5 0-5.5.5-7 2Z" />
              <path d="M12 6.5v13" />
            </svg>
          </div>
          <div class="wx-entry-main">
            <div class="wx-entry-name">
              <template v-if="!editingName">
                <span class="wx-entry-text">{{ wereadName }}</span>
                <button class="wx-entry-edit" type="button" title="修改名称" aria-label="修改名称" @click.stop="startRename">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4l11-11-4-4L4 16v4Z" /><path d="M13.5 6.5l4 4" /></svg>
                </button>
              </template>
              <template v-else>
                <input
                  ref="nameInput"
                  v-model="nameDraft"
                  class="wx-entry-input"
                  type="text"
                  maxlength="20"
                  aria-label="模块名称"
                  @click.stop
                  @keydown.enter.prevent="commitRename"
                  @blur="commitRename"
                />
              </template>
            </div>
            <span class="wx-pill" :class="wereadLoggedIn ? 'on' : 'off'">{{ wereadLoggedIn ? '已登录' : '未登录' }}</span>
          </div>
          <div class="wx-entry-side">
            <button class="wx-entry-open" type="button" @click.stop="onEntryClick">{{ wereadWindowOpen ? '已打开' : '打开窗口' }}</button>
            <button v-if="wereadLoggedIn" class="wx-logout" type="button" @click.stop="logoutWeread">退出</button>
            <button v-else class="wx-logout" type="button" @click.stop="openLogin">登录</button>
            <button class="wx-settings-toggle" type="button" title="微信读书阅读设置" aria-label="微信读书阅读设置" aria-controls="wx-reading-settings" :aria-expanded="wereadSettingsOpen" @click.stop="toggleWereadSettings">
              <SettingGearIcon />
            </button>
          </div>
        </div>
        <div v-if="wereadSettingsOpen" id="wx-reading-settings" class="wx-reading-settings">
          <div class="wx-reading-settings-head">阅读外观</div>
          <p v-if="wereadReadingLoading" class="wx-reading-settings-hint">正在读取微信读书设置…</p>
          <div v-else-if="!wereadReading.available" class="wx-reading-settings-empty">
            <p class="wx-reading-settings-hint">{{ wereadReading.error || (wereadWindowOpen ? '请在微信读书窗口中打开一本书。' : '微信读书窗口尚未打开。') }}</p>
            <button class="wx-open-inline" type="button" @click="onEntryClick">{{ wereadWindowOpen ? '进入阅读' : '打开窗口' }}</button>
          </div>
          <template v-else>
            <div class="wx-reading-settings-row">
              <span>阅读主题</span>
              <div class="seg" aria-label="微信读书阅读主题">
                <button :class="{ on: wereadReading.theme === 'light' }" :disabled="wereadReadingBusy" type="button" @click="setWereadReading({ theme: 'light' })">浅色</button>
                <button :class="{ on: wereadReading.theme === 'dark' }" :disabled="wereadReadingBusy" type="button" @click="setWereadReading({ theme: 'dark' })">深色</button>
              </div>
            </div>
            <div v-if="wereadReading.fontSizeLevel !== null && wereadReading.fontSizeLevelCount > 1" class="wx-reading-settings-row">
              <label for="wx-font-size">字号大小</label>
              <input id="wx-font-size" type="range" min="1" :max="wereadReading.fontSizeLevelCount" step="1" :value="wereadReading.fontSizeLevel" @input="onFontSizeInput" @change="onFontSizeChange" />
              <span class="wx-reading-settings-value">{{ wereadReading.fontSizeLevel }}/{{ wereadReading.fontSizeLevelCount }}</span>
            </div>
          </template>
        </div>
      </section>

      <section class="home-sec">
        <div class="home-sec-head">
          <h3 class="home-sec-title">我的站点</h3>
          <div class="home-sec-acts">
            <button class="home-sec-act" type="button" @click="editingSites = !editingSites">
              {{ editingSites ? '完成' : '管理' }}
            </button>
            <button class="home-sec-act" type="button" title="添加站点" aria-label="添加站点" @click="openAddDialog">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            </button>
          </div>
        </div>
        <div v-if="!mySites.length" class="home-empty">还没有常用站点，点右上角 ＋ 添加</div>
        <div v-else class="home-site-grid">
          <button
            v-for="(site, index) in mySites"
            :key="`${site.url}-${index}`"
            class="home-site-chip mine"
            type="button"
            :aria-label="editingSites ? `编辑 ${site.name}` : `打开 ${site.name}`"
            @click="editingSites ? openEditDialog(index) : openReader(site.url)"
          >
            {{ site.name }}
            <span v-if="editingSites"> · 编辑</span>
          </button>
        </div>
      </section>

      <section v-if="settings.showHistory" class="home-sec">
        <div class="home-sec-head">
          <h3 class="home-sec-title">继续阅读</h3>
          <div class="home-sec-acts">
            <button v-if="recentEntries.length" class="home-sec-act" type="button" @click="editingRecent = !editingRecent">
              {{ editingRecent ? '完成' : '编辑' }}
            </button>
          </div>
        </div>
        <div v-if="!recentEntries.length" class="home-empty">还没有阅读记录，从上方打开一个网址即可开始</div>
        <div v-else class="recent-list">
          <div v-for="item in recentEntries.slice(0, 10)" :key="item.url" class="recent-row">
            <div class="recent-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M12 6.5C10.5 5 8.5 4.5 5 4.5v13c3.5 0 5.5.5 7 2 1.5-1.5 3.5-2 7-2v-13c-3.5 0-5.5.5-7 2Z" />
                <path d="M12 6.5v13" />
              </svg>
            </div>
            <div class="recent-main">
              <input
                v-if="recentEditingUrl === item.url"
                v-model="recentDraftName"
                class="recent-rename"
                type="text"
                maxlength="40"
                :aria-label="`重命名 ${item.name}`"
                @keydown.enter.prevent="commitRecentRename"
                @keydown.esc.prevent="recentEditingUrl = null"
                @blur="commitRecentRename"
              />
              <template v-else>
                <div class="recent-title">{{ item.name }}</div>
                <div class="recent-sub" :title="item.url">{{ formatHistoryTime(item.time) }} · {{ item.url }}</div>
              </template>
            </div>
            <template v-if="editingRecent">
              <button class="recent-act" type="button" title="改名" aria-label="改名" @click="startRecentRename(item)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4l11-11-4-4L4 16v4Z" /><path d="M13.5 6.5l4 4" /></svg>
              </button>
              <button class="recent-act danger" type="button" title="删除" aria-label="删除" @click="removeRecent(item.url)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 4h4M7 7l1 13h8l1-13" /></svg>
              </button>
            </template>
            <button v-else class="recent-go" type="button" @click="openReader(item.url)">
              打开
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
            </button>
          </div>
        </div>
      </section>
    </main>

    <div v-if="undoAction" class="toast undo-toast show">已删除 <button class="home-sec-act" type="button" @click="undoRemove">撤销</button></div>

    <!-- 添加或编辑站点弹窗：名称 + 网址，网址填好后自动搜索站点标题 -->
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
          <button v-if="editingSiteIndex !== null" class="site-dialog-cancel" type="button" @click="deleteEditingSite">删除站点</button>
          <button class="site-dialog-cancel" type="button" @click="closeAddDialog">取消</button>
          <button
            class="site-dialog-ok"
            type="button"
            :disabled="!toSiteUrl(formUrl)"
            @click="confirmAddSite"
          >
            {{ editingSiteIndex === null ? '添加' : '保存' }}
          </button>
        </div>
      </div>
    </section>

    <!-- 微信读书扫码登录：隐藏 webview 铺在卡片底下（被白色内容层完全盖住），
         它加载微信读书网页并保持在线轮询扫码状态，我们只把二维码区域截出来显示 -->
    <div class="dialog-mask" :class="{ show: loginOpen, 'no-drag': loginOpen }" @click="closeLogin" />
    <section class="site-dialog wx-dialog" :class="{ show: loginOpen, 'no-drag': loginOpen }" :aria-hidden="!loginOpen">
      <div class="wx-dialog-box">
        <webview v-if="loginOpen" ref="loginWebview" class="wx-login-webview" :src="WEREAD_URL" @dom-ready="onLoginDomReady" />
        <div class="wx-dialog-content">
          <div class="wx-dialog-head">
            <div class="wx-dialog-title">{{ wereadName }}登录<span>扫码后自动关闭</span></div>
            <button class="wx-dialog-close" type="button" aria-label="关闭" @click="closeLogin">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
          <div class="wx-qr" :class="{ 'is-loading': !qrImage }">
            <img v-if="qrImage" :src="qrImage" alt="微信读书登录二维码" />
            <svg v-else class="wx-qr-spin" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
          </div>
          <div class="wx-qr-tip">{{ qrTip }}</div>
          <div class="wx-qr-sub">{{ qrSub }}</div>
          <div class="wx-dialog-actions">
            <button class="wx-dialog-btn accent" type="button" @click="refreshQr">刷新二维码</button>
            <button class="wx-dialog-btn" type="button" @click="closeLogin">取消</button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
