<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import ResizeEdges from '../components/ResizeEdges.vue'
import WindowChrome from '../components/WindowChrome.vue'
import { settings, updateSettings } from '../store'
import { MOBILE_UA, OPACITY_MAX, OPACITY_MIN } from '../shared'
import type { WindowCommand } from '../shared'

interface WebviewElement extends HTMLElement {
  goBack(): void
  goForward(): void
  reload(): void
  loadURL(url: string): void
  getURL(): string
  setZoomFactor(factor: number): void
  executeJavaScript(code: string): Promise<unknown>
  capturePage(): Promise<{ getSize(): { width: number; height: number }; toDataURL(): string }>
}

interface LoadFailEvent extends Event {
  errorCode: number
  errorDescription: string
  validatedURL: string
  isMainFrame: boolean
}

// 隐藏网页自身滚动条（右侧滑动条），不改网页布局。
// 用 adoptedStyleSheets 而不是 <style>：严格 CSP 的页面会拦标签注入。
const WEB_HIDE_SCROLLBAR = `
(function () {
  var key = '__webpage_setting_scrollbar_sheet';
  var sheet = window[key];
  if (!sheet) {
    try { sheet = new CSSStyleSheet(); } catch (e) { return 0; }
    window[key] = sheet;
    document.adoptedStyleSheets = (document.adoptedStyleSheets || []).concat([sheet]);
  }
  sheet.replaceSync('::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}*{scrollbar-width:none!important;-ms-overflow-style:none!important}');
  return 1;
})()
`

// 微信读书专用：小条贴顶模式下把网页自带的顶栏/底栏/蒙层直接藏掉。
// 这些 UI 会盖住正文，又会被像素找行误判成文字行；用构造式样式表注入，
// 不受站点 CSP 影响。只在 weread.qq.com 生效。
const HIDE_WEREAD_UI_SCRIPT = `
(function (enabled) {
  if (!/weread\\.qq\\.com/i.test(String(location.hostname || ''))) return 0;
  var key = '__webpage_setting_hide_weread_ui';
  var sheet = window[key];
  if (!enabled) {
    if (sheet && document.adoptedStyleSheets) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(function (s) { return s !== sheet; });
    }
    window[key] = null;
    return 1;
  }
  if (!sheet) {
    try { sheet = new CSSStyleSheet(); } catch (e) { return 0; }
    window[key] = sheet;
    document.adoptedStyleSheets = (document.adoptedStyleSheets || []).concat([sheet]);
  }
  sheet.replaceSync(
    '.readerTopBar,.readerBottomBar,.readerBottomBar_content,.readerControls,' +
    '.wr_mask,.wr_dialog,.wr_dialog_mask,.wr_dialog_container,' +
    '.readerMemberCardTipsNew,.readerCatalog{display:none!important}'
  );
  return 1;
})(__ENABLED__)
`

// ---- 纯文字模式 ----
// 普通网页：透明所有背景（含 html/body，透出桌面）、统一文字颜色/透明度；
// 只留文字模式再隐藏图片视频等元素。canvas 不在 CSS 里隐藏，交给覆盖层脚本。
// 注入用 adoptedStyleSheets（构造式样式表）：GitLab 等严格 CSP 页面会拦 <style> 标签，
// 这种方式不受 CSP 限制；样式表挂在 window 上复用，参数变化时 replaceSync 热更新。
const TEXT_ONLY_STYLE_SCRIPT = `
(function (p) {
  var css = '';
  if (p.enabled) {
    var c = 'rgba(' + p.colorRgb[0] + ',' + p.colorRgb[1] + ',' + p.colorRgb[2] + ',' + p.opacity + ')';
    css = 'html,body{background:transparent!important}' +
      '*,*::before,*::after{background-color:transparent!important;background-image:none!important;' +
      'box-shadow:none!important;text-shadow:none!important;color:' + c + '!important;' +
      '-webkit-text-fill-color:' + c + '!important}';
    if (p.mode === 'textOnly') {
      css += 'img,video,svg,picture,object,embed,iframe,figure{' +
        'display:none!important}';
    }
  }
  var sheet = window.__webpage_setting_text_sheet;
  if (!p.enabled) {
    if (sheet && document.adoptedStyleSheets) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(function (s) { return s !== sheet; });
    }
    window.__webpage_setting_text_sheet = null;
    return 1;
  }
  if (!sheet) {
    sheet = new CSSStyleSheet();
    window.__webpage_setting_text_sheet = sheet;
    document.adoptedStyleSheets = (document.adoptedStyleSheets || []).concat([sheet]);
  }
  sheet.replaceSync(css);
  return 1;
})(__PARAMS__)
`

// 画布页面：给每个正文 canvas 盖一层透明 canvas，把「与背景色差异大」的像素
// 重着色成目标文字色，背景像素置为全透明。只有成功读到像素时才隐藏原 canvas；
// 读不到（跨域图片污染 / WebGL）就保持原样，绝不把页面藏成空白。
const TEXT_ONLY_CANVAS_SCRIPT = `
(function (p) {
  var G = window.__webpage_setting_text_canvas;
  if (!G) G = window.__webpage_setting_text_canvas = {
    timer: 0, overlays: [], params: null, scrollBound: false,
    scrolling: false, scrollTimer: 0
  };
  function clearOne(ov) {
    try {
      if (ov.__src && ov.__src.__wsOpacity !== undefined) {
        ov.__src.style.opacity = ov.__src.__wsOpacity;
        delete ov.__src.__wsOpacity;
      }
      if (ov.parentNode) ov.parentNode.removeChild(ov);
    } catch (e) {}
  }
  function clear() {
    for (var i = 0; i < G.overlays.length; i++) clearOne(G.overlays[i]);
    G.overlays = [];
  }
  // 滚动期间只把这批覆盖层挪到位；像素级重着色推迟到滚动停下来之后再做。
  // 否则按一次方向键要等整张 canvas 的 getImageData + 逐像素循环跑完才响应。
  function onScroll() {
    G.scrolling = true;
    if (G.scrollTimer) clearTimeout(G.scrollTimer);
    G.scrollTimer = setTimeout(function () {
      G.scrollTimer = 0;
      G.scrolling = false;
      if (G.params) run();
    }, 140);
    for (var i = 0; i < G.overlays.length; i++) {
      var ov = G.overlays[i];
      if (ov.__src) place(ov.__src, ov);
    }
  }
  function stop() {
    if (G.timer) clearInterval(G.timer);
    G.timer = 0;
    if (G.scrollTimer) clearTimeout(G.scrollTimer);
    G.scrollTimer = 0;
    G.scrolling = false;
    if (G.scrollBound) {
      window.removeEventListener('scroll', onScroll, true);
      G.scrollBound = false;
    }
    clear();
  }
  // 用 transform 定位覆盖层：滚动时只走合成层，不触发页面重排。
  // 原先每次 scroll 交错读 rect + 写 left/top，按方向键连滚时会反复强制同步布局。
  function place(c, ov) {
    var r = c.getBoundingClientRect();
    ov.style.transform = 'translate3d(' + r.left + 'px,' + r.top + 'px,0)';
    ov.style.width = r.width + 'px';
    ov.style.height = r.height + 'px';
  }
  function candidates() {
    var out = [], list = document.querySelectorAll('canvas');
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      // 小条窗口下正文画布可能只有几十像素高，门槛放低；检测失败有安全阀兜底
      if (c.width < 150 || c.height < 40) continue;
      var r = c.getBoundingClientRect();
      if (r.width < 100 || r.height < 30 || r.bottom < 0 || r.top > window.innerHeight + 200) continue;
      out.push(c);
    }
    return out;
  }
  // 亮度直方图取众数当背景亮度：正文画布背景像素占比最大，比采样四角稳得多
  function detectBg(d) {
    var buckets = [];
    for (var k = 0; k < 32; k++) buckets[k] = 0;
    var total = d.length / 4;
    var stepPx = Math.max(1, Math.floor(total / 8000));
    for (var i = 0; i < d.length; i += stepPx * 4) {
      var lum = 0.299*d[i] + 0.587*d[i+1] + 0.114*d[i+2];
      buckets[Math.min(31, Math.floor(lum / 8))]++;
    }
    var best = 0;
    for (var b = 1; b < 32; b++) if (buckets[b] > buckets[best]) best = b;
    return best * 8 + 4;
  }
  function draw(c, ov) {
    var ctx;
    try { ctx = c.getContext('2d', { willReadFrequently: true }); } catch (e) { return false; }
    if (!ctx) return false;
    var w = c.width, h = c.height, img;
    try { img = ctx.getImageData(0, 0, w, h); } catch (e) { return false; }
    var d = img.data;
    var p = G.params;
    var bg = detectBg(d);
    var darkBg = bg < 128;
    var tr = p.colorRgb[0], tg = p.colorRgb[1], tb = p.colorRgb[2], ta = p.opacity*255;
    // 抗锯齿灰阶还原：分母取「背景到极端墨色」的动态范围，而不是旧的硬编码 90。
    // 旧值 90 太小——浅背景(约 240)下，笔画从纯墨(diff≈190)到抗锯齿边缘(diff≈90~150)
    // 的整段中间调全被钳成 f=1，把本该半透明的笔画边缘涂成实心色，字就变粗发糊。
    // 改成按背景亮度自适应后，边缘按原灰阶线性映射回 alpha，笔画恢复原本细度；
    // 留 15% 余量给满墨，避免正文字色整体变淡。
    var range = (darkBg ? 255 - bg : bg) * 0.85;
    if (range < 40) range = 40;
    var textCount = 0, total = d.length / 4;
    for (var i = 0; i < d.length; i += 4) {
      var lum = 0.299*d[i] + 0.587*d[i+1] + 0.114*d[i+2];
      var diff = darkBg ? lum-bg : bg-lum;
      var f = diff/range;
      if (f > 1) f = 1;
      if (f < 0.06) { d[i+3] = 0; continue; }
      textCount++;
      d[i] = tr; d[i+1] = tg; d[i+2] = tb; d[i+3] = ta*f;
    }
    // 安全阀：被当「文字」的像素超过一半，说明背景检测被内容带偏（映射反转），
    // 此时 d 只是本地副本，直接放弃、不写回，页面保持原样
    if (textCount / total > 0.55) return false;
    if (ov.width !== w || ov.height !== h) { ov.width = w; ov.height = h; }
    var octx = ov.getContext('2d');
    if (!octx) return false;
    try { octx.putImageData(img, 0, 0); } catch (e) { return false; }
    place(c, ov);
    return true;
  }
  function run() {
    // 用户正在滚动时不做像素重活，把主线程让给输入/滚动
    if (G.scrolling) return;
    var list = candidates();
    G.overlays = G.overlays.filter(function (o) {
      if (o.__src && o.__src.isConnected && list.indexOf(o.__src) >= 0) return true;
      clearOne(o);
      return false;
    });
    for (var i = 0; i < list.length; i++) {
      var c = list[i], ov = null;
      for (var j = 0; j < G.overlays.length; j++) if (G.overlays[j].__src === c) { ov = G.overlays[j]; break; }
      if (!ov) {
        ov = document.createElement('canvas');
        ov.style.position = 'fixed';
        ov.style.left = '0';
        ov.style.top = '0';
        ov.style.pointerEvents = 'none';
        ov.style.zIndex = '2147483000';
        ov.style.opacity = '0';
        ov.__src = c;
        (document.body || document.documentElement).appendChild(ov);
        G.overlays.push(ov);
      }
      if (draw(c, ov)) {
        if (c.__wsOpacity === undefined) { c.__wsOpacity = c.style.opacity; }
        c.style.opacity = '0';
        ov.style.opacity = '1';
      } else {
        clearOne(ov);
        G.overlays.splice(G.overlays.indexOf(ov), 1);
      }
    }
  }
  if (p.cmd === 'stop') { stop(); return 1; }
  G.params = p;
  if (!G.scrollBound) {
    window.addEventListener('scroll', onScroll, true);
    G.scrollBound = true;
  }
  if (!G.timer) {
    run();
    // 原来 600ms 一次全画布逐像素重着色，按方向键时经常撞上这一帧，
    // 表现为"按一下要等一下才动"。降到 1.5s，滚动停止时另有 debounce 重绘兜底。
    G.timer = setInterval(function () {
      if (!document.hidden && !G.scrolling) run();
    }, 1500);
  }
  return 1;
})(__PARAMS__)
`

