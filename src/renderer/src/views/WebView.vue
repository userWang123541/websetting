<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import ResizeEdges from '../components/ResizeEdges.vue'
import WindowChrome from '../components/WindowChrome.vue'
import { flash, settings, updateSettings } from '../store'
import { MOBILE_UA } from '../shared'
import type { WindowCommand } from '../shared'

interface WebviewElement extends HTMLElement {
  goBack(): void
  goForward(): void
  reload(): void
  loadURL(url: string): void
  getURL(): string
  setZoomFactor(factor: number): void
  canGoBack(): boolean
  executeJavaScript(code: string): Promise<unknown>
  capturePage(): Promise<{ getSize(): { width: number; height: number }; toDataURL(): string }>
}

interface LoadFailEvent extends Event {
  errorCode: number
  errorDescription: string
  validatedURL: string
  isMainFrame: boolean
}

// 参考实现（原版 web.vue）对网页只做透明相关处理，绝不改动布局、定位或偏移
const WEB_FADE_ON = `
(function () {
  var fade = __FADE__;
  document.documentElement.style.opacity = fade < 1 ? String(fade) : '';
  return 1;
})()
`

const WEB_FADE_OFF = `
(function () {
  document.documentElement.style.opacity = '';
  return 1;
})()
`

// 隐藏网页自身滚动条（右侧滑动条），不改网页布局
const WEB_HIDE_SCROLLBAR = `
(function () {
  var id = '__thief_hide_scrollbar';
  var style = document.getElementById(id);
  if (!style) {
    style = document.createElement('style');
    style.id = id;
    (document.head || document.documentElement).appendChild(style);
  }
  style.textContent = '::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}*{scrollbar-width:none!important;-ms-overflow-style:none!important}';
  return 1;
})()
`

/**
 * 自动播放：在网页里用 requestAnimationFrame 匀速滚动。
 * 微信读书等站点可能滚动 document，也可能滚动内部容器；这里优先找视口内
 * 可滚动区域最大的那个容器，找不到再退回 document.scrollingElement。
 * 只改 scrollTop，不改网页布局；到页面底部或被站点钳住时自行停止。
 */
const AUTO_SCROLL_SCRIPT = `
(function (cmd) {
  var S = window.__thiefAutoScroll;
  if (!S) {
    S = window.__thiefAutoScroll = {
      running: false,
      speedPx: 24,
      raf: 0,
      last: 0,
      scroller: null,
      pending: 0,
      stuck: 0,
      find: function () {
        var best = null;
        var bestArea = 0;
        var vh = window.innerHeight || 800;
        var all = document.querySelectorAll('body *');
        for (var i = 0; i < all.length && i < 1500; i++) {
          var el = all[i];
          var st = window.getComputedStyle(el);
          if (st.overflowY !== 'auto' && st.overflowY !== 'scroll') continue;
          var max = el.scrollHeight - el.clientHeight;
          if (max < 30 || el.clientHeight < 60) continue;
          var r = el.getBoundingClientRect();
          if (r.bottom < 0 || r.top > vh) continue;
          var area = max * Math.min(el.clientHeight, vh);
          if (area > bestArea) { best = el; bestArea = area; }
        }
        return best || document.scrollingElement || document.documentElement;
      },
      step: function (ts) {
        if (!S.running) return;
        if (!S.last) S.last = ts;
        var dt = Math.min(100, ts - S.last) / 1000;
        S.last = ts;
        if (!S.scroller || !S.scroller.isConnected) {
          S.scroller = S.find();
          S.pending = 0;
          S.stuck = 0;
        }
        var el = S.scroller;
        var max = el.scrollHeight - el.clientHeight;
        var before = el.scrollTop;
        if (max <= 0 || before >= max - 1) {
          S.running = false;
          S.raf = 0;
          return;
        }
        // 慢速时每帧位移不足 1px，浏览器读回 scrollTop 会把小数吞掉，
        // 误判成「滚不动」而自停。先把位移攒起来，够 1px 再真正滚。
        S.pending += S.speedPx * dt;
        if (S.pending < 1) {
          S.raf = requestAnimationFrame(S.step);
          return;
        }
        var stepPx = Math.floor(S.pending);
        el.scrollTop = before + stepPx;
        if (el.scrollTop > before + 0.05) {
          S.pending -= stepPx;
          S.stuck = 0;
        } else {
          S.pending = 0;
          S.stuck += 1;
        }
        if (S.stuck >= 5) {
          S.running = false;
          S.raf = 0;
          return;
        }
        S.raf = requestAnimationFrame(S.step);
      }
    };
  }
  switch (cmd.type) {
    case 'start':
      S.speedPx = cmd.speedPx;
      S.scroller = S.find();
      S.pending = 0;
      S.stuck = 0;
      if (!S.running) {
        S.running = true;
        S.last = 0;
        S.raf = requestAnimationFrame(S.step);
      }
      break;
    case 'stop':
      S.running = false;
      if (S.raf) cancelAnimationFrame(S.raf);
      S.raf = 0;
      S.last = 0;
      break;
    case 'speed':
      S.speedPx = cmd.speedPx;
      break;
    case 'status':
      return { present: true, running: !!S.running };
  }
  return S.running ? 1 : 0;
})(__CMD__)
`

/** 行高测不到时的兜底值（CSS px），避免速度算成 0。 */
const AUTO_SCROLL_FALLBACK_LINE = 24
const AUTO_SCROLL_POLL_MS = 1200

interface AutoScrollStatus {
  present: boolean
  running: boolean
}

const webview = ref<WebviewElement | null>(null)
const addressInput = ref<HTMLInputElement | null>(null)
const address = ref(settings.webUrl || settings.homeUrl)
const loading = ref(false)
const loadError = ref('')
const disguised = ref(false)
const toolbarVisible = ref(true)
const compact = ref(false)

