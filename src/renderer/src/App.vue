<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { auth } from './auth'
import { settings } from './store'

type NavKey = 'home' | 'setting' | 'account'

const route = useRoute()
const router = useRouter()
const viewport = ref({ width: window.innerWidth, height: window.innerHeight })

const active = computed<NavKey | 'web'>(() => {
  if (route.path === '/web') return 'web'
  if (route.path === '/account') return 'account'
  if (route.path === '/setting') return 'setting'
  return 'home'
})

const compactWeb = computed(
  () => active.value === 'web' && (viewport.value.width < 560 || viewport.value.height < 170)
)

/** 背景色主题：软件界面（首页/设置/我的）整体配色；阅读窗口只染工具条，见 WebView.vue */
const shellTheme = computed(() => ({
  '--theme-gradient': settings.bgEnabled
    ? `linear-gradient(135deg, ${settings.bgFrom}, ${settings.bgTo})`
    : ''
}))
const themedShell = computed(() => settings.bgEnabled && active.value !== 'web')
// 未登录时只显示登录/注册页，不给任何进入主界面的底部入口；
// 阅读窗口永远只显示网页 + 工具栏，不放底部导航。
const showTabs = computed(
  () => auth.is_login && active.value !== 'web' && !compactWeb.value
)

function onResize(): void {
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
}

async function navigate(key: NavKey): Promise<void> {
  if (!auth.is_login && key !== 'account') return
  if (key === active.value) return
  // 首页/设置/我的永远在同一个面板窗口里切路由，不新建窗口
  await window.api.panelNavigate(`/${key}`)
}

let disposePanelRoute: (() => void) | null = null

onMounted(() => {
  window.addEventListener('resize', onResize)
  // 托盘/快捷键/登录成功下发的面板路由：只在同一个面板窗口内切换
  disposePanelRoute = window.api.onPanelRoute((path) => {
    if (router.currentRoute.value.path !== path) void router.replace(path)
  })
})
onUnmounted(() => {
  window.removeEventListener('resize', onResize)
  disposePanelRoute?.()
})
</script>

<template>
  <div
    class="app-shell"
    :class="{
      'is-web': active === 'web',
      'is-home': active === 'home',
      'text-only': active === 'web' && settings.textOnly,
      'theme-bg': themedShell
    }"
    :style="shellTheme"
  >
    <div class="route-view">
      <router-view v-slot="{ Component }">
        <component :is="Component" />
      </router-view>
    </div>

    <nav v-if="showTabs" class="tabbar no-drag" aria-label="主导航">
      <button
        v-for="item in [
          { kind: 'home', label: '首页' },
          { kind: 'setting', label: '设置' },
          { kind: 'account', label: '我的' }
        ]"
        :key="item.kind"
        class="tab"
        :class="{ active: active === item.kind }"
        type="button"
        :aria-label="item.label"
        :title="item.label"
        @click="navigate(item.kind)"
      >
        <svg v-if="item.kind === 'home'" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" />
        </svg>
        <svg v-else-if="item.kind === 'setting'" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.24a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.24a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.24a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.24a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
        <svg v-else viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="8" r="4" />
          <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
        </svg>
      </button>
    </nav>
  </div>
</template>