/**
 * 自动播放：在网页里用 requestAnimationFrame 匀速滚动。
 * 微信读书等站点可能滚动 document，也可能滚动内部容器；这里优先找视口内
 * 可滚动区域最大的那个容器，找不到再退回 document.scrollingElement。
 * 只改 scrollTop，不改网页布局；到页面底部或被站点钳住时自行停止。
 */
const AUTO_SCROLL_SCRIPT = `
(function (cmd) {
  var S = window.__webpageSettingAutoScroll;
  if (!S) {
    S = window.__webpageSettingAutoScroll = {
      running: false,
      speedPx: 24,
      raf: 0,
      last: 0,
      scroller: null,
      pending: 0,
      stuck: 0,
      find: function () {
        // 优先复用贴顶逻辑已经找到的同一个容器，避免两套机制各滚各的
        var snap = window.__webpageSettingSnap;
        if (snap && snap.scroller && snap.scroller.isConnected) return snap.scroller;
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
/** 行高上限（CSS px）：测出比这还大的"行"多半是图片/整段被当成一行，会让速度爆表瞬间滚到底。 */
const AUTO_SCROLL_MAX_LINE = 100
const AUTO_SCROLL_POLL_MS = 1200

interface AutoScrollStatus {
  present: boolean
  running: boolean
}

const webview = ref<WebviewElement | null>(null)
/** 主题渐变：只染工具条（标题栏+设置行），网页内容不受影响。
 *  通过 CSS 变量下发给 .toolbar-stack，面板窗口（App.vue）用同一变量整体换肤。 */
const themeGradient = computed(
  () => (settings.bgEnabled ? `linear-gradient(135deg, ${settings.bgFrom}, ${settings.bgTo})` : '')
)
const address = ref(settings.webUrl)
/** webview 的固定初始 src：之后的导航全部走显式 loadURL，避免改设置时
 *  src 绑定和 loadURL 同时触发两次加载。 */
const initialSrc = settings.webUrl
const loading = ref(false)
const loadError = ref('')
const toolbarVisible = ref(true)
/** 收起状态下展开箭头的显隐：露出 3 秒后淡出，鼠标进入窗口/移到箭头上再显示。 */
const handleRevealed = ref(true)
let handleHideTimer: number | undefined
const compact = ref(false)
const userAgent = computed(() => (settings.userAgent === 'mobile' ? MOBILE_UA : ''))
// 窄窗口时工具条启动即收起
const autoHide = computed(() => compact.value)

function onResize(): void {
  compact.value = window.innerWidth < 560
  // 窗口尺寸变化会改变可视行数，停稳后重新吸附一行
  scheduleLineSnap(500)
  // 自动播放的行高随排版变化，停稳后重新换算速度
  if (settings.autoScroll) window.setTimeout(() => void refreshAutoScrollSpeed(), 300)
}

function clearHandleHideTimer(): void {
  if (handleHideTimer !== undefined) {
    window.clearTimeout(handleHideTimer)
    handleHideTimer = undefined
  }
}

/** 收起状态下延迟隐藏展开箭头（默认 3 秒）。 */
function scheduleHandleHide(delay = 3000): void {
  clearHandleHideTimer()
  handleHideTimer = window.setTimeout(() => {
    handleRevealed.value = false
    handleHideTimer = undefined
  }, delay)
}

/** 收起工具条时先让箭头露出 3 秒，到点自动淡出。 */
function beginCollapsedHandle(): void {
  handleRevealed.value = true
  scheduleHandleHide()
}

/** 鼠标进入窗口或移到箭头上：重新显示并重新开始 3 秒倒计时。 */
function revealHandle(): void {
  if (toolbarVisible.value) return
  handleRevealed.value = true
  scheduleHandleHide()
}

function onWindowMouseLeave(): void {
  if (!toolbarVisible.value) scheduleHandleHide()
}

function onHandlePointerLeave(): void {
  scheduleHandleHide()
}

/** 纯点击切换，不依赖鼠标悬停。 */
function toggleToolbar(): void {
  toolbarVisible.value = !toolbarVisible.value
  if (toolbarVisible.value) clearHandleHideTimer()
  else beginCollapsedHandle()
  // 工具条展开/收起会改变网页可视高度，停稳后重新按行边界凑整行
  lineFitDirty = true
  scheduleLineSnap(450)
}

watch(autoHide, (value) => {
  toolbarVisible.value = !value
  if (value) beginCollapsedHandle()
  else clearHandleHideTimer()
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
  // 按钮只有 34x22，拖动过窗口后指针很容易偏出按钮，
  // 不捕获的话 pointerup/click 会落到下面的网页，展开/收起点击直接丢失
  try {
    el.setPointerCapture(event.pointerId)
  } catch {
    /* 合成事件或不支持指针捕获时忽略 */
  }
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
  if (!trimmed) return settings.webUrl
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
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
  try {
    webview.value?.reload()
  } catch {
    /* 网页尚未就绪时忽略 */
  }
}

function applyZoom(factor: number = settings.webZoom): void {
  try {
    webview.value?.setZoomFactor(factor)
  } catch {
    /* ignore */
  }
}

function onZoomInput(event: Event): void {
  const value = Math.min(5, Math.max(0.1, Number((event.target as HTMLInputElement).value)))
  updateSettings({ webZoom: value })
  // 用滑块的新值直接应用，不等 updateSettings 的 IPC 往返结果，拖动即时生效
  applyZoom(value)
  scheduleLineSnap(400)
}

/**
 * 小条模式文字贴顶：在网页真实滚动容器里找最靠上的正文行，把它的顶边贴到
 * 正文可用区顶部（避开网页自带顶栏/底栏）。delta 为 null 时只测量；
 * 传入数字时先滚真实容器再测量。fit 为 true 时顺带收集视口附近所有行的位置。
 *
 * 返回值里 lineHeight 是文字矩形高度（字体内容盒），linePitch 才是真实行距
 * （相邻行顶边间距 / CSS line-height）。凑整行、算自动播放速度都必须用 linePitch。
 *
 * 根本原则：不靠 CSS position 猜"固定元素"，也不默认滚 window —— 微信读书
 * 这类站点是 full-screen fixed 布局 + 内部滚动容器，旧逻辑会把全部正文过滤掉。
 */
const LINE_SCRIPT = `
(function (cmd) {
  var delta = cmd.delta;
  // fit=true：顺带收集视口附近所有行的位置，供窗口自适应按真实行边界凑整行。
  // 收集要扫节点，只在真正需要重新自适应时才开，按住方向键连滚时不做。
  var wantLines = !!cmd.fit;
  var vh = window.innerHeight;
  var vw = window.innerWidth;
  if (!vh || !vw) return null;

  var G = window.__webpageSettingSnap;
  if (!G) G = window.__webpageSettingSnap = { scroller: null };

  // 微信读书写死规则：这些类名都是网页自己的悬浮 UI，不是正文。
  // 站点改版时只需维护这里，不再靠 position 猜。wr_toast 是全屏 fixed 的吐司容器
  // （高度盖满视口，不会被"小且贴边"规则识别），吐司文案曾混进正文行测量。
  var isWeread = /weread\\.qq\\.com/i.test(String(location.hostname || ''));
  var WEREAD_UI = /(readerBottomBar|readerTopBar|readerToolbar|readerHeader|readerMenu|readerPanel|wr_top|wr_bar|wr_float|wr_dialog|wr_btn|wr_toast|rbb_|goApp|downloadGuide|appDownload|bottomBar|topBar|toolbar|popup|modal|mask)/i;
  function knownWereadUi(el) {
    if (!isWeread || !el || el.nodeType !== 1) return false;
    return WEREAD_UI.test(String(el.className || ''));
  }

  // 与自动播放共用同一套判据：视口内可滚动区域最大的容器才是真正的阅读区。
  function findScroller() {
    var best = null, bestArea = 0;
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
  }
  if (
    !G.scroller ||
    !G.scroller.isConnected ||
    G.scroller.scrollHeight - G.scroller.clientHeight < 1
  ) {
    G.scroller = findScroller();
  }
  var scroller = G.scroller;

  function inScrollerTree(el) {
    for (var e = el; e; e = e.parentElement) if (e === scroller) return true;
    return false;
  }
  function isScrollerAncestor(el) {
    for (var e = scroller; e; e = e.parentElement) if (e === el) return true;
    return false;
  }
  // 浮在滚动内容之上的固定 UI（顶栏、「去 App 阅读」引导条等）：它不随滚动移动，
  // 拿它当正文行会永远对不齐。判据不能像旧版那样「见到 fixed 就过滤」——微信读书
  // 是 full-screen fixed 布局，正文容器本身可能就是 fixed。只排除既不是滚动容器、
  // 也不在「滚动容器→根」祖先链上的 fixed/sticky 元素；这条链上的（含全屏阅读容器）保留。
  function isFloatingUi(node) {
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    for (var e = el; e && e.nodeType === 1; e = e.parentElement) {
      // 微信读书写死规则优先：固定类名即视为悬浮 UI，不看 position。
      if (e !== scroller && !isScrollerAncestor(e) && knownWereadUi(e)) return true;
      if (e === scroller) break;
      var st;
      try { st = window.getComputedStyle(e); } catch (err) { break; }
      if (st.position === 'fixed' || st.position === 'sticky') {
        // 关键：微信读书正文就在 full-screen fixed 阅读容器里。不能见到 fixed
        // 就把整棵正文都判成悬浮 UI。只有「小且贴边」的 fixed 才是悬浮条/底栏。
        var r = e.getBoundingClientRect();
        var small = r.height <= vh * 0.5 && r.width <= vw * 0.95;
        var edge = r.top <= 2 || r.bottom >= vh - 2;
        if (small && edge) return true;
        // 全屏 fixed 布局容器：继续往上走，不把它当悬浮层。
        continue;
      }
    }
    return false;
  }

  // 网页自带顶栏/底栏：用视口边缘命中判断，不看 position；滚动容器自身及其
  // 祖先（常见的全屏 fixed 布局）一律不算遮挡，否则正文会被当成遮阳区。
  function edgeOverlays() {
    // 固定顶栏/底栏不会频繁变，缓存 1 秒；按住方向键时省掉每轮十几次命中检测。
    if (G.overlay && G.overlayVh === vh && Date.now() - (G.overlayAt || 0) < 1000) {
      return G.overlay;
    }
    var top = 0, bottom = 0;
    var hits = [];
    var xs = [0.2, 0.5, 0.8];
    var ys = [1, 3, 6];
    function check(x, y, isTop) {
      var stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
      for (var i = 0; i < stack.length; i++) {
        var el = stack[i];
        if (!el || el.nodeType !== 1) continue;
        if (el === document.body || el === document.documentElement) continue;
        // 不能把「滚动容器内的所有元素」都跳过：微信读书的悬浮引导条/工具栏
        // 恰恰就在滚动容器里，只是 position:fixed/sticky。只排除滚动容器本身
        // 和它的祖先（全屏阅读布局），再用 isFloatingUi 认出真正的悬浮层。
        if (el === scroller || isScrollerAncestor(el)) continue;
        if (!isFloatingUi(el)) continue;
        var st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        if (parseFloat(st.opacity || '1') < 0.05) continue;
        var r = el.getBoundingClientRect();
        if (r.width < vw * 0.2 || r.height < 8 || r.height > vh * 0.8) continue;
        if (isTop) top = Math.max(top, r.bottom);
        else bottom = Math.max(bottom, vh - r.top);
        var cname = String(el.className || '').replace(/\\s+/g, '.').slice(0, 30);
        var tag = el.tagName + '.' + cname;
        if (hits.indexOf(tag) < 0) hits.push(tag);
        break;
      }
    }
    for (var xi = 0; xi < xs.length; xi++) {
      var x = Math.round(vw * xs[xi]);
      for (var yi = 0; yi < ys.length; yi++) {
        check(x, ys[yi], true);
        check(x, vh - 1 - ys[yi], false);
      }
    }
    // 命中检测兜底：pointer-events:none 的悬浮层不会出现在 elementsFromPoint 里，
    // 直接扫 fixed/sticky 元素，同样排除滚动容器和它的祖先。
    var all = document.querySelectorAll('body *');
    var fixedInfo = [];
    for (var ai = 0; ai < all.length && ai < 1500; ai++) {
      var ael = all[ai];
      try {
        var ast = window.getComputedStyle(ael);
        if ((ast.position === 'fixed' || ast.position === 'sticky') && fixedInfo.length < 12) {
          var far = ael.getBoundingClientRect();
          fixedInfo.push(
            ael.tagName + '.' + String(ael.className || '').replace(/\\s+/g, '.').slice(0, 22) +
            '@' + Math.round(far.top) + '-' + Math.round(far.bottom)
          );
        }
      } catch (e) {}
      if (ael === scroller || isScrollerAncestor(ael) || !isFloatingUi(ael)) continue;
      var ar = ael.getBoundingClientRect();
      if (ar.width < vw * 0.2 || ar.height < 8 || ar.height > vh * 0.8) continue;
      if (ar.top <= 2 && ar.bottom > top) top = Math.max(top, ar.bottom);
      if (ar.bottom >= vh - 2 && ar.top < vh) bottom = Math.max(bottom, vh - ar.top);
      var atag = ael.tagName + '.' + String(ael.className || '').replace(/\\s+/g, '.').slice(0, 30);
      if (hits.indexOf(atag) < 0) hits.push(atag);
    }
    G.overlayInfo = hits.slice(0, 8).join('|');
    G.fixedInfo = fixedInfo.join('|');
    G.overlay = {
      top: Math.min(top, vh * 0.6),
      bottom: Math.min(bottom, vh * 0.6)
    };
    G.overlayVh = vh;
    G.overlayAt = Date.now();
    return G.overlay;
  }

  if (delta !== null && Math.abs(delta) > 0.5) {
    scroller.scrollTop = Math.max(0, (scroller.scrollTop || 0) + delta);
  }

  var ov = edgeOverlays();
  var safeTop = ov.top;
  var safeBottom = Math.max(safeTop + 1, vh - ov.bottom);
  // 收集行位置时多看视口下方两行：窗口向上补一行时要知道下一行的边界在哪
  // （段落间距、章节标题都不是均匀行距，只看视口内的行算不出来）。
  var hi = wantLines ? safeBottom + Math.max(80, (G.pitch || 24) * 2) : safeBottom;

  function labelOf(node) {
    try {
      var p = node.parentElement;
      var cls = p ? String(p.className || '').replace(/\\s+/g, '.').slice(0, 26) : '';
      var txt = String(node.nodeValue || '').replace(/\\s+/g, ' ').trim().slice(0, 14);
      return txt + '@' + cls;
    } catch (e) { return ''; }
  }

  function base() {
    return {
      viewport: vh,
      scrollY: scroller.scrollTop || 0,
      overlayTop: ov.top,
      overlayBottom: ov.bottom,
      scroller: scroller.tagName + '.' + String(scroller.className || '').replace(/\\s+/g, '.').slice(0, 24),
      debug: 'ov=' + ov.top.toFixed(0) + '/' + ov.bottom.toFixed(0) + ' scroller=' + (scroller.tagName + '.' + String(scroller.className || '').slice(0, 20)) + ' ui=' + (G.overlayInfo || '-') + ' fixed=' + (G.fixedInfo || '-')
    };
  }

  // 文字节点是否真的可见：visibility:hidden / opacity:0 的隐藏节点（收起的弹层文案、
  // 预渲染的章节）getClientRects 照样给矩形，不排掉就会被当成"最靠上的行"去对齐，
  // 正文整体错位、顶部露半行。
  function visibleText(node) {
    var p = node && node.parentElement;
    if (!p) return false;
    try {
      var st = window.getComputedStyle(p);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      return !(parseFloat(st.opacity) < 0.05);
    } catch (e) {
      return true;
    }
  }

  function rectsOf(node) {
    var range = document.createRange();
    try { range.selectNodeContents(node); } catch (e) { return null; }
    try { return range.getClientRects(); } catch (e) { return null; }
  }

  var found = null;
  var items = [];

  // 把一个文本节点的各行矩形并入结果。setFound 时参与"最靠上的行"竞选，取顶边最小者：
  // 被切掉大半的行也要露回来（往回滚），这样按一次方向键的净前进量才是整数行，
  // 不会出现"切 60% 往前跳、切 40% 往回退"的随机步长。
  // wantLines 时所有矩形都记进 items，供自适应按真实行边界凑整行。
  function accept(node, rects, setFound) {
    if (!rects || !rects.length) return;
    if (!visibleText(node)) return;
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i];
      if (r.height < 6 || r.width < 2) continue;
      var inView = r.bottom > safeTop + 0.5 && r.top < safeBottom - 0.5;
      if (wantLines && r.top >= safeTop - 1 && r.top < hi) {
        items.push({ top: r.top, height: r.height, width: r.width });
      }
      if (inView && setFound && (!found || r.top < found.top)) {
        found = { top: r.top, height: r.height, node: node };
      }
    }
  }

  // 优先用 caret 采样：只有十几次命中，按住方向键连滚时不会拖慢渲染进程。
  // 命中点放在正文可用区顶部，且必须属于真实滚动容器。
  function caretNode(x, y) {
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
    if (!node || node.nodeType !== 3 || !inScrollerTree(node) || isFloatingUi(node)) return null;
    return node;
  }

  var root = scroller && scroller.nodeType === 1 ? scroller : document.body;
  var probeYs = [safeTop + 2, safeTop + 6, safeTop + 12];
  var probeXs = [0.5, 0.25, 0.75];
  var caretHit = null;
  for (var py = 0; py < probeYs.length && !caretHit; py++) {
    if (probeYs[py] >= safeBottom - 1) continue;
    for (var px = 0; px < probeXs.length && !caretHit; px++) {
      caretHit = caretNode(Math.round(vw * probeXs[px]), Math.round(probeYs[py]));
    }
  }
  if (caretHit) accept(caretHit, rectsOf(caretHit), true);

  // caret 命中失败（canvas / 透明蒙层），或需要收集行位置时，才退回有限扫描：
  // 先按父元素矩形过滤，最多 limit 个文本节点，避免每轮几千次 getClientRects 把按键滚动拖慢。
  // 收集模式下 caret 已找到顶行，扫描只负责补全其它行，不改变 found（两条路径判定一致）。
  function scan(scanRoot, limit, requireScroller) {
    var seen = 0;
    if (!scanRoot) return 0;
    var setFound = !found;
    var walker = document.createTreeWalker(scanRoot, NodeFilter.SHOW_TEXT);
    while (seen < limit) {
      var node = walker.nextNode();
      if (!node) break;
      seen++;
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      var parent = node.parentElement;
      if (!parent || (requireScroller && !inScrollerTree(parent))) continue;
      var pr = parent.getBoundingClientRect();
      if (pr.bottom <= safeTop || pr.top >= hi) continue;
      if (isFloatingUi(node)) continue;
      accept(node, rectsOf(node), setFound);
    }
    return seen;
  }

  var seen = 0;
  var seenAll = 0;
  if (!found || wantLines) seen = scan(root, 250, true);
  // 再兜底一次：整页文本扫描（不再限制在 scroller 子树内，上限放宽到 600）。
  // 微信读书内部容器判错时这一路仍能找到正文行；悬浮 UI 仍由 isFloatingUi（含写死规则）排除。
  if (!found || (wantLines && items.length < 2)) {
    seenAll = scan(document.body || document.documentElement, 600, false);
  }

  var out = base();
  if (!found) {
    out.lineHeight = 0;
    out.lineTop = 0;
    out.debug = 'no text line, caret+scan=' + seen + '+all=' + seenAll + ' ' + (out.debug || '');
    return out;
  }
  out.lineHeight = found.height;
  // 相对正文可用区顶部；贴顶时滚到 safeTop 即可。
  out.lineTop = found.top - safeTop;
  out.label = labelOf(found.node);

  // 把矩形按行归并：顶边相差不到 6px 的属于同一行（一行字被多个 span 切开、上下标、
  // 中西文混排），以最宽的矩形代表这一行——上下标更窄且顶边偏高，不能让它决定行的位置。
  function clusterLines(list) {
    list.sort(function (a, b) { return a.top - b.top; });
    var merged = [];
    for (var ci = 0; ci < list.length; ci++) {
      var it = list[ci];
      var last = merged.length ? merged[merged.length - 1] : null;
      if (last && it.top - last.top < 6) {
        if (it.width > last.width) { last.top = it.top; last.height = it.height; last.width = it.width; }
      } else {
        merged.push({ top: it.top, height: it.height, width: it.width });
      }
    }
    return merged;
  }
  function median(arr) {
    if (!arr.length) return NaN;
    arr.sort(function (a, b) { return a - b; });
    return arr[arr.length >> 1];
  }

  // 真实行距（相邻行顶边间距）。文字矩形高度只是字体内容盒（Source Han / Noto CJK 约
  // 1.45em），不等于 CSS line-height；拿它凑整行，行数一多底部必然露半行。
  // 优先级：CSS line-height（浏览器排行框用的就是它，normal 解析成 NaN）→ 实测相邻行
  // 间距（段内行距一定 ≤ 段间距：过滤掉异常小值后取最小值，短段落多时中位数会被
  // 段间距带偏）→ 文字矩形高度。
  var lines = clusterLines(items).filter(function (l) { return l.top >= found.top - 1; });
  var gaps = [];
  for (var gi = 1; gi < lines.length; gi++) gaps.push(lines[gi].top - lines[gi - 1].top);
  var pitch = NaN;
  var lh = NaN;
  try { lh = parseFloat(window.getComputedStyle(found.node.parentElement).lineHeight); } catch (e) {}
  if (lh >= found.height * 0.9 && lh <= found.height * 4) pitch = lh;
  if (!(pitch >= 6)) {
    var med = median(gaps.slice());
    var normal = gaps.filter(function (g) { return g >= med * 0.6; });
    if (normal.length) pitch = Math.min.apply(null, normal);
  }
  if (!(pitch >= 6 && pitch <= 400)) pitch = found.height;
  out.linePitch = pitch;
  G.pitch = pitch;
  if (wantLines) {
    // 相对正文可用区顶部的各行顶边（含视口下方两行），宿主据此找最近的行边界
    out.lines = lines.map(function (l) { return { top: l.top - safeTop, height: l.height }; });
  }
  return out;
})({ delta: __DELTA__, fit: __FIT__ })
`

const LINE_SNAP_POLL_MS = 350
/** 可视高度超过约 2.2 行就视为普通窗口，交回正常浏览 */
const LINE_SNAP_MAX_RATIO = 2.2
/** 窗口本身很矮（DIP）时也算小条（兼容网页自带顶栏占位的站点） */
const LINE_SNAP_MAX_HEIGHT = 160
/** 贴顶后把可视高度收敛到整数行，差值小于 2px 不再折腾窗口 */
const LINE_FIT_MIN_DELTA = 2
/** 用户滚动期间禁止改窗口高度：微信读书每次 resize 都会重排，滚轮会像卡住一样 */
const LINE_FIT_SCROLL_HOLD_MS = 550
/** 自己刚调完高度的冷却期：期间 scrollY 变化视为 resize 回流，不当成用户滚动 */
const LINE_FIT_RESIZE_COOLDOWN = 1200

interface LineInfo {
  lineHeight: number
  lineTop: number
  viewport: number
  scrollY: number
  /** 页面自身固定的顶栏/底栏占掉的高度（CSS px），正文对齐要避开 */
  overlayTop: number
  overlayBottom: number
  /** 实际滚动容器摘要（诊断用） */
  scroller?: string
  /** 取不到行时带回的诊断信息 */
  debug?: string
  /** 命中的文字节点摘要（诊断用） */
  label?: string
  /** 真实行距（CSS px）：相邻行顶边间距 / CSS line-height。文字矩形高度≠行距 */
  linePitch?: number
  /** fit=true 时带回：相对正文可用区顶部的各行顶边（含视口下方两行），自适应凑整行用 */
  lines?: Array<{ top: number; height: number }>
}

let lineSnapPoll: number | null = null
let lineSnapTimer: number | null = null
let lineSnapBusy = false
let lineSnapLastScrollY = Number.NaN
/** 上一次按像素对齐时的 scrollY（避免同一位置反复截屏） */
let lineSnapPixelY = Number.NaN
let lineSnapFailStreak = 0
/** 连续吸附计数与预期落点：防「永远对不齐就每轮再滚一格」把整页滚到章节末尾（固定顶栏导致） */
let lineSnapChaseStreak = 0
let lineSnapExpectedY = Number.NaN
/** 连滚保护触发后的冷却截止时间戳：冷却期内停止追滚，过后自动清零重试，避免一次误判就永久卡死 */
let lineSnapGuardUntil = 0
const LINE_SNAP_GUARD_COOLDOWN = 2000
let lineSnapNoteAt = 0
let lineSnapNote = ''
/** 自适应高度：记录上一次主动调整后的窗口高度，避免 resize 递归抖动 */
let lineFitExpectedWindowHeight = Number.NaN
let lineFitLineHeight = Number.NaN
let lineFitCovered = Number.NaN
let lineFitLastAt = 0
/** 上一次自适应前的高度与位移：用来识别"调整被系统最小高度/屏幕边缘钳住、没到位" */
let lineFitPrevWindowHeight = Number.NaN
let lineFitLastDy = 0
/** 需要重新按行边界凑整行：刚吸附滚动过 / 页面自己滚过 / 窗口被改过尺寸 */
let lineFitDirty = true
/** 在此之前不允许改窗口高度：用户还在滚，或自己刚 resize 完还在回流 */
let lineFitHoldUntil = 0
/** 在此之前 scrollY 变化都视为自己 resize 的回流，不触发"用户滚动"处理 */
let lineSnapIgnoreScrollUntil = 0
/** 刚调完高度的宽限期：resize 事件与 IPC 回包时序有先后，期间的高度不一致不算用户拖动 */
const LINE_FIT_SETTLE_MS = 600

/**
 * 重置贴顶/自适应的全部瞬时状态。页面重载、开关切换、网页缩放或行高基准变化
 * （换字体/字号）时都要调用，否则旧的缓存会让新排版继续按错误的行高去对齐。
 */
function resetLineSnapState(): void {
  lineSnapFailStreak = 0
  lineSnapChaseStreak = 0
  lineSnapExpectedY = Number.NaN
  lineSnapLastScrollY = Number.NaN
  lineSnapPixelY = Number.NaN
  lineSnapGuardUntil = 0
  lineFitExpectedWindowHeight = Number.NaN
  lineFitLineHeight = Number.NaN
  lineFitCovered = Number.NaN
  lineFitPrevWindowHeight = Number.NaN
  lineFitLastDy = 0
  lineFitDirty = true
  lineFitHoldUntil = 0
  lineSnapIgnoreScrollUntil = 0
}

/** 诊断日志（写入 trace.log）：1 秒内最多一条，关键动作立即记。 */
function noteLineSnap(message: string, force = false): void {
  const now = Date.now()
  if (!force && message === lineSnapNote && now - lineSnapNoteAt < 15000) return
  if (!force && now - lineSnapNoteAt < 800) return
  lineSnapNoteAt = now
  lineSnapNote = message
  window.api.debugLog(`[linesnap] ${message}`)
}

async function measureLine(el: WebviewElement, delta: number | null, fit = false): Promise<LineInfo | null> {
  const arg = delta === null ? 'null' : delta.toFixed(2)
  try {
    const code = LINE_SCRIPT.replace('__DELTA__', arg).replace('__FIT__', fit ? 'true' : 'false')
    return (await el.executeJavaScript(code)) as LineInfo | null
  } catch (err) {
    noteLineSnap(`measure=err ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