const userAgent = computed(() => (settings.userAgent === 'mobile' ? MOBILE_UA : ''))
// 沉浸模式或窄窗口时，工具条启动即收起
const autoHide = computed(() => settings.immersive || compact.value)

function onResize(): void {
  compact.value = window.innerWidth < 560
  // 窗口尺寸变化会改变可视行数，停稳后重新吸附一行
  scheduleLineSnap(500)
  // 自动播放的行高随排版变化，停稳后重新换算速度
  if (settings.autoScroll) window.setTimeout(() => void refreshAutoScrollSpeed(), 300)
}

/** 纯点击切换，不依赖鼠标悬停。 */
function toggleToolbar(): void {
  toolbarVisible.value = !toolbarVisible.value
  flash(toolbarVisible.value ? '工具条已展开' : '工具条已收起')
  scheduleLineSnap(450)
}

function toggleImmersive(): void {
  const next = !settings.immersive
  updateSettings({ immersive: next })
  flash(next ? '沉浸模式：点侧边小把手展开工具条' : '已退出沉浸模式')
}

watch(autoHide, (value) => {
  toolbarVisible.value = !value
  scheduleLineSnap(450)
})

interface DragState {
  pointerId: number
  startX: number
  startY: number
  lastX: number
  lastY: number
  moved: boolean
}
let dragState: DragState | null = null
let suppressClick = false

function onHandlePointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  // 先清掉上一段可能残留的拖动：否则旧的 moved 会让下一次点击被当成「拖动后点击」吞掉
  dragState = null
  suppressClick = false
  const el = event.currentTarget as HTMLElement
  // 展开态也要抓指针：按钮只有 34x22，拖动过窗口后指针很容易偏出按钮，
  // 不捕获的话 pointerup/click 会落到下面的标题栏，收起点击直接丢失
  try {
    el.setPointerCapture(event.pointerId)
  } catch {
    /* 合成事件或不支持指针捕获时忽略 */
  }
  // 工具条展开时收起按钮只负责点击；此时窗口可直接拖工具条，不再用按钮拖动
  if (toolbarVisible.value) return
  // 用屏幕绝对坐标，不用 clientX/Y：窗口移动后视口原点跟着走，clientX 会反向漂移导致抖动
  dragState = {
    pointerId: event.pointerId,
    startX: event.screenX,
    startY: event.screenY,
    lastX: event.screenX,
    lastY: event.screenY,
    moved: false
  }
}

function onHandlePointerMove(event: PointerEvent): void {
  if (!dragState || dragState.pointerId !== event.pointerId) return
  if (
    Math.abs(event.screenX - dragState.startX) > 10 ||
    Math.abs(event.screenY - dragState.startY) > 10
  ) {
    dragState.moved = true
  }
  if (dragState.moved) {
    const dx = event.screenX - dragState.lastX
    const dy = event.screenY - dragState.lastY
    if (dx || dy) window.api.moveWindowBy(dx, dy)
  }
  dragState.lastX = event.screenX
  dragState.lastY = event.screenY
}

function releaseHandle(event: PointerEvent): void {
  // 展开态没有 dragState，但 pointerdown 同样抓了指针，这里也要释放
  if (dragState && dragState.pointerId === event.pointerId) dragState = null
  const el = event.currentTarget as HTMLElement
  try {
    if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId)
  } catch {
    /* ignore */
  }
}

function onHandlePointerUp(event: PointerEvent): void {
  // 只有拖动过才吞掉随后的 click，纯点击交给 @click 处理
  if (dragState?.moved) suppressClick = true
  releaseHandle(event)
}

function onHandlePointerCancel(event: PointerEvent): void {
  // 取消时同样标记，避免误触发展开/收起
  if (dragState?.moved) suppressClick = true
  releaseHandle(event)
}

function onHandleClick(): void {
  if (suppressClick) {
    suppressClick = false
    return
  }
  toggleToolbar()
}

function normalize(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return settings.homeUrl
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

function pushHistory(url: string): void {
  if (!url || /^(about:|file:|devtools:)/i.test(url)) return
  const list = [url, ...settings.history.filter((item) => item !== url)].slice(0, 20)
  updateSettings({ history: list })
}

function navigateTo(rawUrl: string): void {
  const url = normalize(rawUrl)
  address.value = url
  loadError.value = ''
  updateSettings({ webUrl: url })
  try {
    webview.value?.loadURL(url)
  } catch {
    /* src 属性变化也会触发导航 */
  }
}

function navigate(): void {
  navigateTo(address.value)
}

function goHome(): void {
  navigateTo(settings.homeUrl)
}

function goBack(): void {
  try {
    webview.value?.goBack()
  } catch {
    /* ignore */
  }
}

function goForward(): void {
  try {
    webview.value?.goForward()
  } catch {
    /* ignore */
  }
}

function reload(): void {
  loadError.value = ''
  webview.value?.reload()
}

function applyZoom(): void {
  try {
    webview.value?.setZoomFactor(settings.webZoom)
  } catch {
    /* ignore */
  }
}

function onZoomInput(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  updateSettings({ webZoom: Math.min(5, Math.max(0.1, value)) })
  applyZoom()
  scheduleLineSnap(400)
}

/** 数值输入不设人为下限，只要求大于 0（渲染引擎不接受 0 或负数）。 */
function onZoomValue(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value) || value <= 0) return
  updateSettings({ webZoom: value })
  applyZoom()
  scheduleLineSnap(400)
}

/**
 * 小条模式整行显示：找出视口里最靠上的一行文字，把它的顶边贴到视口顶部。
 * 只调 scrollTo，绝不改窗口大小/位置，也不注入样式改网页布局。
 * scrollDelta 为 null 时只测量；传入数字时先在网页里滚动该距离再测量。
 */
