<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ResizeEdges from './components/ResizeEdges.vue'
import SettingGearIcon from './components/SettingGearIcon.vue'

type NavKey = 'home' | 'setting'

const route = useRoute()
const router = useRouter()

const active = computed<NavKey | 'web' | 'quit' | 'activate'>(() => {
  if (route.path === '/activate') return 'activate'
  if (route.path === '/web') return 'web'
  if (route.path === '/quit') return 'quit'
  if (route.path === '/setting') return 'setting'
  return 'home'
})

const showTabs = computed(() => active.value !== 'web' && active.value !== 'quit' && active.value !== 'activate')

async function navigate(key: NavKey): Promise<void> {
  if (key === active.value) return
  // 底部导航就在当前面板内，直接切路由，避免等待主进程回传路由事件
  await router.replace(`/${key}`)
}

let disposePanelRoute: (() => void) | null = null

onMounted(() => {
  // 托盘和快捷键下发的面板路由在同一个窗口内切换。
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
      'is-home': active === 'home'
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
          { kind: 'setting', label: '设置' }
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
        <SettingGearIcon v-else />
      </button>
    </nav>
    <ResizeEdges v-if="active !== 'web' && active !== 'quit' && active !== 'activate'" />
  </div>
</template>