interface PixelLine {
  /** 需要滚动的 CSS px（正数向下、负数向上把被切的行露回来） */
  delta: number
  /** 估算的墨迹高度（CSS px），自动播放速度用 */
  lineHeight: number
  /** 相邻文字行顶边间距（CSS px），窗口自适应用；墨迹高度不等于行距 */
  linePitch: number
  /** 诊断：文字块数量 */
  bands: number
  /** 诊断：贴顶目标在图片里的像素位置 */
  topPx: number
  /** 诊断：图片像素高度 */
  imgHeight: number
  /** 相对正文可用区顶部的各行顶边（CSS px），自适应按真实行边界凑整用 */
  boundaries: Array<{ top: number; height: number }>
}

/**
 * Canvas 渲染的页面（如微信读书部分书籍）DOM 里没有文字节点，只能截屏按像素找行：
 * 把无墨迹的像素行当行间距，切出每行文字块的上下边界，再换算成 CSS 像素去滚动。
 */
async function measureLineByPixels(
  el: WebviewElement,
  viewportCss: number,
  overlayTop: number,
  overlayBottom: number
): Promise<PixelLine | null> {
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
  // 网页自带固定顶栏/底栏不是正文，截屏里要把它们排除，否则会把底栏按钮
  // 当成文字行去对齐，表现为「文字被遮住还在滚」。
  const pxPerCss = h / viewportCss
  const safeTop = Math.min(h - 1, Math.max(0, Math.floor(overlayTop * pxPerCss)))
  const safeBottom = Math.max(safeTop + 1, Math.min(h, Math.ceil(h - overlayBottom * pxPerCss)))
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
  const inked: boolean[] = new Array(h).fill(false)
  for (let y = safeTop; y < safeBottom; y++) {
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
    const on = y >= safeTop && y < safeBottom && inked[y]
    if (on && start < 0) start = y
    if (!on && start >= 0) {
      bands.push({ top: start, bottom: y })
      start = -1
    }
  }
  if (!bands.length) return null
  // 用不贴边的文字块估算正常行高（排除图片、分隔线）
  const inner = bands
    .filter((b) => b.top > safeTop + 1 && b.bottom < safeBottom - 1)
    .map((b) => b.bottom - b.top)
    .sort((a, b) => a - b)
  const typical = inner.length ? inner[Math.floor(inner.length / 2)] : 0
  if (typical < 6) return null
  const cssPerPx = viewportCss / h
  // 窗口自适应必须用行距（相邻文字块顶边间距），不能用墨迹高度：
  // 墨迹只有 ~11px，行距却可能 ~24px，拿墨迹高度凑整行必然还是露出半行。
  const tops = bands
    .filter((b) => {
      const bh = b.bottom - b.top
      return (
        b.top > safeTop + 1 &&
        b.bottom < safeBottom - 1 &&
        bh >= typical * 0.65 &&
        bh <= typical * 1.6
      )
    })
    .map((b) => b.top)
  const gaps: number[] = []
  for (let i = 1; i < tops.length; i++) gaps.push(tops[i] - tops[i - 1])
  gaps.sort((a, b) => a - b)
  const pitchPx = gaps.length ? gaps[Math.floor(gaps.length / 2)] : typical
  const linePitch = Math.min(pitchPx * cssPerPx, AUTO_SCROLL_MAX_LINE)
  const top = bands[0]
  const topHeight = top.bottom - top.top
  // 行高守卫：顶块比常规行大得多（图片/合并块）时退回常规行高，
  // 且结果不超过上限——否则自动播放速度爆表，整页一两秒就冲到底。
  const lineOf = (px: number): number =>
    Math.min((px > typical * 1.6 ? typical : px) * cssPerPx, AUTO_SCROLL_MAX_LINE)
  const boundaries = bands.map((b) => ({
    top: (b.top - safeTop) * cssPerPx,
    height: (b.bottom - b.top) * cssPerPx
  }))
  if (top.top > safeTop + 1) {
    // 顶部有留白，把第一块贴到正文可用区顶部（避开网页固定顶栏）
    return {
      delta: (top.top - safeTop) * cssPerPx,
      lineHeight: lineOf(topHeight),
      linePitch,
      bands: bands.length,
      topPx: top.top,
      imgHeight: h,
      boundaries
    }
  }
  // 顶块贴着可用区顶边：要么本来就对齐，要么上一行被切掉了一截。
  // 用第二块的顶边反推切掉了多少（行距 − 第二块到顶边的距离），比拿墨迹高度猜稳：
  // 单看高度分不清"被切了 20%"和"这行本来就没有下降部"。旧逻辑只要顶块高度
  // ≥ 常规的 65% 就当"已对齐"，被切掉 1/3 的行会一直卡在那儿。
  let cutPx = Number.NaN
  if (bands.length >= 2) {
    const d1 = bands[1].top - safeTop
    if (Math.abs(d1 - pitchPx) <= pitchPx * 0.25) cutPx = pitchPx - d1
  }
  if (Number.isFinite(cutPx) && cutPx <= 1.5) {
    // 顶部已经是一整行
    return { delta: 0, lineHeight: lineOf(topHeight), linePitch, bands: bands.length, topPx: 0, imgHeight: h, boundaries }
  }
  if (Number.isFinite(cutPx) && cutPx < pitchPx * 0.5) {
    // 切掉不到一半：往回滚一点把这一行露全，方向键的净前进量才是整数行
    return {
      delta: -cutPx * cssPerPx,
      lineHeight: lineOf(topHeight),
      linePitch,
      bands: bands.length,
      topPx: top.top,
      imgHeight: h,
      boundaries
    }
  }
  if (topHeight < typical * 0.65 || (Number.isFinite(cutPx) && cutPx >= pitchPx * 0.5)) {
    // 顶部这一行被切掉一半以上，改把下一整行贴到顶
    const next = bands.find(
      (b) =>
        b.top > safeTop + 1 &&
        b.bottom < safeBottom - 1 &&
        b.bottom - b.top >= typical * 0.65
    )
    if (next) {
      return {
        delta: (next.top - safeTop) * cssPerPx,
        lineHeight: lineOf(typical),
        linePitch,
        bands: bands.length,
        topPx: next.top,
        imgHeight: h,
        boundaries
      }
    }
    // 下方没有完整行可贴（窗口只有一行）：退而求其次，把被切的这行露回来
    if (Number.isFinite(cutPx)) {
      return {
        delta: -cutPx * cssPerPx,
        lineHeight: lineOf(topHeight),
        linePitch,
        bands: bands.length,
        topPx: top.top,
        imgHeight: h,
        boundaries
      }
    }
    return null
  }
  // 顶部已经是一整行
  return { delta: 0, lineHeight: lineOf(topHeight), linePitch, bands: bands.length, topPx: 0, imgHeight: h, boundaries }
}