const LINE_SCRIPT = `
(function (scrollDelta) {
  var vh = window.innerHeight;
  var vw = window.innerWidth;
  if (!vh || !vw) return null;

  function lineFromRects(node, y) {
    try {
      var range = document.createRange();
      range.selectNodeContents(node);
      var rects = range.getClientRects();
      var best = null;
      for (var i = 0; i < rects.length; i++) {
        var r = rects[i];
        if (r.height < 6 || r.width < 2) continue;
        var d = Math.abs((r.top + r.bottom) / 2 - y);
        if (!best || d < best.d) best = { top: r.top, height: r.height, d: d };
      }
      return best ? { top: best.top, height: best.height } : null;
    } catch (e) {
      return null;
    }
  }

  function labelOf(node) {
    try {
      var p = node.parentElement;
      var cls = p ? String(p.className || '').replace(/\\s+/g, '.').slice(0, 26) : '';
      var txt = String(node.nodeValue || '').replace(/\\s+/g, ' ').trim().slice(0, 14);
      return txt + '@' + cls;
    } catch (e) {
      return '';
    }
  }

  // 在元素内部找可见文本行：阅读器常用透明蒙层接管点击，caret 会命中蒙层而拿不到文字
  function textLineIn(el, y) {
    try {
      var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      var visited = 0;
      var best = null;
      var bestNode = null;
      while (visited < 80) {
        var node = walker.nextNode();
        if (!node) break;
        visited++;
        if (!node.nodeValue || !node.nodeValue.trim()) continue;
        var line = lineFromRects(node, y);
        if (line) {
          var d = Math.abs(line.top + line.height / 2 - y);
          if (!best || d < best.d) {
            best = { top: line.top, height: line.height, d: d };
            bestNode = node;
          }
        }
      }
      return best
        ? { top: best.top, height: best.height, label: bestNode ? labelOf(bestNode) : '' }
        : null;
    } catch (e) {
      return null;
    }
  }

  function lineAt(x, y) {
    try {
      var caret = null;
      if (document.caretRangeFromPoint) {
        caret = document.caretRangeFromPoint(x, y);
      } else if (document.caretPositionFromPoint) {
        var pos = document.caretPositionFromPoint(x, y);
        if (pos) {
          caret = document.createRange();
          caret.setStart(pos.offsetNode, pos.offset);
          caret.collapse(true);
        }
      }
      var node = caret && caret.startContainer;
      if (node && node.nodeType === 3) {
        var line = lineFromRects(node, y);
        if (line) {
          line.label = labelOf(node);
          return line;
        }
      }
    } catch (e) {
      /* ignore */
    }
    try {
      var stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
      for (var i = 0; i < stack.length && i < 8; i++) {
        var host = stack[i];
        if (!host || host.nodeType !== 1) continue;
        if (host === document.body || host === document.documentElement) continue;
        var found = textLineIn(host, y);
        if (found) return found;
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  function collect() {
    var lines = [];
    var seen = {};
    function push(top, height, label) {
      if (height < 6) return;
      var key = Math.round(top) + ':' + Math.round(height);
      if (seen[key]) return;
      seen[key] = 1;
      lines.push({ top: top, bottom: top + height, height: height, label: label || '' });
    }
    // 竖直方向网格采样，横向取多点提高命中率
    var step = Math.max(6, Math.min(12, vh / 8));
    var xs = [0.5, 0.25, 0.75];
    for (var y = step / 2; y < vh; y += step) {
      for (var xi = 0; xi < xs.length; xi++) {
        var line = lineAt(Math.round(vw * xs[xi]), Math.round(y));
        if (line) { push(line.top, line.height, line.label); break; }
      }
    }
    // 兜底：扫一遍可见文本节点
    if (!lines.length) {
      var walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
      var seenNodes = 0;
      while (seenNodes < 600) {
        var node = walker.nextNode();
        if (!node) break;
        seenNodes++;
        if (!node.nodeValue || !node.nodeValue.trim() || !node.parentElement) continue;
        var box = node.parentElement.getBoundingClientRect();
        if (box.bottom < 0 || box.top > vh) continue;
        var range = document.createRange();
        range.selectNodeContents(node);
        var rects = range.getClientRects();
        for (var i = 0; i < rects.length; i++) {
          var r = rects[i];
          if (r.width < 2 || r.bottom < 0 || r.top > vh) continue;
          push(r.top, r.height, labelOf(node));
        }
      }
    }
    return lines;
  }

  function debugInfo() {
    var out = 'href=' + String(location.href).slice(0, 80);
    out += ' vw=' + vw + ' vh=' + vh + ' y=' + Math.round(window.scrollY || 0);
    try { out += ' text=' + String((document.body && document.body.innerText) || '').length; } catch (e) {}
    try {
      var c = document.caretRangeFromPoint ? document.caretRangeFromPoint(Math.round(vw / 2), Math.round(vh / 2)) : null;
      var n = c && c.startContainer;
      out += ' caret=' + (n ? (n.nodeType === 3 ? 'text' : (n.nodeName || '?')) : 'null');
    } catch (e) {
      out += ' caret=err';
    }
    try {
      var st = document.elementsFromPoint ? document.elementsFromPoint(Math.round(vw / 2), Math.round(vh / 2)) : [];
      for (var i = 0; i < st.length && i < 4; i++) {
        out += ' |' + st[i].tagName + '.' + String(st[i].className || '').replace(/\\s+/g, '.').slice(0, 30);
      }
    } catch (e) {
      /* ignore */
    }
    return out;
  }

  if (scrollDelta !== null && Math.abs(scrollDelta) > 0.5) {
    window.scrollTo({
      top: Math.max(0, (window.scrollY || 0) + scrollDelta),
      behavior: 'instant'
    });
  }

  var lines = collect();
  // 目标 = 最靠上的可见行（贴顶后不会继续追着中线滚）
  var first = null;
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i];
    if (l.bottom > 0.5 && (!first || l.top < first.top)) first = l;
  }
  if (!first) {
    return {
      lineHeight: 0,
      lineTop: 0,
      viewport: vh,
      scrollY: window.scrollY || 0,
      debug: debugInfo()
    };
  }
  return {
    lineHeight: first.height,
    lineTop: first.top,
    viewport: vh,
    scrollY: window.scrollY || 0,
    label: first.label || ''
  };
})(__DELTA__)
`

