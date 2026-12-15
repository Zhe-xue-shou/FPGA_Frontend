// This Page should be Deprecated!

<script setup>
// import { activeTab } from "./LoginPage.vue"
// import * as jose from 'jose'
// import {onMounted} from 'vue'
import { ref, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useUserStore } from '@/stores/modules/users'
import { thirdLoginService } from '@/api/user'
// import useStore from 'element-plus/es/components/table/src/store/index.mjs'

const router = useRouter()
const route = useRoute()
const userStore = useUserStore()

const thirdLoginLoading = ref(false)

const resolveAuthToken = resp =>
  resp?.data?.result?.tokenValue ||
  resp?.data?.result?.token ||
  resp?.data?.token

const persistAuthCookie = (tokenName, tokenValue, tokenTimeout) => {
  if (!tokenName || !tokenValue) return
  const timeout = Number(tokenTimeout)
  const maxAgePart = Number.isFinite(timeout) && timeout > 0 ? `; Max-Age=${timeout}` : ''
  document.cookie = `${tokenName}=${encodeURIComponent(tokenValue)}; Path=/${maxAgePart}`
}

const handleThirdLogin = async jwtToken => {
  thirdLoginLoading.value = true
  try {
    const resp = await thirdLoginService({ jwtToken })
    const authToken = resolveAuthToken(resp)
    const tokenName = resp?.data?.result?.tokenName || 'satoken'
    const tokenTimeout = resp?.data?.result?.tokenTimeout
    if (!authToken || typeof authToken !== 'string') {
      throw new Error('第三方登录 token 获取失败')
    }

    userStore.setToken(authToken)
    persistAuthCookie(tokenName, authToken, tokenTimeout)
    userStore.setRole('guest')
    if (resp?.data?.result?.loginId) {
      userStore.setProfile({ username: resp.data.result.loginId })
    }
    userStore.recordLogin()

    ElMessage.success('第三方登录成功')
    const redirect =
      typeof route.query.redirect === 'string'
        ? route.query.redirect
        : '/Board-selecting'
    router.replace(redirect)
  } catch (err) {
    ElMessage.error(err?.response?.data?.msg || err?.msg || err?.message || '第三方登录失败')
  } finally {
    thirdLoginLoading.value = false
  }
}

// 纯 JS 的 HMAC-SHA256 + Base64URL 实现（无 Web Crypto 依赖）
// 依赖 crypto-js：npm install crypto-js
import CryptoJS from 'crypto-js'

const base64UrlEncode = (str) => {
  // 先转 UTF-8，再 base64，再转 base64url
  const b64 = CryptoJS.enc.Base64.stringify(CryptoJS.enc.Utf8.parse(str))
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const generateMockJWT = () => {
  try {
    const secret = 'secret_114514' // 直接字符串，crypto-js 接受

    // 生成 nonce（保持你原来的逻辑）
    const randomBytes = new Uint8Array(32)
    crypto.getRandomValues(randomBytes)
    const nonce = Array.from(randomBytes, byte =>
      byte.toString(8).padStart(2, '0')
    ).join('')

    // 生成 uid 后缀
    const uid_randomBytes = new Uint8Array(4)
    crypto.getRandomValues(uid_randomBytes)
    const uid_suffix = Array.from(uid_randomBytes, byte =>
      byte.toString(8).padStart(2, '0')
    ).join('')
    const uid = 'testUser' + uid_suffix

    const now = Math.floor(Date.now() / 1000)
    const payload = {
      uid: uid,
      source: 'FrontEnd',
      nonce: nonce,
      iat: now,
      exp: now + 30
    }

    const header = { alg: 'HS256', typ: 'JWT' }

    const headerB64 = base64UrlEncode(JSON.stringify(header))
    const payloadB64 = base64UrlEncode(JSON.stringify(payload))
    const signingInput = headerB64 + '.' + payloadB64

    // HMAC-SHA256
    const signature = CryptoJS.HmacSHA256(signingInput, secret)
    const signatureB64 = CryptoJS.enc.Base64.stringify(signature)
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

    const token = signingInput + '.' + signatureB64

    console.log(token)
    console.log(uid)
    return token
  } catch (error) {
    console.error('生成JWT失败:', error)
    throw error
  }
}

const privatePaths = ['/VirtualBoard', '/Board-selecting', '/RealBoard']
const isValidURL = () => {
  console.log(route.query.redirect)
  return typeof route.query.redirect === 'string' && privatePaths.includes(route.query.redirect)
}

// 这个页面会生成一个JWT并调用handleThirdLogin
onMounted(async () => {
  console.log("Hello, third login")
  console.log('完整路由信息:'
    , {
      fullPath: route.fullPath,
      path: route.path,
      query: route.query,
      params: route.params,
      redirect: route.query.redirect,
      typeofRedirect: typeof route.query.redirect
    }
  )

  // 如果有定向目标
  if (isValidURL()) {
    if (userStore.isLoggedIn) {
      // 如果已经登录 直接重定向到目标页面
      const redirect = route.query.redirect
      router.replace(redirect)
    } else {
      console.log("Third logging!")
      const jwtToken = await generateMockJWT()
      handleThirdLogin(jwtToken)
    }
  } else {
    // 如果没有定向目标 返回出错
    thirdLoginLoading.value = false
  }

})

</script>

<template>
  <div class="login-page">
    <div class="dialog-content">
      <div class="right-side">
        <div v-if="thirdLoginLoading" class="third-login-loading">
          正在进行第三方登录，请稍候...
        </div>
        <div v-else-if="!thirdLoginLoading">
          出错了
        </div>
      </div>
    </div>
  </div>
</template>