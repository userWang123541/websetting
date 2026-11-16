import { createRouter, createWebHashHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/setting', component: () => import('./views/SettingView.vue') },
    { path: '/web', component: () => import('./views/WebView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/setting' }
  ]
})