const LINE_SNAP_POLL_MS = 350
/** 可视高度超过约 2.2 行就视为普通窗口，交回正常浏览 */
const LINE_SNAP_MAX_RATIO = 2.2
/** 窗口本身很矮（DIP）时也算小条（兼容网页自带顶栏占位的站点） */
const LINE_SNAP_MAX_HEIGHT = 160

interface LineInfo {
  lineHeight: number
  lineTop: number
  viewport: number
  scrollY: number
  /** 取不到行时带回的诊断信息 */
  debug?: string
  /** 命中的文字节点摘要（诊断用） */
  label?: string
}

let lineSnapPoll: number | null = null
let lineSnapTimer: number | null = null
let lineSnapBusy = false
let lineSnapLastScrollY = Number.NaN
/** 上一次按像素对齐时的 scrollY（避免同一位置反复截屏） */
let lineSnapPixelY = Number.NaN
let lineSnapFailStreak = 0
let lineSnapNoteAt = 0
let lineSnapNote = ''

/** 诊断日志（写入 trace.log）：1 秒内最多一条，关键动作立即记。 */
function noteLineSnap(message: string, force = false): void {
  const now = Date.now()
  if (!force && message === lineSnapNote && now - lineSnapNoteAt < 15000) return
  if (!force && now - lineSnapNoteAt < 800) return
  lineSnapNoteAt = now
  lineSnapNote = message
  window.api.debugLog(`[linesnap] ${message}`)
}

