import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import { initStore } from './store'
import { initAuthStore } from './auth'
import './styles.css'

Promise.all([initStore(), initAuthStore()]).finally(() => {
  createApp(App).use(router).mount('#app')
  console.log('[webpage-setting] renderer booted', location.hash)
})
