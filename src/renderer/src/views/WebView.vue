<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import ResizeEdges from '../components/ResizeEdges.vue'
import WindowChrome from '../components/WindowChrome.vue'
import { settings, updateSettings } from '../store'
import { MOBILE_UA, OPACITY_MAX, OPACITY_MIN } from '../../../shared'
import type { WindowCommand } from '../../../shared'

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
    // 按背景到最亮/最暗墨色的完整动态范围还原覆盖率；缩小分母会把抗锯齿边缘
    // 提前推成实心像素，使透明背景上的画布文字看起来变粗。
    var range = darkBg ? 255 - bg : bg;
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
/** 收起状态下展开箭头的显隐：露出 1 秒后淡出，鼠标进入窗口/移到箭头上再显示。 */
const handleRevealed = ref(true)
let handleHideTimer: number | undefined
const compact = ref(false)
const userAgent = computed(() => (settings.userAgent === 'mobile' ? MOBILE_UA : ''))
// 窄窗口时工具条启动即收起
const autoHide = computed(() => compact.value)

function onResize(): void {
  compact.value = window.innerWidth < 560
  // 窗口尺寸变化会改变可视行数，停稳后重新测量两端行边界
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

/** 收起状态下延迟隐藏悬浮按钮（默认 1 秒）。 */
function scheduleHandleHide(delay = 1000): void {
  clearHandleHideTimer()
  handleHideTimer = window.setTimeout(() => {
    handleRevealed.value = false
    handleHideTimer = undefined
  }, delay)
}

/** 收起工具条时先让悬浮按钮露出 1 秒，到点自动淡出。 */
function beginCollapsedHandle(): void {
  handleRevealed.value = true
  scheduleHandleHide()
}

/** 鼠标进入窗口或移到悬浮按钮上：重新显示并重新开始 1 秒倒计时。 */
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

/** 单行专注展开工具条时给窗口增加标题栏高度，收起后恢复实测行高。 */
function setToolbarVisible(visible: boolean): void {
  if (toolbarVisible.value === visible) return
  toolbarVisible.value = visible
  if (settings.lineSnap && oneLineHeightDip > 0) {
    void window.api.oneLineFit(oneLineHeightDip, visible ? 34 : 0)
  }
  if (visible) clearHandleHideTimer()
  else beginCollapsedHandle()
  // 工具条展开/收起会改变网页可视高度，停稳后重新按行边界凑整行
  scheduleLineSnap(450)
}

function toggleToolbar(): void {
  setToolbarVisible(!toolbarVisible.value)
}

watch(autoHide, (value) => {
  if (settings.lineSnap) return
  setToolbarVisible(!value)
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

/** 强制结束把手拖动。松开事件可能丢失（窗口隐藏、失焦、指针捕获被系统取消），
 *  dragState 一旦残留，之后不按键移动鼠标也会一直拖着窗口走——表现为
 *  「没拖动窗口却自己跑」。凡是拖动可能被外力打断的地方都调用它。 */
function endHandleDrag(): void {
  dragState = null
}

function onHandlePointerMove(event: PointerEvent): void {
  if (!dragState || dragState.pointerId !== event.pointerId) return
  // 松开事件丢失时的兜底：真实鼠标移动事件自带按键状态，没有左键按着
  // 就说明这次拖动早已结束，立即停手，绝不继续挪窗口。
  if ((event.buttons & 1) === 0) {
    endHandleDrag()
    return
  }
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

/** 指针捕获被系统收走（元素隐藏、焦点切换等）：此后松开事件不会再回到把手，
 *  立刻结束拖动，避免 dragState 残留。 */
function onHandleLostCapture(): void {
  endHandleDrag()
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

/**
 * 整行吸附：测量网页中的相邻文字行，再把完整的一行对齐到窗口顶部。
 *
 * 微信读书正文有真实 DOM 文字节点时用 getClientRects()；canvas 正文回退截屏。
 * 关键点：
 * - 扫描所有与视口相交的 .readerChapterContent（预渲染会存在多个容器，
 *   querySelector 只取第一个容易命中加载中/隐藏容器），失败回退 .readerContent/body。
 * - 顶行被切掉一半时 rect.top 是负数，这是有效结果：lineTop<0 表示要往回滚露出整行，
 *   不能再当成“没找到行”。
 * - 排除 fixed/sticky 悬浮 UI 与已知微信读书工具栏，避免把顶栏文字当正文。
 * - 方向键和校正直接定位行边界，避免平滑滚动经过半行时被单行窗口裁切。
 */

const LINE_SNAP_POLL_MS = 400

interface LineInfo {
  viewport: number
  scrollY: number
  found: boolean
  lineTop: number
  nextTop: number
  lineHeight: number
  linePitch: number
  cssPitch: number
  arrowAt?: number
  source?: string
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

  var G = window.__webpageSettingSnap;
  if (!G) G = window.__webpageSettingSnap = {};
  G.arrowEnabled = __ARROW_ENABLED__;
  if (!G.arrowHandler) {
    G.arrowHandler = function (event) {
      if (!G.arrowEnabled || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (location.hostname !== 'weread.qq.com' || location.pathname.indexOf('/web/reader/') < 0) return;
      var active = document.activeElement;
      if (active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return;
      if (!G.navigateLine || !G.navigateLine(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', G.arrowHandler, true);
  }
  if (G.pageUrl !== location.href) {
    G.pageUrl = location.href;
    G.scroller = null;
    G.pixelPitch = 0;
    G.arrowAt = 0;
    G.arrowSequence = (G.arrowSequence || 0) + 1;
  }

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
  var scrollerVisible = false;
  if (scroller && scroller.isConnected) {
    var scrollStyle = window.getComputedStyle(scroller);
    var scrollRect = scroller.getBoundingClientRect();
    scrollerVisible = scrollStyle.display !== 'none' && scrollStyle.visibility !== 'hidden'
      && (scroller === document.scrollingElement || (scrollRect.bottom > 0 && scrollRect.top < vh));
  }
  if (!scrollerVisible || scroller.scrollHeight - scroller.clientHeight < 1) {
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

  function eachNearbyText(root, minY, maxY, visit) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: function (candidate) {
        if (candidate.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
        var rect = candidate.getBoundingClientRect();
        if (rect.bottom <= minY || rect.top >= maxY) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      }
    });
    var node, count = 0;
    while ((node = walker.nextNode()) && count < 4000) {
      count++;
      visit(node);
    }
  }

  var bestTop = Infinity, bestBottom = -Infinity, bestH = 0, bestNode = null;
  var tops = [];

  /** 收集文本节点的矩形 top；顶行被切时的负 top 也是有效结果。 */
  function consider(node) {
    if (!node || node.nodeType !== 3) return;
    var tx = node.nodeValue;
    if (!tx || !tx.trim()) return;
    if (!visibleNode(node)) return;
    if (isUiNode(node)) return;
    var pe = node.parentElement;
    if (!pe) return;
    var pr;
    try { pr = pe.getBoundingClientRect(); } catch (e) { return; }
    if (pr.bottom <= 0.5 || pr.top >= vh - 0.5) return;
    var rg = document.createRange();
    try { rg.selectNodeContents(node); } catch (e) { return; }
    var rects;
    try { rects = rg.getClientRects(); } catch (e) { return; }
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i];
      if (r.height < 6 || r.width < 2) continue;
      if (r.bottom <= 0.5 || r.top >= vh - 0.5) continue;
      // 顶行被切掉一半时 r.top 是负数——这是有效结果，交给调用方滚动对齐。
      if (r.top < bestTop - 0.75) { bestTop = r.top; bestBottom = r.bottom; bestH = r.height; bestNode = pe; }
      else if (Math.abs(r.top - bestTop) <= 8) {
        bestTop = Math.min(bestTop, r.top);
        bestBottom = Math.max(bestBottom, r.bottom);
        bestH = bestBottom - bestTop;
      }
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

  // 跳过视口外的整段，长章节靠后的文字仍能被找到。
  function scanRoot(root) {
    if (!root) return;
    eachNearbyText(root, 0.5, vh - 0.5, consider);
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

  // 行距 = 相邻行顶边间距的众数，而不是最上面两行的间距。
  // 顶行与第二行之间可能隔着段落间距、标题或漏采的一行（实测拿到 55px，
  // 而正文行距是 31.5px），拿它当行距会把单行窗口撑成两行。
  var gaps = [];
  for (var gi = 1; gi < lineTops.length; gi++) gaps.push(lineTops[gi] - lineTops[gi - 1]);
  gaps.sort(function (a, b) { return a - b; });
  var measuredPitch = 0, bestCount = 0;
  for (var gj = 0; gj < gaps.length; gj++) {
    var run = 1;
    while (gj + run < gaps.length && gaps[gj + run] - gaps[gj] <= 3) run++;
    if (gaps[gj] >= 6 && run > bestCount) { bestCount = run; measuredPitch = gaps[gj]; }
    gj += run - 1;
  }
  var pitch = measuredPitch >= 6 && measuredPitch <= 400 ? measuredPitch : 0;
  // 视口里只有两行（只量到一个间距）时，无法区分「行距」和「段落间距/漏采」：
  // 沿正文祖先取 CSS line-height 交叉校验，差距过大就信 line-height。
  var cssLine = 0;
  for (var ancestor = bestNode, depth = 0; ancestor && depth < 12 && !cssLine; ancestor = ancestor.parentElement, depth++) {
    try {
      var style = window.getComputedStyle(ancestor);
      if (style.display === 'inline') continue;
      var lineHeight = parseFloat(style.lineHeight);
      if (lineHeight >= 12 && lineHeight <= 400) cssLine = lineHeight;
    } catch (e) {}
  }
  var bodyPitch = 0;
  var paragraphs = document.querySelectorAll('.readerChapterContent p');
  for (var pi = 0; pi < paragraphs.length && pi < 40; pi++) {
    var paragraph = paragraphs[pi];
    if (!paragraph.textContent || paragraph.textContent.trim().length < 20) continue;
    var paragraphLine = parseFloat(window.getComputedStyle(paragraph).lineHeight);
    if (paragraphLine >= 12 && paragraphLine <= 400) { bodyPitch = paragraphLine; break; }
  }
  if (pitch && bestCount < 2 && cssLine && pitch > cssLine * 1.5) pitch = 0;
  // 单行视口看不到下一行时，沿正文祖先寻找实际行高，避免把 inline 字形高度当行距。
  if (!pitch) pitch = cssLine;
  if (bodyPitch && (!pitch || Math.abs(pitch - bodyPitch) > bodyPitch * 0.2)) pitch = bodyPitch;
  if (!(pitch >= 6)) pitch = bestH || 20;

  // 下一行的 top：顶行被切掉大半时，滚到下一整行比往回滚更符合阅读方向。
  var nextTop = lineTops.length > 1 ? lineTops[1] : lineTop + pitch;
  G.navigateLine = function (key) {
    if (!scroller.isConnected || G.scroller !== scroller) return false;
    var candidates = [];
    for (var rootIndex = 0; rootIndex < roots.length; rootIndex++) {
      eachNearbyText(roots[rootIndex], -vh, vh * 2, function (textNode) {
        if (!textNode.nodeValue || !textNode.nodeValue.trim() || !visibleNode(textNode) || isUiNode(textNode)) return;
        var range = document.createRange();
        range.selectNodeContents(textNode);
        var pieces = range.getClientRects();
        for (var pieceIndex = 0; pieceIndex < pieces.length; pieceIndex++) {
          var piece = pieces[pieceIndex];
          if (piece.height < 6 || piece.width < 2 || piece.top < -vh || piece.top > vh * 2) continue;
          candidates.push({ top: piece.top, bottom: piece.bottom, range: range, index: pieceIndex });
        }
      });
    }
    candidates.sort(function (a, b) { return a.top - b.top; });
    var lines = [];
    for (var candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
      var candidate = candidates[candidateIndex];
      var last = lines[lines.length - 1];
      if (last && candidate.top - last.top <= 8) {
        last.bottom = Math.max(last.bottom, candidate.bottom);
      } else {
        lines.push(candidate);
      }
    }
    if (!lines.length) {
      if (!(G.pixelPitch > 0)) return false;
      var pixelStart = readY();
      scrollToY(pixelStart + (key === 'ArrowDown' ? G.pixelPitch : -G.pixelPitch));
      if (Math.abs(readY() - pixelStart) < 0.5) return false;
      G.arrowSequence = (G.arrowSequence || 0) + 1;
      G.arrowAt = Date.now();
      return true;
    }
    var currentIndex = -1;
    for (var lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      if (lines[lineIndex].top <= 1) currentIndex = lineIndex;
      else break;
    }
    if (currentIndex < 0 && lines[0].top < Math.max(12, pitch * 0.5)) currentIndex = 0;
    var targetIndex = currentIndex + (key === 'ArrowDown' ? 1 : -1);
    if (targetIndex < 0 || targetIndex >= lines.length) return false;
    var target = lines[targetIndex];
    var startY = readY();
    scrollToY(startY + target.top);
    if (Math.abs(readY() - startY) < 0.5) return false;
    var landedY = readY();
    var sequence = G.arrowSequence = (G.arrowSequence || 0) + 1;
    G.arrowAt = Date.now();
    requestAnimationFrame(function () {
      if (G.arrowSequence !== sequence || G.scroller !== scroller || Math.abs(readY() - landedY) > 1) return;
      if (!target.range.startContainer.isConnected || !visibleNode(target.range.startContainer)) return;
      var rect = target.range.getClientRects()[target.index];
      if (rect && Math.abs(rect.top) > 0.75) scrollToY(readY() + rect.top);
    });
    return true;
  };

  return {
    viewport: vh,
    scrollY: y,
    found: !!bestNode,
    lineTop: lineTop,
    nextTop: nextTop,
    lineHeight: bestH,
    linePitch: pitch,
    cssPitch: bodyPitch || cssLine || 0,
    arrowAt: G.arrowAt || 0,
    source: source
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

function resetLineSnapState(): void {
  lineSnapLastScrollY = Number.NaN
  lineSnapSettledY = Number.NaN
  lineSnapBusy = false
}

/** 读页面状态；delta 非空时先滚动再读。 */
async function measureLine(
  el: WebviewElement,
  delta: number | null
): Promise<LineInfo | null> {
  try {
    const code = DOM_LINE_SCRIPT
      .replace('__DELTA__', delta === null ? 'null' : delta.toFixed(2))
      .replace('__ARROW_ENABLED__', String(settings.lineSnap && !settings.autoScroll))
    const out = (await el.executeJavaScript(code)) as LineInfo | null
    if (!out || !Number.isFinite(out.viewport) || out.viewport <= 0) return null
    if (out.found && (!Number.isFinite(out.cssPitch) || out.cssPitch <= 0)) {
      out.cssPitch = out.lineHeight > 6 ? out.lineHeight : 20 // 兜底行距
      out.linePitch = out.cssPitch
    }
    return out
  } catch (err) {

    return null
  }
}

let oneLineHeightDip = 0
let oneLinePitchCss = 0
const visibleLineHeight = ref(0)

function prepareOneLineMeasurement(fontChanged = false): void {
  oneLineHeightDip = 0
  visibleLineHeight.value = 0
  if (fontChanged) oneLinePitchCss = 0
  void window.api.oneLineFit(200)
}

/**
 * 单行专注：把网页实测行距换算成窗口高度（DIP）回报主进程。
 * 主进程看不到网页排版、写死高度会在不同缩放/字体下裁字，所以量一次真实行距。
 * CSS px → DIP 乘页面缩放：setZoomFactor(z) 下 1 CSS px 渲染为 z 个 DIP。
 */
async function fitOneLineWindow(): Promise<void> {
  if (!settings.lineSnap) return
  const el = webview.value
  if (!el || typeof el.executeJavaScript !== 'function') return
  try {
    const url = el.getURL()
    if (url && /weread\.qq\.com/.test(url) && !/\/web\/reader\//.test(url)) {
      oneLineHeightDip = 0
      oneLinePitchCss = 0
      visibleLineHeight.value = 0
      await window.api.oneLineFit(null)
      return
    }
    const info = await measureLine(el, null)
    const pixels = info && !info.found ? await measureLineByPixels(el, info.viewport, oneLinePitchCss || info.cssPitch) : null
    const measuredPitch = info?.found ? info.linePitch || info.lineHeight : pixels?.linePitch || pixels?.lineHeight || 0
    const isWereadReader = /weread\.qq\.com\/web\/reader\//.test(url)
    const pitch = isWereadReader && oneLinePitchCss > 0 ? oneLinePitchCss : measuredPitch
    if (!Number.isFinite(pitch) || pitch < 6 || pitch > 400) return
    if (isWereadReader && oneLinePitchCss === 0) oneLinePitchCss = pitch
    // 顶行已贴齐视口顶部（runLineSnap 负责），可见高度 = 一个行距即可完整容纳该行；
    // 行距比字形高度还小时（负行距排版）至少露出完整字形。
    const ink = info?.found ? info.lineHeight : pixels?.lineHeight || 0
    const cssHeight = Math.max(pitch, Number.isFinite(ink) ? ink : 0)
    const height = Math.ceil(cssHeight * Math.max(0.1, settings.webZoom)) + 2
    // 窗口缩成一行后，截图只含残余字形；它不能再用于缩小已量出的完整行距。
    if (oneLineHeightDip > 0 && height < oneLineHeightDip * 0.7) return
    // Windows 可能将窗口抬高到 36 DIP。正文单独裁到行距，避免窗口底边露出下一行。
    visibleLineHeight.value = Math.max(Math.ceil(ink * settings.webZoom), Math.floor(pitch * settings.webZoom))
    oneLineHeightDip = height
    window.api.debugLog(
      `[one-line] pitch=${pitch.toFixed(1)}css ink=${ink.toFixed(1)}css zoom=${settings.webZoom} -> ${height}dip src=${info?.source || '?'}`
    )
    await window.api.oneLineFit(height, toolbarVisible.value ? 34 : 0)
    if (isWereadReader) {
      await el.executeJavaScript(`if (window.__webpageSettingSnap) window.__webpageSettingSnap.pixelPitch = ${pitch}`)
    }
  } catch {
    /* 页面尚未就绪时忽略，dom-ready 会重试 */
  }
}

interface PixelLine {
  delta: number
  lineHeight: number
  linePitch: number
}

/**
 * 截屏找行：DOM 文字层不可见时的兜底（微信读书 canvas 渲染模式）。
 * 把 webview 截成图，按背景色差异找文字带；delta 单位是 CSS px。
 * 这是 08:17~08:27 实测能吸附的那套算法，保留其切行处理。
 */
async function measureLineByPixels(
  el: WebviewElement,
  viewportCss: number,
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
  // webview 始终按完整视口截（无额外遮挡补偿）
  const safeTop = 0
  const safeBottom = h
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
  // 用不贴边的文字块估算正常行高（排除图片、分隔线）。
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
  const top = bands[0]
  const topHeight = top.bottom - top.top
  const lineOf = (px: number): number =>
    Math.min((px > typical * 1.6 ? typical : px) * cssPerPx, AUTO_SCROLL_MAX_LINE)
  if (top.top > safeTop + 1) {
    // 顶部有留白，把第一块贴到顶部
    return {
      delta: (top.top - safeTop) * cssPerPx,
      lineHeight: lineOf(topHeight),
      linePitch
    }
  }
  // 顶块贴着顶边：用第二块顶边反推上一行被切掉多少
  let cutPx = Number.NaN
  if (bands.length >= 2) {
    const d1 = bands[1].top - safeTop
    if (Math.abs(d1 - pitchPx) <= pitchPx * 0.25) cutPx = pitchPx - d1
  }
  if (Number.isFinite(cutPx) && Math.abs(cutPx) <= 1.5) {
    return { delta: 0, lineHeight: lineOf(topHeight), linePitch }
  }
  if (Number.isFinite(cutPx) && cutPx < pitchPx * 0.5) {
    // 切掉不到一半：往回滚一点把这一行露全
    return {
      delta: -cutPx * cssPerPx,
      lineHeight: lineOf(topHeight),
      linePitch
    }
  }
  if (topHeight < typical * 0.65 || (Number.isFinite(cutPx) && cutPx >= pitchPx * 0.5)) {
    // 顶行被切掉一半以上：把下一整行贴到顶部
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
        linePitch
      }
    }
    if (Number.isFinite(cutPx)) {
      return {
        delta: -cutPx * cssPerPx,
        lineHeight: lineOf(topHeight),
        linePitch
      }
    }
    return null
  }
  // 没有下一行就无法判断贴边文字是否只露出半行，不能把它锁定为已对齐。
  if (!Number.isFinite(cutPx)) return null
  return { delta: 0, lineHeight: lineOf(topHeight), linePitch }
}

/** 只有顶行边界真正贴齐时才停止；可见的残行仍需继续校正。 */
function isLineAligned(state: LineInfo): boolean {
  if (!state.found || !Number.isFinite(state.lineTop)) return false
  return Math.abs(state.lineTop) < 0.75
}

/** 测量正文行边界，滚动对齐顶行并裁掉底部未完整显示的行。 */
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
    // 用户正在滚：记下位置，等停稳（DOM / 截屏两条路共用）
    if (Number.isFinite(lineSnapLastScrollY) && Math.abs(state.scrollY - lineSnapLastScrollY) > 0.5 && Date.now() - (state.arrowAt || 0) > 600) {
      lineSnapLastScrollY = state.scrollY
      lineSnapSettledY = Number.NaN
      return
    }
    lineSnapLastScrollY = state.scrollY
    if (state.found) {
      const visible = Math.max(
        Math.ceil(state.lineHeight * settings.webZoom),
        Math.floor(state.linePitch * settings.webZoom)
      )
      if (Math.abs(visible - visibleLineHeight.value) > 1) void fitOneLineWindow()
    }
    // DOM 没找到可见文字行：微信读书 canvas 模式下正文画在 canvas 上，
    // DOM 文字层 display:none（getClientRects 全空）。
    if (!state.found || !Number.isFinite(state.lineTop)) {
      const now = Date.now()
      if (now - lineSnapPixelAt < 600 && now - (state.arrowAt || 0) > 600) return
      lineSnapPixelAt = now

      // 当前视口能看到相邻行，直接从截图量行距；隐藏的 DOM 文字层行距不可靠。
      const px = await measureLineByPixels(el, state.viewport, oneLinePitchCss || state.cssPitch)
      if (!px) {

        return
      }
      if (Math.abs(px.delta) < 0.75) {
        lineSnapSettledY = state.scrollY

        return
      }
      if (state.scrollY === lineSnapSettledY) return
      const target = px.delta < 0 && state.scrollY + px.delta < 0.5
        ? px.linePitch + px.delta
        : px.delta
      const delta = Math.max(-state.viewport, Math.min(target, state.viewport))
      await measureLine(el, delta)
      lineSnapLastScrollY = Number.NaN
      lineSnapSettledY = Number.NaN

      return
    }
    // 已贴齐（顶行顶边距视口顶部 <1px）：锁定位置停手，不再重复滚
    if (isLineAligned(state)) {
      lineSnapSettledY = state.scrollY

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
      if (state.scrollY + target < 0.5) target = state.nextTop
    }
    const delta = Math.max(-state.viewport, Math.min(target, state.viewport))
    await measureLine(el, delta)
    lineSnapLastScrollY = Number.NaN
    lineSnapSettledY = Number.NaN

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

function disableLineArrowKeys(): void {
  void webview.value?.executeJavaScript('if (window.__webpageSettingSnap) window.__webpageSettingSnap.arrowEnabled = false').catch(() => {})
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
      // DOM 路径拿不到整屏行距时，按完整视口找行
      const px = await measureLineByPixels(
        el,
        dom?.viewport || window.innerHeight || 600,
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

function toggleTextOnly(): void {
  void updateSettings({ textOnly: !settings.textOnly })
}

function toggleLineSnap(): void {
  void updateSettings({ lineSnap: !settings.lineSnap })
}

function toggleAutoScroll(): void {
  void updateSettings({ autoScroll: !settings.autoScroll })
}

const HISTORY_KEY = 'webpage-setting-history'

/** 阅读窗口与首页共享同源存储，导航时更新「继续阅读」记录。 */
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
  resetLineSnapState()
  // 站内切章会保留旧章节节点，旧滚动容器仍 connected，必须重新定位当前正文。
  void webview.value?.executeJavaScript('if (window.__webpageSettingSnap) window.__webpageSettingSnap.scroller = null').catch(() => {})
  scheduleLineSnap(300)
  if (settings.lineSnap) {
    prepareOneLineMeasurement()
    domReadyTimers.push(window.setTimeout(() => void fitOneLineWindow(), 500))
    domReadyTimers.push(window.setTimeout(() => void fitOneLineWindow(), 1500))
  }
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
  } else if (command === 'boss') {
    // 窗口即将隐藏，收不到后续的松开事件：先结束可能进行中的拖动
    endHandleDrag()
    setToolbarVisible(false)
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
  } else if (command === 'refresh-line') {
    if (settings.lineSnap) {
      prepareOneLineMeasurement(true)
      resetLineSnapState()
      scheduleLineSnap(100)
      domReadyTimers.push(window.setTimeout(() => void fitOneLineWindow(), 300))
      domReadyTimers.push(window.setTimeout(() => {
        void fitOneLineWindow()
        scheduleLineSnap(0)
      }, 1200))
    }
  } else if (command === 'refresh-weread-ui') {
    syncWereadUi()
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
  if (settings.lineSnap) {
    prepareOneLineMeasurement(true)
    window.setTimeout(() => void fitOneLineWindow(), 350)
  }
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
      setToolbarVisible(false)
      resetLineSnapState()
      startLineSnapPolling()
      scheduleLineSnap(100)
      // 兜底：命令通道丢消息时也能压窗（重复调用是幂等的）
      window.setTimeout(() => void fitOneLineWindow(), 250)
    } else {
      stopLineSnapPolling()
      disableLineArrowKeys()
    }
    syncWereadUi()
  }
)

// 自动播放开关：开时注入滚动脚本，关时停掉并把当前行贴回顶部
watch(
  () => settings.autoScroll,
  (enabled) => {
    if (enabled) {
      disableLineArrowKeys()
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
  if (autoHide.value || settings.lineSnap) {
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
    style="background: transparent"
    @mouseenter="revealHandle"
    @mousemove="revealHandle"
    @mouseleave="onWindowMouseLeave"
  >
    <!-- 单行模式将移动把手放在下拉按钮旁，避免拖动热区覆盖正文。 -->
    <div v-if="!toolbarVisible" class="drag-strip" :class="{ 'is-one-line': settings.lineSnap }">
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
        @lostpointercapture="onHandleLostCapture"
        @click="onHandleClick"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <div
        v-if="settings.lineSnap"
        class="window-move-grip is-hidden"
        :class="{ 'is-faded': !handleRevealed }"
        title="按住拖动窗口"
        @pointerenter="revealHandle"
        @pointerleave="onHandlePointerLeave"
        @pointerdown="onHandlePointerDown"
        @pointermove="onHandlePointerMove"
        @pointerup="onHandlePointerUp"
        @pointercancel="onHandlePointerCancel"
        @lostpointercapture="onHandleLostCapture"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M6 8h12M6 12h12M6 16h12" />
        </svg>
      </div>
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
          <template #actions>
            <div class="chrome-control chrome-opacity">
              <span>阅读透明度</span>
              <input type="range" :min="OPACITY_MIN" :max="OPACITY_MAX" step="0.01" :value="settings.opacity" aria-label="阅读透明度" @input="updateSettings({ opacity: Number(($event.target as HTMLInputElement).value) })" />
            </div>
            <div class="chrome-control">
              <span>去背景</span>
              <button class="switch" :class="{ on: settings.textOnly }" type="button" role="switch" :aria-checked="settings.textOnly" aria-label="去背景" @click="toggleTextOnly" />
            </div>
            <div class="chrome-control">
              <span>单行专注</span>
              <button class="switch" :class="{ on: settings.lineSnap }" type="button" role="switch" :aria-checked="settings.lineSnap" aria-label="单行专注" @click="toggleLineSnap" />
            </div>
            <div class="chrome-control">
              <span>自动滚动</span>
              <button class="switch" :class="{ on: settings.autoScroll }" type="button" role="switch" :aria-checked="settings.autoScroll" aria-label="自动滚动" @click="toggleAutoScroll" />
            </div>
          </template>
        </WindowChrome>
      </div>
    </Transition>

    <div class="win-body" :style="{
      opacity: settings.opacity,
      maxHeight: settings.lineSnap && visibleLineHeight ? visibleLineHeight + 'px' : undefined,
      overflow: settings.lineSnap ? 'hidden' : undefined
    }">
      <webview
        ref="webview"
        class="reading-webview"
        :src="initialSrc"
        :useragent="userAgent"
        allowpopups
        :style="{
          background: settings.textOnly ? 'transparent' : 'var(--white)',
          minHeight: settings.lineSnap ? '320px' : '0'
        }"
        @dom-ready="onDomReady"
        @did-navigate="onNavigated"
        @did-navigate-in-page="onNavigated"
        @did-fail-load="onLoadFail"
        @did-start-loading="onStartLoading"
        @did-stop-loading="onStopLoading"
      />
      <div v-if="loading" class="loading-pill">加载中…</div>
      <div v-if="loadError" class="error-banner no-drag">
        <span class="error-copy">页面加载失败：{{ loadError }}</span>
        <button class="btn small" type="button" @click="reload">重试</button>
        <button class="btn small" type="button" @click="dismissError">关闭</button>
      </div>
    </div>

    <!-- 缩放热区：单行专注只留左右两条（只能改阅读宽度，高度由 fitOneLineWindow 锁定）。 -->
    <ResizeEdges :horizontal-only="settings.lineSnap" />
  </div>
</template>
