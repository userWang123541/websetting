import { createRouter, createWebHashHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/home' },
    { path: '/home', component: () => import('./views/HomeView.vue') },
    { path: '/activate', component: () => import('./views/ActivateView.vue') },
    { path: '/setting', component: () => import('./views/SettingView.vue') },
    { path: '/web', component: () => import('./views/WebView.vue') },
    { path: '/quit', component: () => import('./views/QuitDialog.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' }
  ]
})

router.beforeEach(async (to) => {
  const active = await window.api.licenseStatus()
  if (!active && to.path !== '/activate' && to.path !== '/quit') return '/activate'
  if (active && to.path === '/activate') return '/home'
})
