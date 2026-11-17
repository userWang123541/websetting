import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import { initStore } from './store'
import './styles.css'

initStore().finally(() => {
  createApp(App).use(router).mount('#app')
  console.log('[webpage-setting] renderer booted', location.hash)
})