async function measureLine(el: WebviewElement, delta: number | null): Promise<LineInfo | null> {
  const arg = delta === null ? 'null' : delta.toFixed(2)
  try {
    return (await el.executeJavaScript(LINE_SCRIPT.replace('__DELTA__', arg))) as LineInfo | null
  } catch (err) {
    noteLineSnap(`measure=err ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

interface PixelLine {
  /** 需要向下滚动的 CSS px（正数向下） */
  delta: number
  /** 估算的行高（CSS px） */
  lineHeight: number
  /** 诊断：文字块数量 */
  bands: number
  /** 诊断：贴顶目标在图片里的像素位置 */
  topPx: number
  /** 诊断：图片像素高度 */
  imgHeight: number
}

/**
 * Canvas 渲染的页面（如微信读书部分书籍）DOM 里没有文字节点，只能截屏按像素找行：
 * 把无墨迹的像素行当行间距，切出每行文字块的上下边界，再换算成 CSS 像素去滚动。
 */
async function measureLineByPixels(el: WebviewElement, viewportCss: number): Promise<PixelLine | null> {
  let image: { getSize(): { width: number; height: number }; toDataURL(): string }
  try {
    image = await el.capturePage()
  } catch {
    return null
  }
  const size = image.getSize()
  if (!size.width || !size.height) return null
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  try {
    const bitmap = new Image()
    await new Promise<void>((resolve, reject) => {
      bitmap.onload = () => resolve()
      bitmap.onerror = () => reject(new Error('decode'))
      bitmap.src = image.toDataURL()
    })
    ctx.drawImage(bitmap, 0, 0)
  } catch {
    return null
  }
  const w = size.width
  const h = size.height
  const data = ctx.getImageData(0, 0, w, h).data
  // 背景色取全图出现最多的颜色（文字只占少数像素）
  const counts = new Map<number, number>()
  for (let i = 0; i < data.length; i += 4) {
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  let bgKey = 0
  let bgCount = -1
  counts.forEach((count, key) => {
    if (count > bgCount) {
      bgCount = count
      bgKey = key
    }
  })
  const bgR = ((bgKey >> 10) & 31) << 3
  const bgG = ((bgKey >> 5) & 31) << 3
  const bgB = (bgKey & 31) << 3
  // 每行是否“有墨迹”（跳过左右边缘：右侧滚动条、左侧留白）
  const xFrom = 2
  const xTo = Math.max(xFrom + 1, w - 20)
  const inked: boolean[] = new Array(h)
  for (let y = 0; y < h; y++) {
    let n = 0
    const row = y * w * 4
    for (let x = xFrom; x < xTo; x++) {
      const i = row + x * 4
      if (data[i + 3] < 128) continue
      if (
        Math.abs(data[i] - bgR) > 32 ||
        Math.abs(data[i + 1] - bgG) > 32 ||
        Math.abs(data[i + 2] - bgB) > 32
      ) {
        n++
        if (n > 6) break
      }
    }
    inked[y] = n > 6
  }
  // 合并成文字块
  const bands: Array<{ top: number; bottom: number }> = []
  let start = -1
  for (let y = 0; y <= h; y++) {
    const on = y < h && inked[y]
    if (on && start < 0) start = y
    if (!on && start >= 0) {
      bands.push({ top: start, bottom: y })
      start = -1
    }
  }
  if (!bands.length) return null
  // 用不贴边的文字块估算正常行高（排除图片、分隔线）
  const inner = bands
    .filter((b) => b.top > 1 && b.bottom < h - 1)
    .map((b) => b.bottom - b.top)
    .sort((a, b) => a - b)
  const typical = inner.length ? inner[Math.floor(inner.length / 2)] : 0
  if (typical < 6) return null
  const cssPerPx = viewportCss / h
  const top = bands[0]
  const topHeight = top.bottom - top.top
  if (top.top > 1) {
    // 顶部有留白，把第一块贴到顶
    return {
      delta: top.top * cssPerPx,
      lineHeight: topHeight * cssPerPx,
      bands: bands.length,
      topPx: top.top,
      imgHeight: h
    }
  }
  if (topHeight < typical * 0.65) {
    // 顶部这一行被切掉一半，改把下一整行贴到顶
    const next = bands.find(
      (b) => b.top > 1 && b.bottom < h - 1 && b.bottom - b.top >= typical * 0.65
    )
    return next
      ? {
          delta: next.top * cssPerPx,
          lineHeight: typical * cssPerPx,
          bands: bands.length,
          topPx: next.top,
          imgHeight: h
        }
      : null
  }
  // 顶部已经是一整行
  return { delta: 0, lineHeight: topHeight * cssPerPx, bands: bands.length, topPx: 0, imgHeight: h }
}

async function runLineSnap(): Promise<void> {
  if (lineSnapBusy) return
  // 自动播放期间交给网页匀速滚动，整行吸附会抢滚动位置
  if (settings.autoScroll) return
  if (!settings.lineSnap) return
  if (document.visibilityState !== 'visible') {
    noteLineSnap(`skip: visibility=${document.visibilityState}`)
    return
  }
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return
  lineSnapBusy = true
  try {
    const first = await measureLine(el, null)
    if (!first) {
      noteLineSnap('measure=null')
      return
    }
    if (!Number.isFinite(first.viewport) || first.viewport <= 0) return
    const domLine = Number.isFinite(first.lineHeight) && first.lineHeight > 0
    // 正在滚动时先不动，等停下来再对齐，避免和滚轮抢滚动位置
    if (Number.isFinite(lineSnapLastScrollY) && Math.abs(first.scrollY - lineSnapLastScrollY) > 0.5) {
      lineSnapLastScrollY = first.scrollY
      return
    }
    lineSnapLastScrollY = first.scrollY

    if (!domLine) {
      // Canvas 渲染的页面（如微信读书部分书籍）：DOM 里没有文字节点，改用截屏找行
      if (window.innerHeight > LINE_SNAP_MAX_HEIGHT) return
      if (lineSnapPixelY === first.scrollY) return
      const px = await measureLineByPixels(el, first.viewport)
      if (!px || !Number.isFinite(px.delta)) {
        noteLineSnap(`pixel=null ${first.debug || ''}`)
        return
      }
      if (px.delta < 1.2) {
        lineSnapPixelY = first.scrollY
        noteLineSnap(`pixel ok line=${px.lineHeight.toFixed(1)} bands=${px.bands} top=${px.topPx}`)
        return
      }
      const moved = await measureLine(el, px.delta)
      if (moved && Math.abs(moved.scrollY - first.scrollY) > 0.5) {
        lineSnapPixelY = moved.scrollY
        lineSnapLastScrollY = moved.scrollY
        noteLineSnap(
          `pixel scroll ${first.scrollY.toFixed(1)} -> ${moved.scrollY.toFixed(1)} d=${px.delta.toFixed(1)} line=${px.lineHeight.toFixed(1)} bands=${px.bands} top=${px.topPx}/${px.imgHeight}`,
          true
        )
      } else {
        lineSnapPixelY = first.scrollY
        noteLineSnap('pixel scroll blocked', true)
      }
      return
    }
    // 小条形态：窗口本身很矮（兼容网页自带顶栏占位的站点），或可视高度不超过约 2.2 行
    const stripMode =
      window.innerHeight <= LINE_SNAP_MAX_HEIGHT ||
      first.viewport <= first.lineHeight * LINE_SNAP_MAX_RATIO
    if (!stripMode) {
      noteLineSnap(
        `gate: vh=${first.viewport.toFixed(1)} line=${first.lineHeight.toFixed(1)} win=${window.innerHeight}`
      )
      lineSnapFailStreak = 0
      return
    }
    noteLineSnap(
      `m vh=${first.viewport.toFixed(1)} line=${first.lineHeight.toFixed(1)} top=${first.lineTop.toFixed(1)} y=${first.scrollY.toFixed(1)} win=${window.innerHeight} say="${first.label || ''}"`
    )

    // 把最靠上的文字行顶边贴到视口顶部（只滚网页，不动窗口大小/位置）
    if (Math.abs(first.lineTop) > 0.75) {
      const applied = await measureLine(el, first.lineTop)
      if (!applied) return
      if (Math.abs(applied.scrollY - first.scrollY) < 0.5) {
        // 滚不动一般是到了文档尽头（滚动被钳制），不算失败，下次继续尝试对齐
        lineSnapFailStreak += 1
        noteLineSnap(`scroll blocked x${lineSnapFailStreak}`, true)
      } else {
        lineSnapFailStreak = 0
        lineSnapLastScrollY = applied.scrollY
        noteLineSnap(`scroll ${first.scrollY.toFixed(1)} -> ${applied.scrollY.toFixed(1)}`, true)
      }
    } else {
      lineSnapFailStreak = 0
    }
  } finally {
    lineSnapBusy = false
  }
}

function scheduleLineSnap(delay = 250): void {
  if (settings.autoScroll || !settings.lineSnap) return
  if (lineSnapTimer !== null) window.clearTimeout(lineSnapTimer)
  lineSnapTimer = window.setTimeout(() => {
    lineSnapTimer = null
    void runLineSnap()
  }, delay)
}

function startLineSnapPolling(): void {
  if (lineSnapPoll !== null) return
  lineSnapPoll = window.setInterval(() => void runLineSnap(), LINE_SNAP_POLL_MS)
}

function stopLineSnapPolling(): void {
  if (lineSnapPoll !== null) {
    window.clearInterval(lineSnapPoll)
    lineSnapPoll = null
  }
  if (lineSnapTimer !== null) {
    window.clearTimeout(lineSnapTimer)
    lineSnapTimer = null
  }
}

let autoScrollLineHeight = AUTO_SCROLL_FALLBACK_LINE
let autoScrollPoll: number | null = null
let autoScrollBusy = false
let autoScrollPaused = false

async function sendAutoScroll(cmd: Record<string, unknown>): Promise<AutoScrollStatus | null> {
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return null
  const code = AUTO_SCROLL_SCRIPT.replace('__CMD__', JSON.stringify(cmd))
  try {
    const result = await el.executeJavaScript(code)
    if (result && typeof result === 'object') return result as AutoScrollStatus
    return null
  } catch {
    return null
  }
}

/** 行/秒要换算成像素/秒：优先量 DOM 文本行，Canvas 页面改用截屏找行。 */
async function refreshAutoScrollSpeed(): Promise<void> {
  const el = webview.value
  if (!el) return
  try {
    const dom = await measureLine(el, null)
    if (dom && Number.isFinite(dom.lineHeight) && dom.lineHeight > 6) {
      autoScrollLineHeight = dom.lineHeight
    } else {
      const px = await measureLineByPixels(el, dom?.viewport || window.innerHeight || 600)
      if (px && Number.isFinite(px.lineHeight) && px.lineHeight > 6) {
        autoScrollLineHeight = px.lineHeight
      }
    }
  } catch {
    /* 页面未就绪时用兜底行高 */
  }
  await sendAutoScroll({ type: 'speed', speedPx: settings.autoScrollSpeed * autoScrollLineHeight })
}

async function startAutoScroll(): Promise<void> {
  if (autoScrollBusy || autoScrollPaused || !settings.autoScroll) return
  autoScrollBusy = true
  try {
    await refreshAutoScrollSpeed()
    await sendAutoScroll({
      type: 'start',
      speedPx: settings.autoScrollSpeed * autoScrollLineHeight
    })
  } finally {
    autoScrollBusy = false
  }
}

function stopAutoScroll(): void {
  void sendAutoScroll({ type: 'stop' })
}

/** 网页脚本到底/被钳住后会自行停下，这里把开关同步回设置。 */
function checkAutoScroll(): void {
  if (autoScrollBusy || autoScrollPaused || !settings.autoScroll) return
  void sendAutoScroll({ type: 'status' }).then((state) => {
    if (!state?.present || state.running) return
    if (!settings.autoScroll || autoScrollPaused) return
    void updateSettings({ autoScroll: false })
  })
}

function startAutoScrollPolling(): void {
  if (autoScrollPoll !== null) return
  autoScrollPoll = window.setInterval(checkAutoScroll, AUTO_SCROLL_POLL_MS)
}

function stopAutoScrollPolling(): void {
  if (autoScrollPoll !== null) {
    window.clearInterval(autoScrollPoll)
    autoScrollPoll = null
  }
}

/** 即时反馈不写盘，持久化交给 updateSettings。 */
function onOpacityInput(event: Event): void {
  const value = Math.min(1, Math.max(0.2, Number((event.target as HTMLInputElement).value)))
  window.api.setOpacity(value)
  updateSettings({ opacity: value })
}

function onUaChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value === 'mobile' ? 'mobile' : 'desktop'
  updateSettings({ userAgent: value })
  flash(value === 'mobile' ? '已切换为移动版 UA' : '已切换为桌面版 UA')
}

function onBookmarkSelect(event: Event): void {
  const select = event.target as HTMLSelectElement
  if (select.value) navigateTo(select.value)
  select.value = ''
}

function onNavigated(): void {
  const url = webview.value?.getURL?.()
  if (!url) return
  address.value = url
  pushHistory(url)
}

function onStartLoading(): void {
  loading.value = true
  loadError.value = ''
}

function onStopLoading(): void {
  loading.value = false
  scheduleLineSnap(300)
}

function onLoadFail(event: LoadFailEvent): void {
  // -3 = ERR_ABORTED：主动改地址或取消加载，不算错误
  if (event.isMainFrame === false || event.errorCode === -3) return
  loadError.value = `${event.errorDescription || '无法访问'} · ${event.validatedURL || address.value}`
}

function dismissError(): void {
  loadError.value = ''
}

/** 把键盘焦点交给网页文档，之后 ↑ / ↓ 由网页接管滚动；绝不改动滚动位置。 */
function focusWebContent(): void {
  const el = webview.value
  if (!el) return
  try {
    el.focus({ preventScroll: true })
  } catch {
    /* ignore */
  }
  if (typeof el.executeJavaScript !== 'function') return
  el.executeJavaScript(`
    (function () {
      var x = window.scrollX || document.documentElement.scrollLeft || 0;
      var y = window.scrollY || document.documentElement.scrollTop || 0;
      var restore = function () {
        var cy = window.scrollY || document.documentElement.scrollTop || 0;
        if (Math.abs(cy - y) > 2) {
          try { window.scrollTo({ left: x, top: y, behavior: 'instant' }); }
          catch (e) { window.scrollTo(x, y); }
        }
      };
      try {
        var active = document.activeElement;
        if (active && active !== document.body && active !== document.documentElement && typeof active.blur === 'function') {
          active.blur();
        }
        if (!document.documentElement.hasAttribute('tabindex')) {
          document.documentElement.setAttribute('tabindex', '-1');
        }
        // 关键：focus() 默认会把元素滚动进可视区，根节点在页首 => 直接跳回顶部。
        // preventScroll 让页面保留原来的阅读位置。
        document.documentElement.focus({ preventScroll: true });
        window.focus();
      } catch (e) {}
      restore();
      // 兜底：部分站点在 focus/blur 回调里异步改滚动，下一帧再校正一次
      try { requestAnimationFrame(restore); } catch (e) {}
      return document.activeElement ? document.activeElement.tagName : 'none';
    })()
  `).catch(() => {
    /* 页面尚未就绪时忽略 */
  })
}

function onCommand(command: WindowCommand): void {
  if (command === 'toolbar') {
    toggleToolbar()
  } else if (command === 'boss') {
    if (settings.hideText.trim()) disguised.value = true
    toolbarVisible.value = false
    // 老板键隐藏时先停，唤出后再接着播放
    autoScrollPaused = true
    stopAutoScroll()
  } else if (command === 'show') {
    disguised.value = false
    scheduleLineSnap(400)
    autoScrollPaused = false
    if (settings.autoScroll) void startAutoScroll()
  } else if (command === 'focus-web') {
    focusWebContent()
  }
}

async function focusAddress(): Promise<void> {
  if (!toolbarVisible.value) toolbarVisible.value = true
  await nextTick()
  addressInput.value?.focus()
  addressInput.value?.select()
}

function onKeydown(event: KeyboardEvent): void {
  const key = event.key.toLowerCase()
  if (event.ctrlKey && key === 'l') {
    event.preventDefault()
    focusAddress()
  } else if (event.ctrlKey && key === 'r') {
    event.preventDefault()
    reload()
  } else if (event.altKey && event.key === 'ArrowLeft') {
    event.preventDefault()
    goBack()
  } else if (event.altKey && event.key === 'ArrowRight') {
    event.preventDefault()
    goForward()
  }
}

/** 网页文字随窗口透明度变淡；只改透明度，不动布局。 */
function fadeForCurrent(): number {
  const strength = Math.min(100, Math.max(0, Number(settings.textFadeStrength) || 0)) / 100
  const opacity = Math.min(1, Math.max(0.15, settings.opacity))
  return Math.max(0.2, 1 - (1 - opacity) * strength)
}

function syncWebFade(): void {
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return
  const enabled = settings.unstickHeader
  const fade = enabled ? fadeForCurrent() : 1
  const code = enabled ? WEB_FADE_ON.replace('__FADE__', fade.toFixed(3)) : WEB_FADE_OFF
  el.executeJavaScript(code)
    .then(() => console.log('[web]', enabled ? `文字淡化 ${Math.round(fade * 100)}%` : '已恢复'))
    .catch(() => {
      /* 网页尚未就绪时忽略，下次 dom-ready 会重试 */
    })
}

/** 往网页注入隐藏滚动条的样式；每次 dom-ready 都会重新注入，兼容站内跳转。 */
function hideWebScrollbar(): void {
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return
  el.executeJavaScript(WEB_HIDE_SCROLLBAR).catch(() => {
    /* 网页尚未就绪时忽略，下次 dom-ready 会重试 */
  })
}

function onDomReady(): void {
  applyZoom()
  syncWebFade()
  hideWebScrollbar()
  lineSnapFailStreak = 0
  lineSnapLastScrollY = Number.NaN
  lineSnapPixelY = Number.NaN
  scheduleLineSnap(250)
  // 网页字体/图片加载完排版还会变，1.5 秒后再校准一次
  window.setTimeout(() => scheduleLineSnap(0), 1500)
  // 站内跳转后旧脚本随页面消失，重新注入并按当前设置启动
  if (settings.autoScroll && !autoScrollPaused) void startAutoScroll()
  window.setTimeout(() => {
    if (settings.autoScroll && !autoScrollPaused) void refreshAutoScrollSpeed()
  }, 1500)
}

let disposeCommand: (() => void) | null = null

watch(
  () => settings.webUrl,
  (value) => {
    if (!value || value === address.value) return
    address.value = value
    try {
      webview.value?.loadURL(value)
    } catch {
      /* src 属性变化也会触发导航 */
    }
  }
)

watch(() => settings.userAgent, () => {
  window.setTimeout(() => reload(), 80)
})

watch(() => settings.unstickHeader, () => syncWebFade())
watch(() => settings.opacity, () => syncWebFade())
watch(() => settings.textFadeStrength, () => syncWebFade())

// 整行显示开关：关掉立即停止轮询，开启后马上校准一次
watch(
  () => settings.lineSnap,
  (enabled) => {
    if (enabled) {
      lineSnapLastScrollY = Number.NaN
      lineSnapPixelY = Number.NaN
      startLineSnapPolling()
      scheduleLineSnap(100)
    } else {
      stopLineSnapPolling()
    }
  }
)

// 自动播放开关：开时注入滚动脚本，关时停掉并把当前行贴回顶部
watch(
  () => settings.autoScroll,
  (enabled) => {
    if (enabled) {
      autoScrollPaused = false
      startAutoScrollPolling()
      void startAutoScroll()
    } else {
      stopAutoScrollPolling()
      stopAutoScroll()
      scheduleLineSnap(300)
    }
  }
)

watch(() => settings.autoScrollSpeed, () => {
  void refreshAutoScrollSpeed()
})

function onVisibilityChange(): void {
  if (document.visibilityState === 'visible') scheduleLineSnap(200)
}

onMounted(() => {
  disposeCommand = window.api.onCommand(onCommand)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', onResize)
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (settings.lineSnap) startLineSnapPolling()
  if (settings.autoScroll) {
    startAutoScrollPolling()
    void startAutoScroll()
  }
  onResize()
  if (autoHide.value) toolbarVisible.value = false
})

onUnmounted(() => {
  disposeCommand?.()
  stopLineSnapPolling()
  stopAutoScrollPolling()
  stopAutoScroll()
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', onResize)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div class="win" style="background: rgba(247, 248, 252, 0.97); position: relative">
    <!-- 左上角按钮：收起时点开工具条、可按住拖动窗口；展开时只点击收起工具条 -->
    <button
      class="toolbar-handle no-drag"
      :class="{ 'is-hidden': !toolbarVisible }"
      :title="toolbarVisible ? '点击收起工具条' : '点击展开工具条；按住拖动可移动窗口'"
      @pointerdown="onHandlePointerDown"
      @pointermove="onHandlePointerMove"
      @pointerup="onHandlePointerUp"
      @pointercancel="onHandlePointerCancel"
      @click="onHandleClick"
    >
      <svg v-if="toolbarVisible" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="m18 15-6-6-6 6" />
      </svg>
      <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>

    <!-- 工具条占据自身空间，网页在下方完整显示（对齐参考实现的 bounds 让位思路） -->
    <Transition name="toolbar">
      <div v-if="toolbarVisible" class="toolbar-stack">
        <WindowChrome name="网页模式">
          <template #actions>
            <button class="btn small" :disabled="loading" @click="reload">刷新</button>
          </template>
        </WindowChrome>

        <div
          class="no-drag toolbar-row"
          style="display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-bottom: 1px solid #e6e9f1; background: rgba(255,255,255,.94)"
        >
          <button class="btn small" title="后退（Alt+←）" @click="goBack">后退</button>
          <button class="btn small" title="前进（Alt+→）" @click="goForward">前进</button>
          <button class="btn small" title="刷新（Ctrl+R）" @click="reload">刷新</button>
          <button class="btn small" title="主页" @click="goHome">主页</button>
          <input
            ref="addressInput"
            v-model="address"
            type="text"
            placeholder="请输入 URL，Ctrl+L 聚焦"
            style="height: 26px; min-width: 160px"
            @keydown.enter="navigate"
          />
          <button class="btn small primary" @click="navigate">打开</button>
          <select
            style="width: 108px; flex: 0 0 108px; height: 26px"
            title="常用网址"
            @change="onBookmarkSelect"
          >
            <option value="">常用网址</option>
            <option v-for="(item, index) in settings.bookmarks" :key="index" :value="item.url">
              {{ item.name }}
            </option>
          </select>
        </div>

        <div
          class="no-drag toolbar-row"
          style="display: flex; align-items: center; gap: 8px; padding: 5px 10px; border-bottom: 1px solid #e6e9f1; background: rgba(255,255,255,.94); font-size: 11px; color: #6c7488"
        >
          <span style="white-space: nowrap">窗口透明度</span>
          <input
            type="range"
            min="0.2"
            max="1"
            step="0.01"
            :value="settings.opacity"
            style="width: 120px; flex: 0 0 120px"
            title="拖动调节窗口透明度"
            @input="onOpacityInput"
          />
          <span style="min-width: 34px; font-variant-numeric: tabular-nums">{{ Math.round(settings.opacity * 100) }}%</span>
          <span style="width: 1px; height: 16px; background: #e2e6f0; margin: 0 2px" />
          <span style="white-space: nowrap">页面缩放</span>
          <input
            type="range"
            min="0.1"
            max="5"
            step="0.05"
            :value="settings.webZoom"
            style="width: 96px; flex: 0 0 96px"
            @input="onZoomInput"
          />
          <span style="min-width: 34px; font-variant-numeric: tabular-nums">{{ Math.round(settings.webZoom * 100) }}%</span>
          <input
            type="number"
            :value="settings.webZoom"
            step="0.05"
            style="width: 58px; flex: 0 0 58px; height: 24px; text-align: center"
            title="可直接输入任意大于 0 的缩放倍数"
            @change="onZoomValue"
          />
          <span style="width: 1px; height: 16px; background: #e2e6f0; margin: 0 2px" />
          <span style="white-space: nowrap">UA</span>
          <select style="width: 116px; flex: 0 0 116px; height: 24px" :value="settings.userAgent" @change="onUaChange">
            <option value="desktop">桌面版</option>
            <option value="mobile">移动版</option>
          </select>
          <span style="flex: 1; min-width: 8px" />
          <button class="btn small" :class="{ primary: settings.immersive }" @click="toggleImmersive">
            {{ settings.immersive ? '退出沉浸' : '沉 浸' }}
          </button>
        </div>
      </div>
    </Transition>

    <div class="win-body">
      <webview
        ref="webview"
        :src="settings.webUrl"
        :useragent="userAgent"
        allowpopups
        style="flex: 1; width: 100%; min-height: 0; background: #fff"
        @dom-ready="onDomReady"
        @did-navigate="onNavigated"
        @did-fail-load="onLoadFail"
        @did-start-loading="onStartLoading"
        @did-stop-loading="onStopLoading"
      />
      <div
        v-if="loading && toolbarVisible"
        style="position: absolute; top: 4px; left: 50%; transform: translateX(-50%); font-size: 10px; color: #8b91a3"
      >
        加载中…
      </div>
      <div
        v-if="loadError"
        class="no-drag"
        style="position: absolute; top: 0; left: 0; right: 0; display: flex; align-items: center; gap: 8px; padding: 6px 10px; background: #fff2f2; border-bottom: 1px solid #f3d6d6; color: #b34747; font-size: 11px; z-index: 12"
      >
        <span>页面加载失败：{{ loadError }}</span>
        <span style="opacity: 0.8">网址需写完整域名，例如 weread.qq.com</span>
        <span style="flex: 1" />
        <button class="btn small" style="height: 22px" @click="dismissError">关闭</button>
      </div>
      <div
        v-if="disguised"
        class="no-drag"
        style="position: absolute; inset: 0; z-index: 15; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; background: #f7f7f5"
      >
        <div style="font-size: 15px; color: #4a5060; line-height: 1.8; max-width: 78%; text-align: center">
          {{ settings.hideText }}
        </div>
        <span style="font-size: 10px; color: #a2a9b8">按老板键恢复</span>
      </div>
    </div>

    <!-- 自定义边缘缩放热区（透明窗口不支持系统级边缘缩放） -->
    <ResizeEdges />
  </div>
</template>
