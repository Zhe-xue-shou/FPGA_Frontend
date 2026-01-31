import axios from 'axios'
import { useUserStore } from '@/stores/modules/users'
import { ElMessage } from 'element-plus'
import router from '@/router'

const baseURL = 'http://localhost:9000'

const instance = axios.create({
  // TODO 1. 基础地址，超时时间
  baseURL,
  timeout: 10000,
})

// 请求拦截器
instance.interceptors.request.use(
  config => {
    // TODO 2. 携带token
    const useStore = useUserStore()
    const url = config.url || ''
    const isBoardApi =
      url.startsWith('/api/vb') ||
      url.startsWith('/api/fpga') ||
      url.startsWith('/vb')
    const isBoardTokenCheck =
      url.startsWith('/token/checkToken') || url.startsWith('/token/reload')
    const isBoardTokenGenerate = url.startsWith('/token/generateToken')

    if ((isBoardApi || isBoardTokenCheck) && useStore.boardToken) {
      config.headers.token = useStore.boardToken
    } else if (!isBoardTokenGenerate && useStore.token) {
      config.headers.token = useStore.token
    } else if (isBoardTokenGenerate && useStore.token) {
      config.headers.token = useStore.token
    }
    return config
  },
  err => Promise.reject(err),
)

// 响应拦截器
instance.interceptors.response.use(
  res => {
    // TODO 4. 摘取核心响应数据
    if (res.data.code === 0) {
      return res
    }
    // TODO 3. 处理业务失败
    // 处理业务失败, 给错误提示，抛出错误
    ElMessage.error(res.data.message || '服务异常')
    return Promise.reject(res.data)
  },
  err => {
    // TODO 5. 处理401错误
    // 错误的特殊情况 => 401 权限不足 或 token 过期 => 拦截到登录
    if (err.response?.status === 401) {
      router.push('/login')
    }

    // 错误的默认情况 => 只要给提示
    ElMessage.error(err.response.data.message || '服务异常')
    return Promise.reject(err)
  },
)

export default instance
export { baseURL }