/**
 * 在真实行边界里挑最接近当前可用高度的落点（相对正文可用区顶部，CSS px）。
 * 露出一半以上的行补全到下一行边界；不足一半的那行整行去掉；已经落在行边界上、
 * 或下方是章末留白时返回 NaN 表示不用动。
 *
 * 为什么不按"行高 × N"凑：段落间距、章节标题都不是均匀行距，窗口里只要落进一个
 * 段间距，按均匀行距算出来的 N 行就必然在底部露半行。行边界是实测的，有多少种
 * 间距都对得上。
 */
function chooseFitTarget(
  boundaries: Array<{ top: number; height: number }>,
  usable: number,
  pitch: number,
  prefer: 'grow' | 'shrink' | null
): number {
  const bs = boundaries
    .map((b) => b.top)
    .filter((top) => Number.isFinite(top))
    .sort((a, b) => a - b)
  if (!bs.length) return Number.NaN
  // 可用高度落在第几个行槽里（bs[k] ≤ usable < bs[k+1]）
  let k = -1
  for (let i = 0; i < bs.length; i++) {
    if (bs[i] <= usable - LINE_FIT_MIN_DELTA) k = i
  }
  if (k < 0) return bs[0]
  const top = bs[k]
  // 行槽 = 这一行顶边到下一行顶边，含段落间距；行框 = 真正放文字的高度（行距）
  const bottom = k + 1 < bs.length ? bs[k + 1] : top + pitch
  const lineBox = Math.min(pitch, bottom - top)
  const visible = usable - top
  // 这一行已完整显示：可用高度落在行边界上，或再往下是章末留白，都不动
  if (visible >= lineBox - 1) {
    return usable >= bottom - LINE_FIT_MIN_DELTA ? Number.NaN : bottom
  }
  // 只剩这一行时不能再去掉，只能补全
  if (k === 0 || prefer === 'grow') return bottom
  // prefer=shrink：上一次向上补被屏幕/系统钳住，改为去掉这行
  if (prefer === 'shrink') return Math.max(0, top - 1)
  // 被切的行露出一半以上补全（连段落间距一起补齐，底部留白和其它位置一致），不足一半的整行去掉
  if (visible >= lineBox * 0.5) return bottom
  // 留 1px 余量，防止 DIP 取整后露出下一行顶边
  return Math.max(0, top - 1)
}

