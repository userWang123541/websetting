import { createRouter, createWebHashHistory } from 'vue-router'
import { auth, authBooted, authReady } from './auth'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: () => (authBooted.value && auth.is_login ? '/home' : '/account') },
    { path: '/home', component: () => import('./views/HomeView.vue') },
    { path: '/setting', component: () => import('./views/SettingView.vue') },
    { path: '/web', component: () => import('./views/WebView.vue') },
    { path: '/quit', component: () => import('./views/QuitDialog.vue') },
    { path: '/account', component: () => import('./views/AccountView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' }
  ]
})

/**
 * 强制登录门禁：未登录时除登录/注册页外，所有路由（含直接改 hash）都回到 /account。
 * 等 authReady 后再判断，避免冷启动时用默认空状态把已登录用户踢到登录页。
 */
router.beforeEach(async (to) => {
  await authReady
  if (!auth.is_login && to.path !== '/account' && to.path !== '/quit') return '/account'
  return true
})
