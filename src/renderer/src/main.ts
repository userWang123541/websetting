import { createApp, watch } from 'vue'
import App from './App.vue'
import { router } from './router'
import { initStore } from './store'
import { auth, initAuthStore } from './auth'
import './styles.css'

Promise.all([initStore(), initAuthStore()]).finally(() => {
  // 运行中退出登录或 token 失效：当前页面立即回到登录/注册页
  watch(
    () => auth.is_login,
    (isLogin) => {
      if (!isLogin && router.currentRoute.value.path !== '/account') {
        void router.replace('/account')
      }
    }
  )
  createApp(App).use(router).mount('#app')
  console.log('[webpage-setting] renderer booted', location.hash)
})