/** 这一轮是否值得重新凑整行：刚吸附/页面滚过、距上次自适应超过 2 秒、或窗口高度变了。 */
function shouldFitNow(): boolean {
  // 滚动中 / 自己刚 resize 完：这一轮绝不凑整行，否则会和滚轮抢窗口高度
  if (Date.now() < lineFitHoldUntil) return false
  if (lineFitDirty) return true
  if (Date.now() - lineFitLastAt >= LINE_SNAP_POLL_MS * 6) return true
  return (
    Number.isFinite(lineFitExpectedWindowHeight) &&
    Math.abs(window.innerHeight - lineFitExpectedWindowHeight) > LINE_FIT_MIN_DELTA
  )
}

/**
 * 小条模式自适应：把网页可视高度收敛到整数行，避免底部露出半行。
 * 只改阅读窗口高度，位置和宽度不动。
 *
 * 用户手动拖过窗口后不锁死：停稳后只向最近的行边界贴一次（最多动半行，不会再像
 * 以前那样向上撑回一整行），否则之后每次吸附底部都会带半行。
 *
 * pitch 必须是真实行距（linePitch），不能用文字矩形高度：矩形只是字体内容盒，
 * 比行距小，拿它算 N 行，窗口高度就差 (行距 − 内容盒) × N，底部露半行。
 */
