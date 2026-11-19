import { createRouter, createWebHashHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/setting', component: () => import('./views/SettingView.vue') },
    { path: '/web', component: () => import('./views/WebView.vue') },
    { path: '/account', component: () => import('./views/AccountView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/setting' }
  ]
})
