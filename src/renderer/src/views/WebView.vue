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

// 微信读书专用：专注吸附模式下把网页自带的顶栏/底栏/蒙层直接藏掉。
// 这些 UI 会盖住正文，又会被像素找行误判成文字行；单靠 adoptedStyleSheets
// 实测会被站点动态样式盖掉（底栏 readerBottomBar 又活过来，吃掉 48px 可用区），
// 所以再加 inline display:none + MutationObserver + 定时器三重压制。
// 只在 weread.qq.com 生效。
const HIDE_WEREAD_UI_SCRIPT = `
(function (enabled) {
  if (!/weread\\.qq\\.com/i.test(String(location.hostname || ''))) return 0;
  var key = '__webpage_setting_hide_weread_ui';
  var sel = '.readerTopBar,.readerBottomBar,.readerBottomBar_content,.readerControls,' +
    '.wr_mask,.wr_dialog,.wr_dialog_mask,.wr_dialog_container,' +
    '.readerMemberCardTipsNew,.readerCatalog,' +
    '.wr_btn,[class*="rbb_"],.wr_float,.wr_toast,.wr_toast_container,' +
    '.os-scrollbar,.os-scrollbar-track,.os-scrollbar-thumb';
  var G = window[key];
  if (!enabled) {
    if (G) {
      if (G.observer) { try { G.observer.disconnect(); } catch (e) {} }
      if (G.timer) clearInterval(G.timer);
      if (G.sheet && document.adoptedStyleSheets) {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(function (s) { return s !== G.sheet; });
      }
      if (G.replaceSync && document.adoptedStyleSheets) {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(function (s) { return s !== G; });
      }
      (G.hidden || []).forEach(function (el) {
        try {
          if (el.__wsHidePrev) el.style.setProperty('display', el.__wsHidePrev, 'important');
          else el.style.removeProperty('display');
          delete el.__wsHidePrev;
        } catch (e) {}
      });
    }
    window[key] = null;
    return 1;
  }
  function forceHide() {
    var all;
    try { all = document.querySelectorAll(sel); } catch (e) { return; }
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      try {
        if (el.__wsHidePrev === undefined) el.__wsHidePrev = el.style.getPropertyValue('display');
        el.style.setProperty('display', 'none', 'important');
        if (G.hidden.indexOf(el) < 0) G.hidden.push(el);
      } catch (e) {}
    }
  }
  if (!G || !G.hidden) {
    // 旧版把 window[key] 直接存成 CSSStyleSheet；升级后结构不同，先摘掉旧表再重建。
    var oldSheet = G && G.replaceSync ? G : (G && G.sheet);
    if (oldSheet && document.adoptedStyleSheets) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(function (s) { return s !== oldSheet; });
    }
    G = window[key] = { sheet: null, hidden: [], observer: null, timer: 0 };
    try {
      G.sheet = new CSSStyleSheet();
      G.sheet.replaceSync(sel + '{display:none!important}');
      document.adoptedStyleSheets = (document.adoptedStyleSheets || []).concat([G.sheet]);
    } catch (e) {}
  }
  forceHide();
  if (!G.observer && window.MutationObserver) {
    try {
      G.observer = new MutationObserver(function () { forceHide(); });
      G.observer.observe(document.documentElement || document, { childList: true, subtree: true });
    } catch (e) {}
  }
  if (!G.timer) G.timer = setInterval(forceHide, 500);
  return 1;
})(__ENABLED__)
`

// ---- 去背景 ----
// 普通网页：透明所有背景（含 html/body，透出桌面）、统一文字颜色/透明度；
// 图片、视频等媒体内容保留。canvas 不在 CSS 里隐藏，交给覆盖层脚本。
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
function setToolbarVisible(visible: boolean): void {
  if (toolbarVisible.value === visible) return
  toolbarVisible.value = visible
  if (visible) clearHandleHideTimer()
  else beginCollapsedHandle()
  // 工具条展开/收起会改变网页可视高度，停稳后重新按行边界凑整行
  lineFitDirty = true
  scheduleLineSnap(450)
}