async function fitViewportToLines(
  pitch: number,
  viewport: number,
  covered: number,
  boundaries: Array<{ top: number; height: number }> = []
): Promise<void> {
  if (!Number.isFinite(pitch) || pitch <= 0) return
  if (!Number.isFinite(viewport) || viewport <= 0) return
  const cover = Number.isFinite(covered) ? Math.max(0, covered) : 0
  // 用户还在滚，或自己刚调完高度还在回流：这一轮只记待办，绝不动窗口高度。
  // 微信读书会因 resize 重新排版，滚动中反复 resize 就是"鼠标滑不了"的根因。
  if (Date.now() < lineFitHoldUntil) {
    lineFitDirty = true
    return
  }

  const winH = window.innerHeight
  const sinceFit = Date.now() - lineFitLastAt
  const mismatch =
    Number.isFinite(lineFitExpectedWindowHeight) &&
    Math.abs(winH - lineFitExpectedWindowHeight) > LINE_FIT_MIN_DELTA
  let prefer: 'grow' | 'shrink' | null = null
  if (mismatch && sinceFit > LINE_FIT_SETTLE_MS) {
    const prev = lineFitPrevWindowHeight
    const want = lineFitExpectedWindowHeight
    // 上一次主动调高度没调到位（被系统最小高度 / 屏幕边缘钳住）：实际高度停在
    // 调整前与目标之间。这次改用相反方向凑整行。
    const clamped =
      Number.isFinite(prev) &&
      ((lineFitLastDy < 0 && winH > want + LINE_FIT_MIN_DELTA && winH <= prev + LINE_FIT_MIN_DELTA) ||
        (lineFitLastDy > 0 && winH < want - LINE_FIT_MIN_DELTA && winH >= prev - LINE_FIT_MIN_DELTA))
    if (clamped) {
      prefer = lineFitLastDy < 0 ? 'grow' : 'shrink'
      noteLineSnap(`fit resize clamped (prev=${prev} want=${want} got=${winH}), prefer ${prefer}`, true)
    } else {
      // 用户自己拖了窗口：按新高度向最近行边界贴一次（最多半行），之后不再反复动
      noteLineSnap(`fit: window resized (want=${want} got=${winH}), snap to nearest boundary`, true)
    }
    // 以当前实际高度为基准重新起算，别把用户的尺寸当成"上一轮没调完"
    lineFitPrevWindowHeight = Number.NaN
    lineFitLastDy = 0
  }
  const lineChanged = Number.isFinite(lineFitLineHeight) && Math.abs(pitch - lineFitLineHeight) > 1
  const coverChanged = Number.isFinite(lineFitCovered) && Math.abs(cover - lineFitCovered) > 2
  // 刚调过就别在 resize 回调里反复触发；刚吸附过 / 手动改尺寸 / 行距 / 遮挡高度变化则重算
  if (!mismatch && !lineFitDirty && !lineChanged && !coverChanged && sinceFit < LINE_SNAP_POLL_MS * 6) {
    return
  }

  const usable = Math.max(1, viewport - cover)
  let target: number
  if (boundaries.length >= 2) {
    target = chooseFitTarget(boundaries, usable, pitch, prefer)
  } else {
    // 没拿到足够的行边界：按均匀行距兜底，只处理"最后一行被切"的情况
    const exact = usable / pitch
    const frac = exact - Math.floor(exact)
    const whole = Math.floor(exact)
    if (frac < 0.08 || frac > 0.92) target = Number.NaN
    else if (prefer === 'shrink' && whole >= 1) target = whole * pitch - 1
    else if (frac >= 0.5 || whole < 1 || prefer === 'grow') target = Math.ceil(exact) * pitch
    else target = whole * pitch - 1
  }
  if (!Number.isFinite(target)) {
    lineFitDirty = false
    return
  }
  const dyCss = target - usable
  if (Math.abs(dyCss) < LINE_FIT_MIN_DELTA) {
    lineFitDirty = false
    return
  }
  // viewport / pitch 是 webview 内的 CSS px，窗口 bounds 是宿主 DIP。
  // 差一个 webZoom：0.95 时歪得不多，其他缩放值会直接过调或欠调。
  const dy = Math.round(dyCss * settings.webZoom)
  if (dy === 0) {
    lineFitDirty = false
    return
  }
  const targetHeight = winH + dy
  if (targetHeight < 1) return

  try {
    await window.api.resizeWindowBy('s', 0, dy)
    lineFitPrevWindowHeight = winH
    lineFitLastDy = dy
    lineFitExpectedWindowHeight = winH + dy
    lineFitLineHeight = pitch
    lineFitCovered = cover
    lineFitLastAt = Date.now()
    // 冷却期内的 scrollY 变化是 resize 回流，不是用户滚动；同时禁止再次 resize
    lineFitHoldUntil = lineFitLastAt + LINE_FIT_RESIZE_COOLDOWN
    // 多留一个轮询周期，确保 resize 后的异步回流不会被误判成"用户又滚了"
    lineSnapIgnoreScrollUntil = lineFitLastAt + LINE_FIT_RESIZE_COOLDOWN + LINE_SNAP_POLL_MS
    lineFitDirty = false
    noteLineSnap(
      `fit vh=${viewport.toFixed(1)} usable=${usable.toFixed(1)} pitch=${pitch.toFixed(1)} lines=${boundaries.length} cover=${cover.toFixed(1)} target=${target.toFixed(1)} dyCss=${dyCss.toFixed(1)} dy=${dy}${prefer ? ` prefer=${prefer}` : ''}`,
      true
    )
  } catch {
    /* 窗口已关闭或正在缩放时忽略，下一轮再试 */
  }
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
  // 连滚保护冷却：期内彻底停手（等用户/网页稳定），到期清零计数后恢复，
  // 不再像以前那样一次触发就永久 return，导致文字卡在半行被遮的位置。
  const now = Date.now()
  if (lineSnapGuardUntil > 0) {
    if (now < lineSnapGuardUntil) return
    lineSnapGuardUntil = 0
    lineSnapChaseStreak = 0
    lineSnapExpectedY = Number.NaN
    lineSnapLastScrollY = Number.NaN
    lineSnapPixelY = Number.NaN
    noteLineSnap('guard cooldown over, retry', true)
  }
  // 滚动中 / 自己刚 resize 完的回流期：连吸附都先停手，等排版稳定再一次性贴齐+凑整行
  if (Date.now() < lineFitHoldUntil) return
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return
  lineSnapBusy = true
  try {
    // 需要重新凑整行时才让脚本顺带收集行边界（要扫节点，平时不开）
    const wantFit = shouldFitNow()
    const first = await measureLine(el, null, wantFit)
    if (!first) {
      noteLineSnap('measure=null')
      return
    }
    if (!Number.isFinite(first.viewport) || first.viewport <= 0) return
    const domLine = Number.isFinite(first.lineHeight) && first.lineHeight > 0
    // 正在滚动时先不动，等停下来再对齐，避免和滚轮抢滚动位置
    if (Number.isFinite(lineSnapLastScrollY) && Math.abs(first.scrollY - lineSnapLastScrollY) > 0.5) {
      lineSnapLastScrollY = first.scrollY
      // 自己刚 resize 完的回流：更新基准就走，不当用户滚动、不重新排队
      if (now < lineSnapIgnoreScrollUntil) return
      // 位置变化若不是我们上一轮吸附滚出来的（用户/网页自己滚了），解除连滚保护
      if (Number.isFinite(lineSnapExpectedY) && Math.abs(first.scrollY - lineSnapExpectedY) > 0.5) {
        lineSnapChaseStreak = 0
        lineSnapExpectedY = Number.NaN
      }
      // 用户/网页还在滚：这一轮只读位置，不吸附也不 resize，避免和滚轮抢控制权。
      // 停稳后再由定时任务一次性贴齐 + 凑整行，底部不会长期露半行。
      lineFitHoldUntil = now + LINE_FIT_SCROLL_HOLD_MS
      lineFitDirty = true
      scheduleLineSnap(LINE_FIT_SCROLL_HOLD_MS + 120)
      return
    }
    lineSnapLastScrollY = first.scrollY

    if (!domLine) {
      // Canvas 渲染的页面（如微信读书部分书籍）：DOM 里没有文字节点，改用截屏找行
      if (window.innerHeight > LINE_SNAP_MAX_HEIGHT) return
      if (lineSnapPixelY === first.scrollY) return
      const px = await measureLineByPixels(
        el,
        first.viewport,
        first.overlayTop || 0,
        first.overlayBottom || 0
      )
      if (!px || !Number.isFinite(px.delta)) {
        noteLineSnap(`pixel=null ${first.debug || ''}`)
        return
      }
      if (Math.abs(px.delta) < 1.2) {
        lineSnapPixelY = first.scrollY
        lineSnapChaseStreak = 0
        noteLineSnap(
          `pixel ok line=${px.lineHeight.toFixed(1)} pitch=${px.linePitch.toFixed(1)} bands=${px.bands} top=${px.topPx} overlay=${first.overlayTop || 0}/${first.overlayBottom || 0}`
        )
        if (wantFit) {
          await fitViewportToLines(
            px.linePitch,
            first.viewport,
            (first.overlayTop || 0) + (first.overlayBottom || 0),
            px.boundaries
          )
        }
        return
      }
      if (lineSnapChaseStreak >= 4) {
        lineSnapGuardUntil = Date.now() + LINE_SNAP_GUARD_COOLDOWN
        noteLineSnap('chase guard cooldown (pixel)', true)
        return
      }
      const moved = await measureLine(el, px.delta)
      if (moved && Math.abs(moved.scrollY - first.scrollY) > 0.5) {
        lineSnapLastScrollY = moved.scrollY
        lineSnapChaseStreak += 1
        lineSnapExpectedY = moved.scrollY
        lineFitDirty = true
        noteLineSnap(
          `pixel scroll ${first.scrollY.toFixed(1)} -> ${moved.scrollY.toFixed(1)} d=${px.delta.toFixed(1)} line=${px.lineHeight.toFixed(1)} bands=${px.bands} top=${px.topPx}/${px.imgHeight}`,
          true
        )
        // 吸附和凑整行一步到位：滚完立刻再截一次屏复核，确认贴齐就马上按行边界
        // 把窗口高度凑成整行，不让半行先露出来等下一轮轮询再补。
        // 没贴齐（滚动被钳住/取整）就不记 lineSnapPixelY，下一轮继续追。
        const again = await measureLineByPixels(
          el,
          moved.viewport,
          moved.overlayTop || 0,
          moved.overlayBottom || 0
        )
        if (again && Math.abs(again.delta) < 1.2) {
          lineSnapPixelY = moved.scrollY
          lineSnapChaseStreak = 0
          await fitViewportToLines(
            again.linePitch,
            moved.viewport,
            (moved.overlayTop || 0) + (moved.overlayBottom || 0),
            again.boundaries
          )
        }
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
      lineSnapChaseStreak = 0
      return
    }
    noteLineSnap(
      `m vh=${first.viewport.toFixed(1)} line=${first.lineHeight.toFixed(1)} pitch=${(first.linePitch || 0).toFixed(1)} top=${first.lineTop.toFixed(1)} y=${first.scrollY.toFixed(1)} win=${window.innerHeight} scroller=${first.scroller || '?'} overlay=${first.overlayTop.toFixed(1)}/${first.overlayBottom.toFixed(1)} say="${first.label || ''}"`
    )

    // 把最靠上的文字行顶边贴到正文可用区顶部（只滚真实容器，不动窗口位置）
    if (Math.abs(first.lineTop) > 0.75) {
      if (lineSnapChaseStreak >= 4) {
        lineSnapGuardUntil = Date.now() + LINE_SNAP_GUARD_COOLDOWN
        noteLineSnap('chase guard cooldown (dom)', true)
        return
      }
      // 单次吸附位移不允许超过一个视口高度：测量再离谱也不能一步滚过整章
      const snapDelta = Math.max(-first.viewport, Math.min(first.lineTop, first.viewport))
      // 滚动后的那次测量顺带收集新位置的行边界，滚完直接凑整行
      const applied = await measureLine(el, snapDelta, true)
      if (!applied) return
      if (Math.abs(applied.scrollY - first.scrollY) < 0.5) {
        // 滚不动一般是到了文档尽头（滚动被钳制），不算失败，下次继续尝试对齐
        lineSnapFailStreak += 1
        noteLineSnap(`scroll blocked x${lineSnapFailStreak}`, true)
      } else {
        lineSnapFailStreak = 0
        lineSnapLastScrollY = applied.scrollY
        lineSnapChaseStreak += 1
        lineSnapExpectedY = applied.scrollY
        noteLineSnap(
          `scroll ${first.scrollY.toFixed(1)} -> ${applied.scrollY.toFixed(1)} d=${snapDelta.toFixed(1)} pitch=${(applied.linePitch || first.linePitch || 0).toFixed(1)} say="${first.label || ''}"`,
          true
        )
        // 吸附和凑整行一步到位：顶行已贴齐就立刻按新位置的行边界把窗口高度凑成
        // 整行，不让底部半行先露出来、等下一轮轮询（≥350ms）再补。
        // 没贴齐（滚动被钳住/取整）则留给下一轮继续追，不在这里凑。
        if (Math.abs(applied.lineTop) <= 0.75 && applied.linePitch) {
          await fitViewportToLines(
            applied.linePitch,
            applied.viewport,
            (applied.overlayTop || 0) + (applied.overlayBottom || 0),
            applied.lines || []
          )
        } else {
          lineFitDirty = true
        }
      }
    } else {
      lineSnapFailStreak = 0
      lineSnapChaseStreak = 0
      // 用真实行距 + 实测行边界凑整行；文字矩形高度只是字体内容盒，拿它算会露半行
      if (wantFit) {
        await fitViewportToLines(
          first.linePitch || first.lineHeight,
          first.viewport,
          (first.overlayTop || 0) + (first.overlayBottom || 0),
          first.lines || []
        )
      }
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

/** 行/秒要换算成像素/秒：优先量 DOM 文本行，Canvas 页面改用截屏找行。
 *  用真实行距（相邻行顶边间距），不是文字矩形/墨迹高度——后者只是字形本身的高度。 */
async function refreshAutoScrollSpeed(): Promise<void> {
  const el = webview.value
  if (!el) return
  let source = ''
  try {
    const dom = await measureLine(el, null)
    const domPitch = dom?.linePitch || dom?.lineHeight || 0
    if (dom && Number.isFinite(domPitch) && domPitch > 6 && domPitch <= AUTO_SCROLL_MAX_LINE) {
      autoScrollLineHeight = domPitch
      source = 'dom'
    } else {
      const px = await measureLineByPixels(
        el,
        dom?.viewport || window.innerHeight || 600,
        dom?.overlayTop || 0,
        dom?.overlayBottom || 0
      )
      const pxPitch = px?.linePitch || px?.lineHeight || 0
      if (px && Number.isFinite(pxPitch) && pxPitch > 6 && pxPitch <= AUTO_SCROLL_MAX_LINE) {
        autoScrollLineHeight = pxPitch
        source = 'px'
      }
    }
  } catch {
    /* 页面未就绪时用兜底行高 */
  }
  window.api.debugLog(`[autoscroll] lineHeight=${autoScrollLineHeight.toFixed(1)} src=${source || 'keep'}`)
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
    // state 为 null 表示脚本暂时执行不了（页面正在导航/尚未就绪）：不要因此
    // 关掉用户的自动播放开关，dom-ready 后会重新注入。
    if (!state || !state.present || state.running) return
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
  const value = Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, Number((event.target as HTMLInputElement).value)))
  window.api.setOpacity(value)
  updateSettings({ opacity: value })
}

function onUaChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value === 'mobile' ? 'mobile' : 'desktop'
  updateSettings({ userAgent: value })
}

function onTextOnlyModeChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  updateSettings({ textOnlyMode: value === 'textOnly' ? 'textOnly' : 'removeBg' })
}

