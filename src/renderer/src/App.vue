<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ResizeEdges from './components/ResizeEdges.vue'
import { auth } from './auth'
import { settings } from './store'

type NavKey = 'home' | 'setting' | 'account'

const route = useRoute()
const router = useRouter()

const active = computed<NavKey | 'web' | 'quit'>(() => {
  if (route.path === '/web') return 'web'
  if (route.path === '/quit') return 'quit'
  if (route.path === '/account') return 'account'
  if (route.path === '/setting') return 'setting'
  return 'home'
})

// 未登录时只显示登录/注册页，不给任何进入主界面的底部入口；
// 阅读窗口永远只显示网页 + 工具栏，不放底部导航。
// compactWeb 只在 web 页才可能为 true，这里已排除 web，无需再判断。
const showTabs = computed(() => auth.is_login && active.value !== 'web' && active.value !== 'quit')

async function navigate(key: NavKey): Promise<void> {
  if (!auth.is_login && key !== 'account') return
  if (key === active.value) return
  // 底部导航就在当前面板内，直接切路由，避免等待主进程回传路由事件
  await router.replace(`/${key}`)
}

let disposePanelRoute: (() => void) | null = null

onMounted(() => {
  // 托盘/快捷键/登录成功下发的面板路由：只在同一个面板窗口内切换
  disposePanelRoute = window.api.onPanelRoute((path) => {
    if (router.currentRoute.value.path !== path) void router.replace(path)
  })
})
onUnmounted(() => {
  disposePanelRoute?.()
})
</script>

<template>
  <div
    class="app-shell"
    :class="{
      'is-web': active === 'web',
      'is-quit': active === 'quit',
      'is-home': active === 'home',
      'text-only': active === 'web' && settings.textOnly
    }"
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
    <ResizeEdges v-if="active !== 'web' && active !== 'quit'" />
  </div>
</template>