function toggleToolbar(): void {
  setToolbarVisible(!toolbarVisible.value)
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
 * 文字贴顶（2026-12-02 重写 v11）。
 *
 * 微信读书正文有真实 DOM 文字节点，getClientRects() 能精确到行，不需要截屏猜像素。
 * 关键点：
 * - 扫描所有与视口相交的 .readerChapterContent（预渲染会存在多个容器，
 *   querySelector 只取第一个容易命中加载中/隐藏容器），失败回退 .readerContent/body。
 * - 顶行被切掉一半时 rect.top 是负数，这是有效结果：lineTop<0 表示要往回滚露出整行，
 *   不能再当成“没找到行”。
 * - 排除 fixed/sticky 悬浮 UI 与已知微信读书工具栏，避免把顶栏文字当正文。
 * - 滚动前把 scroll-behavior 设为 auto，保证滚完立刻测到新位置。
 */

const LINE_SNAP_POLL_MS = 400
const LINE_SNAP_MAX_HEIGHT = 160

interface LineInfo {
  viewport: number
  scrollY: number
  found: boolean
  lineTop: number
  nextTop: number
  lineHeight: number
  linePitch: number
  cssPitch: number
  scroller?: string
  source?: string
  label?: string
  scanned?: number
  roots?: number
  rects?: number
  canvas?: string
  rej?: string
  first?: string
}

/**
 * 只读页面状态 + 找最靠上的可见正文行。
 * delta 非空时先滚动再测量。lineTop 是顶行顶边相对视口顶部的位置，负数表示顶行被切了一半。
 */
const DOM_LINE_SCRIPT = `
(function (delta) {
  var vh = window.innerHeight || 0;
  var vw = window.innerWidth || 0;
  if (!vh) return null;

  // 关掉 CSS 平滑滚动：scrollTop / scrollTo 必须立即生效，否则滚完马上测量读到的是旧位置。
  try {
    if (document.documentElement) document.documentElement.style.scrollBehavior = 'auto';
    if (document.body) document.body.style.scrollBehavior = 'auto';
  } catch (e) {}

  var G = window.__webpageSettingSnap;
  if (!G) G = window.__webpageSettingSnap = {};

  // 真滚动容器：微信读书正文是 body/html 滚动；个别布局用内部容器。
  function findScroller() {
    var se = document.scrollingElement || document.documentElement;
    if (se && se.scrollHeight - se.clientHeight > 20) return se;
    var best = null, bestArea = 0;
    var all = document.querySelectorAll('div,main,section,article');
    for (var i = 0; i < all.length && i < 2000; i++) {
      var el = all[i];
      var st;
      try { st = window.getComputedStyle(el); } catch (e) { continue; }
      if (st.overflowY !== 'auto' && st.overflowY !== 'scroll') continue;
      var max = el.scrollHeight - el.clientHeight;
      if (max < 30 || el.clientHeight < 30) continue;
      var r = el.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= vh) continue;
      var area = max * Math.min(el.clientHeight, vh);
      if (area > bestArea) { best = el; bestArea = area; }
    }
    return best || se || document.body || document.documentElement;
  }
  var scroller = G.scroller;
  if (!scroller || !scroller.isConnected || scroller.scrollHeight - scroller.clientHeight < 1) {
    scroller = G.scroller = findScroller();
  }
  function isDocScroller(el) {
    return el === document.scrollingElement || el === document.documentElement || el === document.body;
  }
  function readY() {
    if (isDocScroller(scroller)) {
      var wy = window.scrollY;
      if (typeof wy === 'number' && isFinite(wy)) return wy;
    }
    return scroller.scrollTop || 0;
  }
  function scrollToY(top) {
    top = Math.max(0, top);
    if (isDocScroller(scroller)) {
      try { window.scrollTo({ top: top, left: window.scrollX || 0, behavior: 'instant' }); }
      catch (e) { window.scrollTo(window.scrollX || 0, top); }
    } else {
      scroller.scrollTop = top;
    }
  }

  var y = readY();
  if (delta !== null && Math.abs(delta) > 0.5) {
    scrollToY(y + delta);
    y = readY();
  }

  var isWeread = /weread\\.qq\\.com/i.test(String(location.hostname || ''));
  var WEREAD_UI = /(readerTopBar|readerBottomBar|readerToolbar|readerHeader|readerMenu|readerPanel|readerControls|readerCatalog|readerMemberCardTips|readerFooter|wr_top|wr_bar|wr_float|wr_dialog|wr_btn|wr_toast|wr_mask|rbb_|goApp|downloadGuide|appDownload|os-scrollbar)/i;
  function classOf(el) { return String((el && el.className) || ''); }

  // 微信读书悬浮 UI：类名写死优先；其次只把「小且贴边」的 fixed/sticky 当 UI。
  // 不能见 fixed 就排除——正文本身可能就在全屏 fixed 容器里。
  function isUiNode(node) {
    if (!isWeread) return false;
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    for (var e = el, depth = 0; e && e.nodeType === 1 && depth < 12; e = e.parentElement, depth++) {
      if (WEREAD_UI.test(classOf(e))) return true;
      var st;
      try { st = window.getComputedStyle(e); } catch (err) { break; }
      if (st.position === 'fixed' || st.position === 'sticky') {
        var r = e.getBoundingClientRect();
        var small = r.height <= vh * 0.6 && r.width <= vw * 0.98;
        var edge = r.top <= 2 || r.bottom >= vh - 2;
        if (small && edge) return true;
      }
    }
    return false;
  }

  function visibleNode(node) {
    var el = node && node.parentElement;
    if (!el) return false;
    // 一直查到 body：预渲染章节可能整个挂在 opacity:0 的容器里，只查自身会漏。
    for (var e = el, depth = 0; e && e.nodeType === 1 && depth < 12; e = e.parentElement, depth++) {
      var st;
      try { st = window.getComputedStyle(e); } catch (err) { return true; }
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      if (parseFloat(st.opacity || '1') < 0.05) return false;
    }
    return true;
  }

  // 正文根：所有与视口相交的 .readerChapterContent（预渲染会存在多个容器，
  // querySelector 只取第一个容易命中加载中/隐藏容器）；没有就回退 .readerContent / body。
  // 注意：容器自己的 computedStyle 看不出「祖先被 display:none」——微信读书的
  // canvas 渲染模式会把 DOM 文字层整个藏在隐藏容器里，这里必须连祖先一起查。
  function hiddenByAncestor(el) {
    for (var e = el, d = 0; e && e.nodeType === 1 && d < 40; e = e.parentElement, d++) {
      var st;
      try { st = window.getComputedStyle(e); } catch (err) { return false; }
      if (st.display === 'none' || st.visibility === 'hidden') return true;
      if (parseFloat(st.opacity || '1') < 0.05) return true;
    }
    return false;
  }
  var roots = [];
  function addRoot(el) { if (el && roots.indexOf(el) < 0) roots.push(el); }
  var chapters = document.querySelectorAll('.readerChapterContent');
  for (var ci = 0; ci < chapters.length; ci++) {
    var ch = chapters[ci];
    var nested = false;
    for (var pp = ch.parentElement; pp; pp = pp.parentElement) {
      if (classOf(pp).indexOf('readerChapterContent') >= 0) { nested = true; break; }
    }
    if (nested) continue;
    if (hiddenByAncestor(ch)) continue;
    var cst;
    try { cst = window.getComputedStyle(ch); } catch (e) { continue; }
    if (cst.display === 'none' || cst.visibility === 'hidden' || parseFloat(cst.opacity || '1') < 0.05) continue;
    var cr = ch.getBoundingClientRect();
    if (cr.width < 20 || cr.height < 4) continue;
    // 预渲染章节在视口外，跳过；只扫视口附近一屏。
    if (cr.bottom <= -vh || cr.top >= vh * 2) continue;
    addRoot(ch);
  }
  if (!roots.length) {
    var rc = document.querySelector('.readerContent');
    if (rc && !hiddenByAncestor(rc)) addRoot(rc);
  }
  if (!roots.length) addRoot(document.body || document.documentElement);

  function inRoots(node) {
    for (var i = 0; i < roots.length; i++) {
      var r = roots[i];
      if (r && (r === node || r.contains(node))) return true;
    }
    return false;
  }

  var bestTop = Infinity, bestH = 0, bestNode = null, seen = 0, rectsSeen = 0;
  var rejHidden = 0, rejUi = 0, rejPrune = 0, rejEmpty = 0;
  var firstInfo = '';
  var tops = [];

  // 第一个正文文本节点的诊断信息：下次仍 no line 时能直接看出是「没渲染」还是「被过滤」。
  function noteFirst(node) {
    if (firstInfo) return;
    var pe = node && node.parentElement;
    if (!pe) return;
    var r;
    try { r = pe.getBoundingClientRect(); } catch (e) { return; }
    var chain = '';
    for (var e = pe, d = 0; e && e.nodeType === 1 && d < 6; e = e.parentElement, d++) {
      var cls = classOf(e).split(/\\s+/)[0];
      chain += (chain ? '>' : '') + e.tagName + (cls ? '.' + cls : '');
    }
    var st = null;
    try { st = window.getComputedStyle(pe); } catch (e) {}
    firstInfo = chain.slice(0, 90) + '@' + Math.round(r.top) + '/' + Math.round(r.height) +
      (st ? ' ' + st.display + '/' + st.visibility + '/' + st.opacity : '');
  }

  function consider(node) {
    if (!node || node.nodeType !== 3) return;
    var tx = node.nodeValue;
    if (!tx || !tx.trim()) return;
    if (!visibleNode(node)) { rejHidden++; return; }
    if (isUiNode(node)) { rejUi++; return; }
    var pe = node.parentElement;
    if (!pe) return;
    var pr;
    try { pr = pe.getBoundingClientRect(); } catch (e) { return; }
    if (pr.bottom <= 0.5 || pr.top >= vh - 0.5) return;
    var rg = document.createRange();
    try { rg.selectNodeContents(node); } catch (e) { return; }
    var rects;
    try { rects = rg.getClientRects(); } catch (e) { return; }
    if (!rects.length) rejEmpty++;
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i];
      rectsSeen++;
      if (r.height < 6 || r.width < 2) continue;
      if (r.bottom <= 0.5 || r.top >= vh - 0.5) continue;
      // 顶行被切掉一半时 r.top 是负数——这是有效结果，交给调用方滚动对齐。
      if (r.top < bestTop) { bestTop = r.top; bestH = r.height; bestNode = pe; }
      if (tops.length < 4000) tops.push(r.top);
    }
  }

  // 先用 caret 在视口顶部采样：只读十几个节点，正好能命中「被切一半的顶行」。
  var source = '';
  var caretFound = false;
  var probeYs = [1, 3, 6, 10, 16, 24];
  var probeXs = [0.5, 0.25, 0.75, 0.35, 0.65];
  for (var py = 0; py < probeYs.length && !bestNode; py++) {
    if (probeYs[py] >= vh) continue;
    for (var px = 0; px < probeXs.length && !bestNode; px++) {
      var x = Math.round(vw * probeXs[px]);
      var caret = null;
      try {
        if (document.caretRangeFromPoint) caret = document.caretRangeFromPoint(x, probeYs[py]);
        else if (document.caretPositionFromPoint) {
          var pos = document.caretPositionFromPoint(x, probeYs[py]);
          if (pos) { caret = document.createRange(); caret.setStart(pos.offsetNode, pos.offset); caret.collapse(true); }
        }
      } catch (e) {}
      var cn = caret && caret.startContainer;
      if (cn && cn.nodeType === 3 && inRoots(cn)) {
        consider(cn);
        if (bestNode) { source = 'caret'; caretFound = true; }
      }
    }
  }

  // 扫一个根的全部文本节点；父元素矩形先做快速剪枝。
  function scanRoot(root) {
    if (!root) return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      seen++;
      if (seen > 4000) break;
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      noteFirst(node);
      var pe2 = node.parentElement;
      if (!pe2) continue;
      var pr2;
      try { pr2 = pe2.getBoundingClientRect(); } catch (e) { continue; }
      if (pr2.bottom <= 0.5 || pr2.top >= vh - 0.5) { rejPrune++; continue; }
      consider(node);
    }
  }

  // 无论 caret 是否命中都扫一遍正文根：caret 通常只命中一个单字节点，
  // 还需要下一行的 top 来判断「顶行切得多时滚到下一整行」。
  for (var ri = 0; ri < roots.length; ri++) scanRoot(roots[ri]);
  // 章节容器没找到文字时逐级回退：.readerContent → body。
  if (!bestNode) {
    var fallback = document.querySelector('.readerContent');
    if (fallback && roots.indexOf(fallback) < 0) { roots.push(fallback); scanRoot(fallback); }
  }
  if (!bestNode) {
    var bodyRoot = document.body || document.documentElement;
    if (bodyRoot && roots.indexOf(bodyRoot) < 0) { roots.push(bodyRoot); scanRoot(bodyRoot); }
  }
  if (bestNode) source = caretFound ? 'caret+scan' : 'scan';

  // 把矩形 top 聚类成行（同一行不同 span 的 top 差几像素），取最上面两行。
  tops.sort(function (a, b) { return a - b; });
  var lineTops = [];
  for (var ti = 0; ti < tops.length; ti++) {
    if (!lineTops.length || tops[ti] - lineTops[lineTops.length - 1] > 8) lineTops.push(tops[ti]);
    if (lineTops.length >= 8) break;
  }
  var lineTop = lineTops.length ? lineTops[0] : 0;
  var measuredPitch = lineTops.length > 1 ? lineTops[1] - lineTops[0] : 0;

  // 行距：实测相邻行间距最可靠；其次正文节点的 CSS line-height；最后用字形矩形高度。
  var pitch = measuredPitch >= 6 && measuredPitch <= 400 ? measuredPitch : 0;
  if (!pitch) {
    try {
      if (bestNode) pitch = parseFloat(window.getComputedStyle(bestNode).lineHeight) || 0;
    } catch (e) {}
  }
  if (!(pitch >= 6)) {
    try {
      var rr = roots[0] || document.querySelector('.readerChapterContent');
      if (rr) pitch = parseFloat(window.getComputedStyle(rr).lineHeight) || 0;
    } catch (e) {}
  }
  if (!(pitch >= 6)) pitch = bestH || 20;

  // 下一行的 top：顶行被切掉大半时，滚到下一整行比往回滚更符合阅读方向。
  var nextTop = lineTops.length > 1 ? lineTops[1] : lineTop + pitch;

  // canvas 渲染模式诊断：微信读书部分章节把正文画到 canvas，DOM 文字层不可见。
  var canvasInfo = '';
  try {
    var cs = document.querySelectorAll('canvas');
    var vis = [];
    for (var ci2 = 0; ci2 < cs.length && vis.length < 3; ci2++) {
      var cr2 = cs[ci2].getBoundingClientRect();
      if (cr2.width < 2 || cr2.height < 2) continue;
      vis.push(Math.round(cr2.width) + 'x' + Math.round(cr2.height));
    }
    canvasInfo = cs.length + (vis.length ? ':' + vis.join(',') : '');
  } catch (e) {}

  return {
    viewport: vh,
    scrollY: y,
    found: !!bestNode,
    lineTop: lineTop,
    nextTop: nextTop,
    lineHeight: bestH,
    linePitch: pitch,
    cssPitch: pitch,
    scroller: scroller ? (scroller.tagName + '.' + classOf(scroller).split(/\\s+/)[0]).slice(0, 40) : '',
    source: source,
    label: bestNode ? String(bestNode.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 14) : '',
    scanned: seen,
    roots: roots.length,
    rects: rectsSeen,
    canvas: canvasInfo,
    rej: 'h' + rejHidden + ' u' + rejUi + ' p' + rejPrune + ' e' + rejEmpty,
    first: firstInfo
  };
})(__DELTA__)
`

let lineSnapPoll: number | null = null
let lineSnapTimer: number | null = null
let lineSnapBusy = false
let lineSnapLastScrollY = Number.NaN
/** 已贴齐的滚动位置：同一位置不再重复测量/滚动 */
let lineSnapSettledY = Number.NaN
/** 截屏兜底的最小间隔：DOM 找不到行时不必每 400ms 截一次图 */
let lineSnapPixelAt = 0
let lineSnapNoteAt = 0
let lineSnapNote = ''
/** 最近一次 DOM 实测到的真实行距（CSS px）。canvas 模式下 DOM 找不到行，
 *  但 computedStyle 仍能拿到 line-height，这个值交给截屏兜底当标尺。 */
let lastKnownPitch = 0

// 兼容块外引用：这些变量在 resize / 设置变化时会被置位，简化实现里只当作"需要重新校准"
let lineFitDirty = true

function resetLineSnapState(): void {
  lineSnapLastScrollY = Number.NaN
  lineSnapSettledY = Number.NaN
  lineSnapBusy = false
  lineFitDirty = true
}

function noteLineSnap(message: string, force = false): void {
  const now = Date.now()
  if (!force && message === lineSnapNote && now - lineSnapNoteAt < 10000) return
  if (!force && now - lineSnapNoteAt < 800) return
  lineSnapNoteAt = now
  lineSnapNote = message
  window.api.debugLog(`[linesnap] ${message}`)
}

/**
 * 微信读书 canvas 模式专用：直接读正文 canvas 的像素找文字行。
 * 普通 DOM 脚本在 canvas 模式下 getClientRects 全空（文字层 display:none），
 * 而截屏兜底只能看到一行的高度、算不出行距。canvas 是完整章节画布（几千 px 高），
 * 可以在上面量出真实行距与顶行切口，精度不受窗口高度影响。
 *
 * 返回 canvas 坐标系里的行网格：topInCanvas 是视口顶部落在 canvas 上的 y，
 * pitch 是行距，phase 是视口顶部相对行网格的相位。
 */
const CANVAS_LINE_SCRIPT = `
(function () {
  var vh = window.innerHeight || 0;
  if (!vh) return null;
  var cs = document.querySelectorAll('canvas');
  var best = null, bestH = 0;
  for (var i = 0; i < cs.length; i++) {
    var c = cs[i];
    var r = c.getBoundingClientRect();
    if (r.width < 150 || r.height < 200) continue;
    if (r.bottom <= 0 || r.top >= vh) continue;
    if (c.width < 150 || c.height < 200) continue;
    if (c.height > bestH) { bestH = c.height; best = c; }
  }
  if (!best) return null;
  var ctx;
  try { ctx = best.getContext('2d'); } catch (e) { return null; }
  if (!ctx) return null;
  var W = best.width, H = best.height;
  var rect = best.getBoundingClientRect();
  var scale = rect.height > 0 ? H / rect.height : 1;
  var xs = [0.12, 0.3, 0.5, 0.7, 0.86].map(function (f) {
    return Math.max(0, Math.min(W - 1, Math.round(W * f)));
  });
  var cols = [];
  for (var xi = 0; xi < xs.length; xi++) {
    try { cols.push(ctx.getImageData(xs[xi], 0, 1, H).data); } catch (e) {}
  }
  if (!cols.length) return null;
  var inked = new Array(H).fill(false);
  for (var y = 0; y < H; y++) {
    var r0 = cols[0][y * 4], g0 = cols[0][y * 4 + 1], b0 = cols[0][y * 4 + 2];
    var n = 0;
    for (var ci = 0; ci < cols.length; ci++) {
      var d = cols[ci];
      if (d[y * 4 + 3] < 128) continue;
      if (Math.abs(d[y * 4] - r0) > 40 || Math.abs(d[y * 4 + 1] - g0) > 40 ||
          Math.abs(d[y * 4 + 2] - b0) > 40) n++;
    }
    inked[y] = n >= 2;
  }
  var bands = [];
  var start = -1;
  for (var y2 = 0; y2 <= H; y2++) {
    var on = y2 < H && inked[y2];
    if (on && start < 0) start = y2;
    if (!on && start >= 0) { if (y2 - start >= 4) bands.push({ top: start, bottom: y2 }); start = -1; }
  }
  if (bands.length < 2) return null;
  var heights = bands.map(function (b) { return b.bottom - b.top; }).sort(function (a, b) { return a - b; });
  var typical = heights[Math.floor(heights.length / 2)];
  var gaps = [];
  for (var k = 1; k < bands.length; k++) {
    var g = bands[k].top - bands[k - 1].top;
    if (g >= typical * 0.9 && g <= typical * 2.5) gaps.push(g);
  }
  gaps.sort(function (a, b) { return a - b; });
  if (!gaps.length) return null;
  var pitch = gaps[Math.floor(gaps.length / 2)];
  var topInCanvas = -rect.top * scale;
  // 相位必须相对第一条墨迹带算，不能假设 canvas 的 y=0 就是行网格起点
  // （正文通常有顶部留白，第一条墨迹带不在 0）。
  var firstBand = bands[0].top;
  var phase = (((topInCanvas - firstBand) % pitch) + pitch) % pitch;
  return {
    pitch: pitch / scale,
    typical: typical / scale,
    topInCanvas: topInCanvas / scale,
    phase: phase / scale,
    bands: bands.length,
    canvasW: W,
    canvasH: H
  };
})()
`

interface CanvasLine {
  pitch: number
  typical: number
  topInCanvas: number
  phase: number
  bands: number
  canvasW: number
  canvasH: number
}

/** 量微信读书 canvas 正文的行网格；非 canvas 页面返回 null。 */
async function measureCanvasLines(el: WebviewElement): Promise<CanvasLine | null> {
  try {
    return (await el.executeJavaScript(CANVAS_LINE_SCRIPT)) as CanvasLine | null
  } catch {
    return null
  }
}

/** 读页面状态；delta 非空时先滚动再读。 */
async function measureLine(el: WebviewElement, delta: number | null): Promise<LineInfo | null> {
  try {
    const code = DOM_LINE_SCRIPT.replace('__DELTA__', delta === null ? 'null' : delta.toFixed(2))
    const out = (await el.executeJavaScript(code)) as LineInfo | null
    if (!out || !Number.isFinite(out.viewport) || out.viewport <= 0) return null
    if (!Number.isFinite(out.cssPitch) || out.cssPitch <= 0) {
      out.cssPitch = out.lineHeight > 6 ? out.lineHeight : 20 // 兜底行距
      out.linePitch = out.cssPitch
    }
    return out
  } catch (err) {
    noteLineSnap(`measure=err ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

/**
 * 一行模式：把网页实测行距换算成窗口高度（DIP）回报主进程。
 * 主进程看不到网页排版、写死高度会在不同缩放/字体下裁字，所以量一次真实行距。
 * CSS px → DIP 乘页面缩放：setZoomFactor(z) 下 1 CSS px 渲染为 z 个 DIP。
 */
async function fitOneLineWindow(): Promise<void> {
  if (!settings.lineSnap) return
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return
  try {
    const info = await measureLine(el, null)
    const pitch = info?.linePitch || info?.lineHeight || 0
    if (!Number.isFinite(pitch) || pitch < 6 || pitch > 400) return
    const height = Math.ceil(pitch * Math.max(0.1, settings.webZoom)) + 2
    window.api.debugLog(
      `[one-line] pitch=${pitch.toFixed(1)}css zoom=${settings.webZoom} -> ${height}dip src=${info?.source || '?'}`
    )
    await window.api.oneLineFit(height)
  } catch {
    /* 页面尚未就绪时忽略，dom-ready 会重试 */
  }
}

interface PixelLine {
  delta: number
  lineHeight: number
  linePitch: number
  bands: number
  topPx: number
  imgHeight: number
}

/**
 * 截屏找行：DOM 文字层不可见时的兜底（微信读书 canvas 渲染模式）。
 * 把 webview 截成图，按背景色差异找文字带；delta 单位是 CSS px。
 * 这是 08:17~08:27 实测能吸附的那套算法，保留其切行处理。
 */
async function measureLineByPixels(
  el: WebviewElement,
  viewportCss: number,
  overlayTop = 0,
  overlayBottom = 0,
  cssPitch = 0
): Promise<PixelLine | null> {
  if (!Number.isFinite(viewportCss) || viewportCss <= 0) return null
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
  // 窗口被屏幕边缘裁掉时 capturePage 可能只返回可见部分。按 webview 的实际
  // CSS 高度 × DPR 校正比例，避免把「图片像素」当成完整视口而滚过头。
  let hostH = 0
  try {
    hostH = el.getBoundingClientRect().height * (window.devicePixelRatio || 1)
  } catch { /* 忽略 */ }
  const scaleH =
    hostH > 0 && Math.abs(hostH - h) > Math.max(4, h * 0.06) ? hostH : h
  const pxPerCss = scaleH / viewportCss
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
  // 用不贴边的文字块估算正常行高（排除图片、分隔线）。窗口只有一行时
  // 所有块都贴边，inner 为空，退回全部块的中位数。
  const inner = bands
    .filter((b) => b.top > safeTop + 1 && b.bottom < safeBottom - 1)
    .map((b) => b.bottom - b.top)
    .sort((a, b) => a - b)
  const allHeights = bands.map((b) => b.bottom - b.top).sort((a, b) => a - b)
  const typical = inner.length
    ? inner[Math.floor(inner.length / 2)]
    : allHeights[Math.floor(allHeights.length / 2)]
  if (typical < 6) return null
  const cssPerPx = viewportCss / scaleH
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
  const gapPx = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0

  // 行距必须来自 DOM 实测的 CSS line-height（微信读书约 31.5）。
  // 旧版在只有一个文字带时拿「墨迹高度」当行距，导致「被切一半的字」
  // 反推出的切口永远是 0 → 腰斩的文字被当成已对齐，这正是截图里的现象。
  const rawPitch =
    cssPitch > 0 ? cssPitch * pxPerCss : gapPx > 0 ? gapPx : typical / 0.82
  const pitchPx = Math.min(Math.max(rawPitch, typical * 1.05), h)
  const linePitch = Math.min(pitchPx * cssPerPx, AUTO_SCROLL_MAX_LINE)
  // 中文字形墨迹高度约为行距的 0.8；用它判断贴顶的带是不是残片
  const expectedInk = Math.max(Math.min(typical, pitchPx * 0.9), pitchPx * 0.8)

  const top = bands[0]
  const topHeight = top.bottom - top.top
  const lineOf = (px: number): number =>
    Math.min((px > typical * 1.6 ? typical : px) * cssPerPx, AUTO_SCROLL_MAX_LINE)
  const result = (deltaImg: number, topPx: number): PixelLine => ({
    delta: Math.max(-viewportCss * 2, Math.min(deltaImg * cssPerPx, viewportCss * 2)),
    lineHeight: lineOf(topHeight),
    linePitch,
    bands: bands.length,
    topPx,
    imgHeight: h
  })

  // ① 有完整可见的文字带：整行已经在视口里，直接把它的顶边贴到视口顶部。
  //    视口高度 ≈ 1 行 + 余量，容得下一整行，不需要（也不能）再按相位推半行。
  const fullBands = bands.filter(
    (b) =>
      b.bottom - b.top >= expectedInk * 0.6 && b.bottom <= safeBottom - 1
  )
  if (fullBands.length) {
    const first = fullBands[0]
    // 带顶已经在视口顶部附近（行内 leading 的范围内）就算贴齐
    if (first.top <= safeTop + Math.max(3, pitchPx * 0.12)) return result(0, first.top)
    // 否则往下滚，把这条完整带推到视口顶部；位移不超过一行
    return result(Math.min(first.top - safeTop, pitchPx), first.top)
  }

  // ② 顶带贴着视口上沿：只露出下半截时墨迹高度明显小于预期，
  //    向上回滚「被切掉的部分」才能露出完整一行。
  if (top.top <= safeTop + 1) {
    if (topHeight < expectedInk * 0.85) {
      return result(-(expectedInk - topHeight), top.top)
    }
    return result(0, top.top)
  }

  // ③ 顶部有留白但带子不完整（下半被视口裁掉）：向下滚把它推到顶部
  return result(Math.min(top.top - safeTop, pitchPx), top.top)
}

/** 顶行是否已经贴齐。顶行只剩 ≤2px 残影时也认作对齐，避免字形框略高于行距时一直往上追。 */
function isLineAligned(state: LineInfo): boolean {
  if (!state.found || !Number.isFinite(state.lineTop)) return false
  if (Math.abs(state.lineTop) < 1) return true
  return state.lineTop < 0 && state.lineTop + state.lineHeight <= 2
}

/** 单次吸附：测量一次、滚一次、记录位置。没有状态机、没有复核重滚。 */
async function runLineSnap(): Promise<void> {
  if (lineSnapBusy) return
  if (settings.autoScroll || !settings.lineSnap) return
  if (document.visibilityState !== 'visible') return
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return
  // 只对微信读书正文页生效
  try {
    const url = el.getURL()
    if (url && /weread\.qq\.com/.test(url) && !/\/web\/reader\//.test(url)) return
  } catch { /* 忽略 */ }
  lineSnapBusy = true
  try {
    const state = await measureLine(el, null)
    if (!state) return
    if (state.cssPitch >= 8 && state.cssPitch <= 200) lastKnownPitch = state.cssPitch
    if (window.innerHeight > LINE_SNAP_MAX_HEIGHT) return
    // 用户正在滚：记下位置，等停稳（DOM / 截屏两条路共用）
    if (Number.isFinite(lineSnapLastScrollY) && Math.abs(state.scrollY - lineSnapLastScrollY) > 0.5) {
      lineSnapLastScrollY = state.scrollY
      lineSnapSettledY = Number.NaN
      return
    }
    lineSnapLastScrollY = state.scrollY
    // DOM 没找到可见文字行：微信读书 canvas 模式下正文画在 canvas 上，
    // DOM 文字层 display:none（getClientRects 全空）。
    if (!state.found || !Number.isFinite(state.lineTop)) {
      const now = Date.now()
      if (now - lineSnapPixelAt < 600) return
      lineSnapPixelAt = now

      // 首选：直接读微信读书正文 canvas 的像素，量出真实行距和当前相位。
      // canvas 是完整章节画布，不受"视口只有一行"限制，精度远高于截屏兜底。
      const cv = await measureCanvasLines(el)
      if (cv && cv.pitch >= 8 && cv.pitch <= 200 && cv.bands >= 2) {
        lastKnownPitch = cv.pitch
        // 相位 = 视口顶部落在当前行内已经走过多少。要让下一行的行顶贴到视口顶，
        // 需向下滚 (pitch - phase)；若相位很小则当前行基本贴顶，不动。
        let cvDelta = cv.pitch - cv.phase
        if (cv.phase < 2 || cv.pitch - cv.phase < 2) cvDelta = 0
        if (Math.abs(cvDelta) < 2) {
          lineSnapSettledY = state.scrollY
          noteLineSnap(
            `settled-cv y=${state.scrollY.toFixed(1)} vh=${state.viewport} pitch=${cv.pitch.toFixed(1)} phase=${cv.phase.toFixed(1)} bands=${cv.bands}`,
            true
          )
          return
        }
        if (state.scrollY === lineSnapSettledY) return
        const applied = await measureLine(el, cvDelta)
        const moved = !!applied && Math.abs(applied.scrollY - state.scrollY) > 0.5
        if (applied && moved) {
          lineSnapLastScrollY = applied.scrollY
          lineSnapSettledY = Number.NaN
        } else {
          lineSnapSettledY = state.scrollY
        }
        noteLineSnap(
          `snap-cv y=${state.scrollY.toFixed(1)} d=${cvDelta.toFixed(1)} -> ${applied?.scrollY.toFixed(1) ?? '?'} pitch=${cv.pitch.toFixed(1)} phase=${cv.phase.toFixed(1)} bands=${cv.bands}`,
          true
        )
        return
      }

      // 兜底：canvas 也量不到时用截屏分析（真实行距来自 lastKnownPitch）
      const px = await measureLineByPixels(el, state.viewport, 0, 0, lastKnownPitch)
      if (!px) {
        noteLineSnap(
          `no line y=${state.scrollY.toFixed(1)} vh=${state.viewport} roots=${state.roots ?? 0} scanned=${state.scanned ?? 0} rects=${state.rects ?? 0} canvas=${state.canvas || '-'} rej=${state.rej || '-'} first=${state.first || '-'} scroller=${state.scroller || '?'}`
        )
        return
      }
      if (Math.abs(px.delta) < 0.75) {
        lineSnapSettledY = state.scrollY
        noteLineSnap(
          `settled-px y=${state.scrollY.toFixed(1)} vh=${state.viewport} top=${px.topPx}/${px.imgHeight} line=${px.lineHeight.toFixed(1)} pitch=${px.linePitch.toFixed(1)} bands=${px.bands}`,
          true
        )
        return
      }
      if (state.scrollY === lineSnapSettledY) return
      const delta = Math.max(-state.viewport, Math.min(px.delta, state.viewport))
      const applied = await measureLine(el, delta)
      const moved = !!applied && Math.abs(applied.scrollY - state.scrollY) > 0.5
      if (applied && moved) {
        lineSnapLastScrollY = applied.scrollY
        lineSnapSettledY = Number.NaN
      } else {
        lineSnapSettledY = state.scrollY
      }
      noteLineSnap(
        `snap-px y=${state.scrollY.toFixed(1)} vh=${state.viewport} d=${delta.toFixed(1)} -> ${applied?.scrollY.toFixed(1) ?? '?'} top=${px.topPx}/${px.imgHeight} line=${px.lineHeight.toFixed(1)} pitch=${px.linePitch.toFixed(1)} bands=${px.bands} canvas=${state.canvas || '-'}`,
        true
      )
      return
    }
    // 已贴齐（顶行顶边距视口顶部 <1px）：锁定位置停手，不再重复滚
    if (isLineAligned(state)) {
      lineSnapSettledY = state.scrollY
      noteLineSnap(
        `settled y=${state.scrollY.toFixed(1)} top=${state.lineTop.toFixed(1)} line=${state.lineHeight.toFixed(1)} pitch=${state.linePitch.toFixed(1)} src=${state.source || '?'} say="${state.label || ''}"`
      )
      return
    }
    // 位置没变且上次已贴齐：不用再动
    if (state.scrollY === lineSnapSettledY) return
    // 选离视口顶部最近的行边界：
    // - 顶行完整但在下方（lineTop>0）：往下滚 lineTop 把它贴顶。
    // - 顶行被切（lineTop<0）：切得少就回滚 -lineTop 露全；切得多就滚到下一行 nextTop。
    // 单次位移限制在一个视口内。
    let target = state.lineTop
    if (state.lineTop < 0 && Number.isFinite(state.nextTop) && state.nextTop > 0) {
      target = Math.abs(state.lineTop) <= Math.abs(state.nextTop) ? state.lineTop : state.nextTop
    }
    const delta = Math.max(-state.viewport, Math.min(target, state.viewport))
    const applied = await measureLine(el, delta)
    const moved = !!applied && Math.abs(applied.scrollY - state.scrollY) > 0.5
    if (applied && moved) {
      lineSnapLastScrollY = applied.scrollY
      lineSnapSettledY = isLineAligned(applied) ? applied.scrollY : Number.NaN
    } else {
      // 滚不动（已在文档顶端/被页面钳制）：接受当前位置，避免每 400ms 空滚一次。
      lineSnapSettledY = state.scrollY
    }
    noteLineSnap(
      `snap y=${state.scrollY.toFixed(1)} top=${state.lineTop.toFixed(1)} next=${state.nextTop.toFixed(1)} d=${delta.toFixed(1)} -> ${applied?.scrollY.toFixed(1) ?? '?'} top2=${applied?.found ? applied.lineTop.toFixed(1) : 'none'} line=${state.lineHeight.toFixed(1)} pitch=${state.linePitch.toFixed(1)} roots=${state.roots ?? 0} scanned=${state.scanned ?? 0} rects=${state.rects ?? 0} src=${state.source || '?'} say="${state.label || ''}"`,
      true
    )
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
      // DOM 路径不返回遮挡补偿（overlayTop/overlayBottom），按完整视口找行
      const px = await measureLineByPixels(
        el,
        dom?.viewport || window.innerHeight || 600,
        0,
        0,
        dom?.cssPitch || 0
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

/** 工具条上的去背景开关。 */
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
  } else if (command === 'one-line-on') {
    // 一行模式：收起工具条把整窗留给网页，并按真实行距把窗口压到一行高
    setToolbarVisible(false)
    void fitOneLineWindow()
  } else if (command === 'one-line-off') {
    // 退出专注模式：恢复工具条
    setToolbarVisible(true)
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

/** 把去背景的样式与画布覆盖层同步到网页；关闭时两条脚本各自清理还原。 */
async function syncTextOnly(): Promise<void> {
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return
  const enabled = settings.textOnly
  const [r, g, b] = hexToRgb(settings.textOnlyColor)
  const payload = JSON.stringify({
    enabled,
    cmd: enabled ? 'apply' : 'stop',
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

/** dom-ready 里注册的延时任务，组件卸载时统一清掉，避免销毁后仍操作 webview */
const domReadyTimers: number[] = []

function clearDomReadyTimers(): void {
  for (const timer of domReadyTimers) window.clearTimeout(timer)
  domReadyTimers.length = 0
}

function onDomReady(): void {
  applyZoom()
  syncTextOnly()
  syncWereadUi()
  hideWebScrollbar()
  resetLineSnapState()
  scheduleLineSnap(250)
  // 网页字体/图片加载完排版还会变，1.5 秒后再校准一次
  domReadyTimers.push(window.setTimeout(() => scheduleLineSnap(0), 1500))
  // 重启/切网页时主进程的 one-line-on 命令可能早于这里的监听器注册，
  // dom-ready 是页面可测的可靠时机，补一次压窗
  if (settings.lineSnap) {
    domReadyTimers.push(window.setTimeout(() => void fitOneLineWindow(), 400))
  }
  // 站内跳转后旧脚本随页面消失，重新注入并按当前设置启动
  if (settings.autoScroll && !autoScrollPaused) void startAutoScroll()
  domReadyTimers.push(
    window.setTimeout(() => {
      if (settings.autoScroll && !autoScrollPaused) void refreshAutoScrollSpeed()
    }, 1500)
  )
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
  if (settings.lineSnap) window.setTimeout(() => void fitOneLineWindow(), 350)
})

watch(
  () => [settings.textOnly, settings.textOnlyColor, settings.textOnlyOpacity] as const,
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
      // 兜底：命令通道丢消息时也能压窗（重复调用是幂等的）
      window.setTimeout(() => void fitOneLineWindow(), 250)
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
  disposeCommand = window.api.onCommand(onCommand)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', onResize)
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (settings.lineSnap) {
    startLineSnapPolling()
    window.setTimeout(() => void fitOneLineWindow(), 600)
  }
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
  clearDomReadyTimers()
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
      background: settings.textOnly ? 'transparent' : 'var(--paper)'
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
      <div v-if="toolbarVisible" class="toolbar-stack">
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
              <span class="toolbar-label">去背景</span>
              <button class="switch" :class="{ on: settings.textOnly }" type="button" role="switch" :aria-checked="settings.textOnly" title="开启后隐藏网页背景，保留图片等内容" @click="toggleTextOnly" />
              <template v-if="settings.textOnly">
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