/** 工具条上的纯文字开关。 */
function toggleTextOnly(): void {
  updateSettings({ textOnly: !settings.textOnly })
}

function onTextOnlyColorInput(event: Event): void {
  updateSettings({ textOnlyColor: (event.target as HTMLInputElement).value })
}

function onTextOnlyOpacityInput(event: Event): void {
  const value = Math.min(100, Math.max(0, Number((event.target as HTMLInputElement).value)))
  updateSettings({ textOnlyOpacity: value })
}

const HISTORY_KEY = 'webpage-setting-history'

/** 阅读窗口每打开一个网页就记一条历史，供首页「最近」展示（与首页同源共享 localStorage）。 */
function recordHistory(url: string): void {
  if (!/^https?:\/\//i.test(url)) return
  type Item = { url: string; name: string; time: number; customName?: boolean }
  let items: Item[] = []
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (Array.isArray(parsed)) {
      items = parsed.filter(
        (item): item is Item =>
          !!item && typeof item.url === 'string' && typeof item.name === 'string' && typeof item.time === 'number'
      )
    }
  } catch {
    items = []
  }
  const existing = items.find((item) => item.url === url)
  items = items.filter((item) => item.url !== url)
  let name = url
  try {
    name = new URL(url).hostname.replace(/^www\./, '')
  } catch {
    name = url.slice(0, 40)
  }
  // 用户在首页改过名称：保留自定义名，别被自动抓取的域名覆盖
  if (existing?.customName && existing.name) name = existing.name
  items.unshift({ url, name, time: Date.now(), ...(existing?.customName ? { customName: true } : {}) })
  localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, 10)))
}

function onNavigated(): void {
  const url = webview.value?.getURL?.()
  if (!url) return
  address.value = url
  // 记住最后阅读的网址：回到面板再点「继续当前网页」时从这里恢复
  if (/^https?:\/\//.test(url)) {
    void updateSettings({ webUrl: url })
    recordHistory(url)
  }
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
      // 与贴顶/自动播放用同一个真实滚动容器，避免 focus 后跳回页首
      var S = window.__webpageSettingSnap;
      var scroller = S && S.scroller && S.scroller.isConnected
        ? S.scroller
        : (document.scrollingElement || document.documentElement);
      var x = scroller.scrollLeft || 0;
      var y = scroller.scrollTop || 0;
      var restore = function () {
        if (Math.abs((scroller.scrollTop || 0) - y) > 2) scroller.scrollTop = y;
        if (Math.abs((scroller.scrollLeft || 0) - x) > 2) scroller.scrollLeft = x;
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
  } else if (command === 'show-toolbar') {
    // 托盘菜单专用：只展开、不切换，重复收到也不会把已展开的工具条收回去
    toolbarVisible.value = true
    clearHandleHideTimer()
    lineFitDirty = true
    scheduleLineSnap(450)
  } else if (command === 'boss') {
    toolbarVisible.value = false
    beginCollapsedHandle()
    // 老板键隐藏时先停，唤出后再接着播放
    autoScrollPaused = true
    stopAutoScroll()
  } else if (command === 'show') {
    scheduleLineSnap(400)
    autoScrollPaused = false
    if (settings.autoScroll) void startAutoScroll()
    // 窗口隐藏期间改设置的网页注入会丢失（backgroundThrottling 关闭时
    // visibilityState 不变化，visibilitychange 补救不会触发），
    // 每次唤出窗口都用当前设置强制重新同步一次
    syncTextOnly()
  } else if (command === 'focus-web') {
    focusWebContent()
  }
}

/** 地址栏移除后只保留刷新/前进后退快捷键（网页内容获得焦点时由网页自己处理）。 */
function onKeydown(event: KeyboardEvent): void {
  const key = event.key.toLowerCase()
  if (event.ctrlKey && key === 'r') {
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

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** 把纯文字模式的样式与画布覆盖层同步到网页；关闭时两条脚本各自清理还原。 */
async function syncTextOnly(): Promise<void> {
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return
  const enabled = settings.textOnly
  const [r, g, b] = hexToRgb(settings.textOnlyColor)
  const payload = JSON.stringify({
    enabled,
    cmd: enabled ? 'apply' : 'stop',
    mode: settings.textOnlyMode,
    colorRgb: [r, g, b],
    // textOnlyOpacity 是 0~100 刻度：先按 100 钳制再换算成 0~1。
    // 之前误写成 Math.min(1, ...)，任何 ≥1 的值都被钳成 1 再 /100，
    // 导致字透恒为 0.01（1% 不透明），字怎么设都看不见。
    opacity: Math.min(100, Math.max(0, settings.textOnlyOpacity)) / 100
  })
  try {
    await el.executeJavaScript(TEXT_ONLY_STYLE_SCRIPT.replace('__PARAMS__', payload))
    await el.executeJavaScript(TEXT_ONLY_CANVAS_SCRIPT.replace('__PARAMS__', payload))
  } catch {
    /* 页面尚未就绪时忽略，dom-ready / 显示时还会重新同步 */
  }
}

/** 微信读书：贴顶开启时藏掉网页自带悬浮 UI，关闭时还原。 */
function syncWereadUi(): void {
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return
  const enabled = settings.lineSnap ? 'true' : 'false'
  el.executeJavaScript(HIDE_WEREAD_UI_SCRIPT.replace('__ENABLED__', enabled)).catch(() => {
    /* 页面尚未就绪时忽略，dom-ready 会重试 */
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
  syncTextOnly()
  syncWereadUi()
  hideWebScrollbar()
  resetLineSnapState()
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
      /* 网页尚未就绪时忽略 */
    }
  }
)

watch(() => settings.userAgent, () => {
  window.setTimeout(() => reload(), 80)
})

// 页面缩放从设置窗口改也要立即生效（之前只在网页重新加载时才应用）
// 缩放会同时改变网页 CSS 像素和 DIP↔CSS 换算，必须清掉旧行高/窗口高度缓存重新对齐，
// 否则会按旧行高算出错误的 dy，表现为底部露半行或文字被遮。
watch(() => settings.webZoom, () => {
  applyZoom()
  resetLineSnapState()
  scheduleLineSnap(400)
})

watch(
  () => [settings.textOnly, settings.textOnlyMode, settings.textOnlyColor, settings.textOnlyOpacity] as const,
  () => syncTextOnly()
)

// 整行显示开关：关掉立即停止轮询，开启后马上校准一次
watch(
  () => settings.lineSnap,
  (enabled) => {
    if (enabled) {
      resetLineSnapState()
      startLineSnapPolling()
      scheduleLineSnap(100)
    } else {
      stopLineSnapPolling()
    }
    syncWereadUi()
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
  if (document.visibilityState === 'visible') {
    scheduleLineSnap(200)
    // 窗口隐藏期间设置变更的注入可能丢失，重新显示时强制同步一次
    syncTextOnly()
  }
}

onMounted(() => {
  // 用于确认运行的是哪一版贴顶逻辑（dev 单实例锁可能让旧进程继续提供服务）
  window.api.debugLog('[linesnap] boot v10 (stable snap + single fit, no resize while scrolling)')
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
  if (autoHide.value) {
    toolbarVisible.value = false
    beginCollapsedHandle()
  }
})

onUnmounted(() => {
  disposeCommand?.()
  clearHandleHideTimer()
  stopLineSnapPolling()
  stopAutoScrollPolling()
  stopAutoScroll()
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', onResize)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div
    class="win"
    :style="{
      background: settings.textOnly ? 'transparent' : 'var(--paper)',
      '--theme-gradient': themeGradient
    }"
    @mouseenter="revealHandle"
    @mousemove="revealHandle"
    @mouseleave="onWindowMouseLeave"
  >
    <!-- 收起状态：顶部透明拖动带负责移动窗口。箭头只负责点击展开（按住拖动也可移动） -->
    <div v-if="!toolbarVisible" class="drag-strip">
      <button
        class="toolbar-handle no-drag is-hidden"
        :class="{ 'is-faded': !handleRevealed }"
        title="点击展开工具条；按住拖动可移动窗口"
        @pointerenter="revealHandle"
        @pointerleave="onHandlePointerLeave"
        @pointerdown="onHandlePointerDown"
        @pointermove="onHandlePointerMove"
        @pointerup="onHandlePointerUp"
        @pointercancel="onHandlePointerCancel"
        @click="onHandleClick"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
    </div>

    <!-- 工具条占据自身空间，网页在下方完整显示（对齐参考实现的 bounds 让位思路） -->
    <Transition name="toolbar">
      <div v-if="toolbarVisible" class="toolbar-stack" :class="{ 'theme-bg': settings.bgEnabled }">
        <WindowChrome>
          <!-- 箭头作为标题栏的子元素（no-drag），点击不会被拖动区域吞掉 -->
          <template #leading>
            <button class="toolbar-handle no-drag" title="点击收起工具条" @click="toggleToolbar">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="m18 15-6-6-6 6" />
              </svg>
            </button>
          </template>
        </WindowChrome>

        <div class="toolbar-scroll">
          <!-- 地址/前进后退栏已移除：只保留设置行，网址在设置窗口里配置 -->
          <div class="toolbar-row no-drag">
            <div class="toolbar-group">
              <span class="toolbar-label">纯文字</span>
              <button class="switch" :class="{ on: settings.textOnly }" type="button" role="switch" :aria-checked="settings.textOnly" title="开启后隐藏背景只显示文字" @click="toggleTextOnly" />
              <template v-if="settings.textOnly">
                <select title="纯文字模式的处理方式" :value="settings.textOnlyMode" @change="onTextOnlyModeChange">
                  <option value="removeBg">去背景</option>
                  <option value="textOnly">只留文字</option>
                </select>
                <input type="color" :value="settings.textOnlyColor" title="字色" aria-label="字色" @input="onTextOnlyColorInput" />
              </template>
              <span class="toolbar-divider" />
            </div>
            <div v-if="settings.textOnly" class="toolbar-group">
              <span class="toolbar-label">字透</span>
              <input type="range" min="0" max="100" step="1" :value="settings.textOnlyOpacity" title="文字透明度" aria-label="文字透明度" @input="onTextOnlyOpacityInput" />
              <span class="toolbar-number">{{ settings.textOnlyOpacity }}%</span>
              <span class="toolbar-divider" />
            </div>
            <div class="toolbar-group">
              <span class="toolbar-label">窗透</span>
              <input type="range" :min="OPACITY_MIN" :max="OPACITY_MAX" step="0.01" :value="settings.opacity" title="窗口透明度" aria-label="窗口透明度" @input="onOpacityInput" />
              <span class="toolbar-number">{{ Math.round(settings.opacity * 100) }}%</span>
              <span class="toolbar-divider" />
            </div>
            <div class="toolbar-group">
              <span class="toolbar-label">缩放</span>
              <input type="range" min="0.1" max="5" step="0.05" :value="settings.webZoom" title="网页缩放" aria-label="网页缩放" @input="onZoomInput" />
              <span class="toolbar-number">{{ Math.round(settings.webZoom * 100) }}%</span>
              <span class="toolbar-divider" />
            </div>
            <div class="toolbar-group">
              <span class="toolbar-label">UA</span>
              <select :value="settings.userAgent" aria-label="用户代理" @change="onUaChange">
                <option value="desktop">桌面版</option>
                <option value="mobile">移动版</option>
              </select>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <div class="win-body">
      <webview
        ref="webview"
        
        class="reading-webview"
        :src="initialSrc"
        :useragent="userAgent"
        allowpopups
        :style="{ background: settings.textOnly ? 'transparent' : 'var(--white)' }"
        @dom-ready="onDomReady"
        @did-navigate="onNavigated"
        @did-navigate-in-page="onNavigated"
        @did-fail-load="onLoadFail"
        @did-start-loading="onStartLoading"
        @did-stop-loading="onStopLoading"
      />
      <div v-if="loading && toolbarVisible" class="loading-pill">加载中…</div>
      <div v-if="loadError" class="error-banner no-drag">
        <span class="error-copy">页面加载失败：{{ loadError }}</span>
        <button class="btn small" type="button" @click="dismissError">关闭</button>
      </div>
    </div>

    <!-- 自定义边缘缩放热区（透明窗口不支持系统级边缘缩放） -->
    <ResizeEdges />
  </div>
</template>
