<script setup lang="ts">
import RealDesk from '@/components/realDesk/index.vue'
import stateHeader from '@/components/header/stateHeader.vue'
import upLoad from '@/components/upLoad.vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useUserStore } from '@/stores/modules/users'
import { baseURL } from '@/utils/request'
import {
  checkAvailability,
  checkToken,
  finish,
  getToken,
  inline,
  reload,
  sendButtonString,
  uploadBit
} from '@/api/boardApi'

const userStore = useUserStore()
const TOKEN_RELOAD_INTERVAL_MS = 20 * 1000

const imageUrl = ref('')
const loadingImg = ref(false)

let tokenReloadTimer: number | null = null
let tokenReloading = false
let tokenPollFailedNotified = false
let queuePollTimer: number | null = null
let localCountdownTimer: number | null = null
let boardSocket: WebSocket | null = null

const uploadingBit = ref(false)
const reloadingBit = ref(false)
const hasUploadedBit = ref(false)
const burningBit = ref(false)
const burnUploadStarted = ref(false)
const burnUploadCompleted = ref(false)
const burnStatusReceived = ref(false)
const burnStatusResetSeen = ref(true)
const burningFileName = ref('')
const pendingBitFile = ref<File | null>(null)
const syncingSignal = ref(false)
const finishingExperiment = ref(false)
const waitingForBoard = ref(false)
const boardReady = ref(false)
const experimentEnded = ref(false)
const queueText = ref('')
const realDeskRef = ref<InstanceType<typeof RealDesk>>()
const uploadCompRef = ref<InstanceType<typeof upLoad>>()
const ledBits = ref<number[]>(Array(32).fill(0))
const isRecorded = ref(false)
const remainText = ref('XXXXX')
const remainSeconds = ref<number | null>(null)
const totalSeconds = ref<number | null>(null)
const headerProgress = computed(() => {
  if (!boardReady.value) return 0
  if (
    totalSeconds.value !== null &&
    totalSeconds.value > 0 &&
    remainSeconds.value !== null
  ) {
    const percentage = (remainSeconds.value / totalSeconds.value) * 100
    return Math.max(0, Math.min(100, Number(percentage.toFixed(2))))
  }
  return isRecorded.value && !burningBit.value ? 100 : 0
})
const boardIp = ref('')
const boardLongId = ref('')
const displayRemainText = computed(() => {
  if (experimentEnded.value) {
    return '实验已结束 请刷新页面重新开始实验'
  }
  if (!boardReady.value) {
    return queueText.value || '正在排队，请稍候'
  }
  if (remainSeconds.value === null) return remainText.value

  const total = Math.max(0, remainSeconds.value)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
})

const resolveBoardTokenFromResp = (resp: any) => {
  const headerToken =
    resp?.headers?.token ||
    resp?.headers?.['x-token'] ||
    resp?.headers?.['vboard-token'] ||
    resp?.headers?.['board-token']
  return (
    resp?.data?.result?.tokenValue ||
    resp?.data?.result?.token ||
    resp?.data?.result?.tokenString ||
    resp?.data?.tokenValue ||
    resp?.data?.token ||
    headerToken ||
    resp?.data?.msg
  )
}

const ensureRealBoardToken = async ({ force = false, silent = false } = {}) => {
  if (!force && userStore.boardToken) return true
  try {
    const tokenResp = await getToken({ silent })
    const token = resolveBoardTokenFromResp(tokenResp)
    if (!token || typeof token !== 'string') {
      throw new Error('未获取到有效实验 token')
    }
    userStore.setBoardToken(token)
    return true
  } catch (err: any) {
    if (!silent) {
      ElMessage.error(err?.msg || err?.message || '实物板 token 生成失败')
    }
    return false
  }
}

const stopRealBoardTokenPolling = () => {
  if (tokenReloadTimer) {
    window.clearInterval(tokenReloadTimer)
    tokenReloadTimer = null
  }
}

const closeBoardSocket = () => {
  if (!boardSocket) return
  boardSocket.onopen = null
  boardSocket.onmessage = null
  boardSocket.onerror = null
  boardSocket.onclose = null
  boardSocket.close()
  boardSocket = null
}

const startRealBoardTokenPolling = () => {
  stopRealBoardTokenPolling()
  tokenPollFailedNotified = false
  tokenReloadTimer = window.setInterval(async () => {
    if (tokenReloading) return
    tokenReloading = true
    try {
      if (!userStore.boardToken) return

      await checkToken({ silent: true })
      const reloadResp = await reload({ silent: true })
      // 不使用 reload 返回的 token；只有已分配板卡时才刷新剩余时间
      if (boardReady.value) {
        const connection = getUserConnectionVO(reloadResp)
        if (connection) {
          const leftSecond = connection?.leftSecond
          if (leftSecond !== undefined && leftSecond !== null && String(leftSecond).trim() !== '') {
            setRemainByValue(leftSecond)
          }
        } else {
          const remain =
            findRemainText(reloadResp?.data?.result) ??
            findRemainText(reloadResp?.data?.msg)
          if (remain !== null) {
            setRemainByValue(remain)
          }
        }
      }
    } catch (err: any) {
      stopRealBoardTokenPolling()
      if (!tokenPollFailedNotified) {
        tokenPollFailedNotified = true
        ElMessage.error(
          err?.msg ||
          err?.message ||
          'token 校验/续期失败，请手动重新进入页面'
        )
      }
    } finally {
      tokenReloading = false
    }
  }, TOKEN_RELOAD_INTERVAL_MS)
}

const findBitString = (
  input: any,
  minLength = 1,
  maxLength = 64
): string | null => {
  if (typeof input === 'string') {
    const trimmed = input.trim()
    const isBits = /^[01]+$/.test(trimmed)
    if (isBits && trimmed.length >= minLength && trimmed.length <= maxLength) {
      return trimmed
    }
    return null
  }
  if (!input || typeof input !== 'object') return null
  if (Array.isArray(input)) {
    for (const item of input) {
      const found = findBitString(item, minLength, maxLength)
      if (found) return found
    }
    return null
  }
  for (const value of Object.values(input)) {
    const found = findBitString(value, minLength, maxLength)
    if (found) return found
  }
  return null
}

const findHexString = (input: any, expectedLength = 8): string | null => {
  if (typeof input === 'string') {
    const trimmed = input.trim().replace(/^0x/i, '')
    if (new RegExp(`^[0-9a-fA-F]{${expectedLength}}$`).test(trimmed)) {
      return trimmed.toUpperCase()
    }
    return null
  }
  if (!input || typeof input !== 'object') return null
  if (Array.isArray(input)) {
    for (const item of input) {
      const found = findHexString(item, expectedLength)
      if (found) return found
    }
    return null
  }
  for (const value of Object.values(input)) {
    const found = findHexString(value, expectedLength)
    if (found) return found
  }
  return null
}

const findRemainText = (input: any): string | null => {
  if (input === null || input === undefined) return null
  if (typeof input === 'number' && Number.isFinite(input)) {
    return String(input)
  }
  if (typeof input === 'string') {
    const trimmed = input.trim()
    return trimmed || null
  }
  if (typeof input !== 'object') return null

  if (Array.isArray(input)) {
    for (const item of input) {
      const found = findRemainText(item)
      if (found !== null) return found
    }
    return null
  }

  for (const [key, value] of Object.entries(input)) {
    if (/remain|left|count|time|expire/i.test(key)) {
      const found = findRemainText(value)
      if (found !== null) return found
    }
  }
  return null
}

const setRemainByValue = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (!text) return

  remainText.value = text

  if (/^\d+$/.test(text)) {
    const seconds = Number.parseInt(text, 10)
    if (Number.isFinite(seconds) && seconds >= 0) {
      remainSeconds.value = seconds
      if (totalSeconds.value === null || seconds > totalSeconds.value) {
        totalSeconds.value = seconds
      }
      return
    }
  }
  remainSeconds.value = null
}

const findBooleanValue = (input: any): boolean | null => {
  if (typeof input === 'boolean') return input
  if (typeof input === 'number') {
    if (input === 0) return false
    if (input === 1) return true
  }
  if (typeof input === 'string') {
    const normalized = input.trim().toLowerCase()
    if (['true', '1', 'yes', 'on', 'recorded', 'burned'].includes(normalized)) return true
    if (['false', '0', 'no', 'off', 'idle', 'unrecorded'].includes(normalized)) return false
  }
  if (!input || typeof input !== 'object') return null
  if (Array.isArray(input)) {
    for (const item of input) {
      const found = findBooleanValue(item)
      if (found !== null) return found
    }
    return null
  }
  for (const [key, value] of Object.entries(input)) {
    if (/record|burn|status|loaded/i.test(key)) {
      const found = findBooleanValue(value)
      if (found !== null) return found
    }
  }
  return null
}

const getUserConnectionVO = (resp: any) => {
  const result = resp?.data?.result
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    return result
  }
  return null
}

const applyConnectionInfo = (connection: any) => {
  const cbIp = connection?.cbIp
  if (typeof cbIp === 'string' && cbIp.trim()) {
    boardIp.value = cbIp.trim()
    boardLongId.value =
      typeof connection?.longId === 'string' ? connection.longId.trim() : ''
    boardReady.value = true
    waitingForBoard.value = false
    queueText.value = ''
  } else {
    boardIp.value = ''
    boardLongId.value = ''
    boardReady.value = false
  }

  const leftSecond = connection?.leftSecond
  if (leftSecond !== undefined && leftSecond !== null && String(leftSecond).trim() !== '') {
    setRemainByValue(leftSecond)
  }
}

const applyLightString = (lightString: string) => {
  const normalized = lightString.padEnd(32, '0').slice(0, 32)
  ledBits.value = Array.from({ length: 32 }, (_, number) =>
    normalized[number] === '1' ? 1 : 0
  )
}

const applyLightHexString = (hexString: string) => {
  const normalized = hexString.trim().replace(/^0x/i, '').toUpperCase()
  if (!/^[0-9A-F]{8}$/.test(normalized)) return

  // 每个十六进制字符映射四位二进制，按 LED0 -> LED31 顺序展开
  const bits = normalized
    .split('')
    .flatMap(char => Number.parseInt(char, 16).toString(2).padStart(4, '0').split(''))

  // 在这里增加了reverse用于翻转原来的逻辑
  ledBits.value = bits.slice(0, 32).reverse().map(bit => (bit === '1' ? 1 : 0))
}

const hexToBits = (hexString: string, expectedHexLength: number): string | null => {
  const normalized = hexString.trim().replace(/^0x/i, '').toUpperCase()
  if (!new RegExp(`^[0-9A-F]{${expectedHexLength}}$`).test(normalized)) return null

  return normalized
    .split('')
    .flatMap(char => Number.parseInt(char, 16).toString(2).padStart(4, '0').split(''))
    .join('')
}

const applyProcessedStatusHexString = (hexString: string) => {
  const normalized = hexString.trim().replace(/^0x/i, '').toUpperCase()
  if (!/^[0-9A-F]{10}$/.test(normalized)) return

  const swHex = normalized.slice(0, 8)  // SW0-SW31
  const btHex = normalized.slice(8, 10) // BT0-BT7

  const swBits = hexToBits(swHex, 8)
  const btBits = hexToBits(btHex, 2)
  if (!swBits || !btBits) return

  realDeskRef.value?.setProcessedStatus?.(swBits, btBits)
}

const finishBurningIfConfirmed = () => {
  if (!burningBit.value || !burnUploadCompleted.value || !burnStatusReceived.value) return

  burningBit.value = false
  burnUploadStarted.value = false
  reloadingBit.value = false
  ElMessage.success(`bit 文件上传并烧录成功：${burningFileName.value}`)
  burnUploadCompleted.value = false
  burnStatusReceived.value = false
  burnStatusResetSeen.value = true
  burningFileName.value = ''
}

const applyBoardSocketMessage = (data: any) => {
  const light = typeof data?.light === 'string' ? data.light : null
  if (light) {
    const lightHex = findHexString(light, 8)
    if (lightHex) {
      applyLightHexString(lightHex)
    } else {
      const lightBits = findBitString(light, 32, 32)
      if (lightBits) applyLightString(lightBits)
    }
  }

  const btn = typeof data?.btn === 'string' ? data.btn : null
  if (btn) {
    const btnHex = findHexString(btn, 10)
    if (btnHex) {
      applyProcessedStatusHexString(btnHex)
    } else {
      const btnBits = findBitString(btn, 6, 8)
      if (btnBits) realDeskRef.value?.setProcessedButtonString(btnBits)
    }
  }

  if (typeof data?.nixieTube === 'string') {
    realDeskRef.value?.setNixieTubeString?.(data.nixieTube)
  }

  const recorded = findBooleanValue(data?.isRecorded)
  if (recorded !== null) {
    isRecorded.value = recorded
    if (burningBit.value && burnUploadStarted.value) {
      if (recorded) {
        if (burnStatusResetSeen.value) burnStatusReceived.value = true
      } else {
        burnStatusResetSeen.value = true
        burnStatusReceived.value = false
      }
      finishBurningIfConfirmed()
    }
  }
}

const createBoardSocket = () => {
  closeBoardSocket()
  if (!boardReady.value || !userStore.boardToken) return

  const wsBaseUrl = baseURL.replace(/^http/, 'ws')
  const socketUrl = `${wsBaseUrl}/fpga/ws/fpga?token=${encodeURIComponent(userStore.boardToken)}`
  const socket = new WebSocket(socketUrl)
  boardSocket = socket

  socket.onmessage = event => {
    try {
      const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data
      applyBoardSocketMessage(data)
    } catch (err) {
      console.error('解析板卡 WebSocket 消息失败', err)
    }
  }

  socket.onerror = () => {
    if (boardSocket === socket) ElMessage.error('板卡 WebSocket 连接异常')
  }

  socket.onclose = () => {
    if (boardSocket === socket) boardSocket = null
  }
}

const requireBoardReady = () => {
  if (boardReady.value) return true
  ElMessage.warning(queueText.value || '正在排队中，暂未分配到板卡')
  return false
}

const handleBitUpload = async (file: File) => {
  pendingBitFile.value = file
  ElMessage.info(`已选择文件：${file.name}，点击“点击烧录”开始上传`)
}

const handleReloadBitFile = async () => {
  if (reloadingBit.value) return
  const targetFile = pendingBitFile.value
  if (!targetFile) {
    await ElMessageBox.alert('烧录失败，请先上传bit文件', '烧录失败', { type: 'warning' })
    return
  }

  if (!requireBoardReady()) return

  reloadingBit.value = true
  burningBit.value = true
  burnUploadStarted.value = false
  burnUploadCompleted.value = false
  burnStatusReceived.value = false
  burnStatusResetSeen.value = true
  burningFileName.value = targetFile.name
  let uploadRequestCompleted = false
  try {
    const tokenReady = await ensureRealBoardToken()
    if (!tokenReady) return

    uploadingBit.value = true
    burnStatusResetSeen.value = !isRecorded.value
    burnUploadStarted.value = true
    await uploadBit(targetFile)
    hasUploadedBit.value = true
    uploadRequestCompleted = true
    burnUploadCompleted.value = true
    finishBurningIfConfirmed()
  } catch (err: any) {
    ElMessage.error(err?.msg || err?.message || '烧录失败')
  } finally {
    uploadingBit.value = false
    if (!uploadRequestCompleted) {
      reloadingBit.value = false
      burningBit.value = false
      burnUploadStarted.value = false
      burnUploadCompleted.value = false
      burnStatusReceived.value = false
      burnStatusResetSeen.value = true
      burningFileName.value = ''
    }
  }
}

const handleDownloadSignal = async () => {
  if (syncingSignal.value) return
  try {
    if (!requireBoardReady()) return
    const tokenReady = await ensureRealBoardToken()
    if (!tokenReady) return

    const state = realDeskRef.value?.getAllStates?.()
    const switchButtonStatus = state?.switchButtonStatus || '0'.repeat(32)
    const tapButtonStatus = state?.tapButtonStatus || '0'.repeat(8)

    await sendButtonString(switchButtonStatus, tapButtonStatus)
    ElMessage.success('信号已下传')
  } catch (err: any) {
    ElMessage.error(err?.msg || err?.message || '下传信号失败')
  }
}

const handleFinishExperiment = async () => {
  if (finishingExperiment.value || experimentEnded.value) return
  finishingExperiment.value = true
  try {
    if (boardReady.value) {
      const tokenReady = await ensureRealBoardToken()
      if (!tokenReady) return

      await finish()
    }

    userStore.setBoardToken('')
    hasUploadedBit.value = false
    pendingBitFile.value = null
    uploadCompRef.value?.clearSelected?.()
    isRecorded.value = false
    boardReady.value = false
    waitingForBoard.value = false
    boardIp.value = ''
    boardLongId.value = ''
    queueText.value = ''
    remainText.value = 'XXXXX'
    remainSeconds.value = null
    totalSeconds.value = null
    ledBits.value = Array(32).fill(0)
    realDeskRef.value?.resetDeskStates?.()
    stopQueuePolling()
    closeBoardSocket()
    experimentEnded.value = true
    ElMessage.success('实验已结束')
  } catch (err: any) {
    ElMessage.error(err?.msg || err?.message || '结束实验失败')
  } finally {
    finishingExperiment.value = false
  }
}

const stopQueuePolling = () => {
  if (queuePollTimer) {
    window.clearInterval(queuePollTimer)
    queuePollTimer = null
  }
}

const checkBoardAvailability = async ({ silent = true } = {}) => {
  if (experimentEnded.value) return false
  const tokenReady = await ensureRealBoardToken({ silent })
  if (!tokenReady || experimentEnded.value) return false

  const resp = await checkAvailability({ silent })
  if (experimentEnded.value) return false
  const message = String(resp?.data?.msg || '').trim()
  const connection = getUserConnectionVO(resp)
  const hasCbIp = !!connection?.cbIp

  if (hasCbIp) {
    applyConnectionInfo(connection)
    queueText.value = ''
    waitingForBoard.value = false
    boardReady.value = true
    return true
  }

  waitingForBoard.value = true
  boardReady.value = false
  queueText.value = message || '排队中，等待空闲板卡'
  setRemainByValue(queueText.value)
  return false
}

const startQueuePolling = () => {
  stopQueuePolling()
  queuePollTimer = window.setInterval(async () => {
    if (experimentEnded.value || !waitingForBoard.value || boardReady.value) return
    try {
      const ready = await checkBoardAvailability({ silent: true })
      if (experimentEnded.value) return
      if (ready) {
        stopQueuePolling()
        createBoardSocket()
        ElMessage.success('已分配到板卡，可以开始实验')
      }
    } catch {
      // 静默轮询失败时保持等待，避免打断用户
    }
  }, 3000)
}

const enterWaitingQueue = async () => {
  const tokenReady = await ensureRealBoardToken()
  if (!tokenReady) return

  const resp = await inline()
  const message = String(resp?.data?.msg || '').trim()
  const connection = getUserConnectionVO(resp)
  const hasCbIp = !!connection?.cbIp

  if (hasCbIp) {
    applyConnectionInfo(connection)
    waitingForBoard.value = false
    boardReady.value = true
    createBoardSocket()
    ElMessage.success('已分配到板卡')
    return
  }

  waitingForBoard.value = true
  boardReady.value = false
  queueText.value = message || '正在排队，请稍候'
  setRemainByValue(queueText.value)
  ElMessage.info(queueText.value)
  startQueuePolling()
}

const stopLocalCountdown = () => {
  if (localCountdownTimer) {
    window.clearInterval(localCountdownTimer)
    localCountdownTimer = null
  }
}

const startLocalCountdown = () => {
  stopLocalCountdown()
  localCountdownTimer = window.setInterval(() => {
    if (!boardReady.value) return
    if (remainSeconds.value === null) return
    if (remainSeconds.value <= 0) {
      remainSeconds.value = 0
      remainText.value = '0'
      return
    }

    remainSeconds.value -= 1
    remainText.value = String(remainSeconds.value)
  }, 1000)
}

function fetchImage() {
  if (loadingImg.value) return
  if (!boardIp.value) {
    ElMessage.error('尚未分配板卡，无法获取摄像头图像')
    return
  }

  // console.log(boardIp)
  const ipParts = boardIp.value.split(":")[0].split('.')
  // console.log(ipParts)
  if (
    ipParts.length !== 4 ||
    ipParts.some(part => !/^\d+$/.test(part) || Number(part) > 255)
  ) {
    ElMessage.error('板卡 IP 地址无效，无法获取摄像头图像')
    return
  }
  const normalizedIpParts = ipParts.map(part => String(Number(part)))
  const cameraNumber = Number(normalizedIpParts[3]) + 100
  if (cameraNumber > 255) {
    ElMessage.error('板卡 IP 地址无法转换为摄像头 IP')
    return
  }

  loadingImg.value = true

  imageUrl.value = `${baseURL}/camera/${cameraNumber}?_t=${Date.now()}`
}

const handleImageLoad = () => {
  loadingImg.value = false
}

const handleImageError = () => {
  loadingImg.value = false
  imageUrl.value = ''
  ElMessage.error('获取图片失败')
}


onMounted(async () => {
  await ensureRealBoardToken({ force: true, silent: true })
  startRealBoardTokenPolling()
  startLocalCountdown()
  await enterWaitingQueue()
})

onBeforeUnmount(() => {
  stopRealBoardTokenPolling()
  stopQueuePolling()
  stopLocalCountdown()
  closeBoardSocket()
})

</script>

<template>
  <div style="width: 100%; height: 100%" class="backGround">
    <div class="bdPart">
      <div style="width: 50%; height: 100%;overflow: hidden;">
        <div class="header">
          <stateHeader :burned="isRecorded" :burning="burningBit" :remain-text="displayRemainText" :progress="headerProgress"
            :show-remain-prefix="boardReady"></stateHeader>
        </div>
        <div class="RealDeskPart">
          <RealDesk ref="realDeskRef" :ledBits="ledBits" :disabled="reloadingBit"></RealDesk>
        </div>
      </div>
      <div style="width: 50%; height: 100%; overflow: hidden;">
        <div class="wrap">
          <div class="picture">
            <!-- 没图时：显示提示文字，可点击 -->
            <span v-if="!imageUrl" @click="fetchImage" class="get-img-btn">
              点击获取实拍图片
            </span>

            <!-- 有图时：显示图片，点击可刷新 -->
            <img v-else :src="imageUrl" @click="fetchImage" @load="handleImageLoad" @error="handleImageError"
              class="captured-img" alt="实拍图片" />

            <div v-if="loadingImg" class="loading-overlay" role="status" aria-live="polite">
              <span class="loading-spinner"></span>
              <span>图片加载中...</span>
            </div>
          </div>
          <div class="uploadPart">
            <upLoad ref="uploadCompRef" :disabled="reloadingBit" @uploaded="handleBitUpload"></upLoad>
          </div>
          <div class="buttonGroup">
            <el-button type="warning" round :loading="reloadingBit" :disabled="reloadingBit || uploadingBit || finishingExperiment"
              @click="handleReloadBitFile">
              点击烧录
            </el-button>
            <el-button type="primary" round :loading="syncingSignal"
              :disabled="uploadingBit || reloadingBit || finishingExperiment" @click="handleDownloadSignal">
              下载信号
            </el-button>
            <el-button type="danger" round :loading="finishingExperiment" :disabled="uploadingBit || reloadingBit"
              @click="handleFinishExperiment">
              结束实验
            </el-button>
          </div>
        </div>
      </div>
    </div>
    <span>
      FPGA 远程实验平台
    </span>
    <div v-if="boardReady" class="board-info">
      <div>板卡ID: {{ boardLongId || '--' }}</div>
      <div>板卡IP: {{ boardIp }}</div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.backGround {
  background-image: url('../../src/assets/bj.jpg');
  background-size: cover;
  background-position: center center;
  background-repeat: no-repeat;
  display: flex;
  align-items: flex-start;
  position: relative;
  overflow: hidden;

  .bdPart {
    width: 92%;
    height: 80%;
    margin: 0 auto;
    margin-top: 2%;
    display: flex;
    flex-wrap: nowrap;

    .header {
      width: 100%;
      height: 18.75%;
      margin: 0 auto;
      margin-top: 1%;
    }

    .RealDeskPart {
      width: 100%;
      height: 70%;
    }

    .wrap {
      width: 86%;
      height: 94%;
      margin: 0 auto;
      margin-top: 5%;
      display: flex;
      flex-wrap: wrap;

      .picture {
        width: 100%;
        height: 50%;
        background-color: rgb(196, 196, 196);
        border-radius: 30px;
        position: relative;
        cursor: pointer;

        .captured-img {
          display: block;
          width: 100%;
          height: 100%;
          object-fit: cover;
          object-position: center;
          border-radius: inherit;
          transform: scaleX(-1);
        }

        .loading-overlay {
          position: absolute;
          inset: 0;
          z-index: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 12px;
          color: white;
          font-size: 18px;
          background-color: rgb(0 0 0 / 40%);
          border-radius: inherit;
        }

        .loading-spinner {
          width: 42px;
          height: 42px;
          border: 4px solid rgb(255 255 255 / 35%);
          border-top-color: white;
          border-radius: 50%;
          animation: image-loading-spin 0.8s linear infinite;
        }

        >span {
          font-size: 30px;
          position: absolute;
          top: 42%;
          left: 30%;
        }
      }

      .uploadPart {
        width: 60%;
        height: 36%;
      }

      .buttonGroup {
        width: 40%;
        height: 34%;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: space-around;

        button {
          width: 80%;
          height: 24%;
          font-size: 20px;
          margin: 0;
        }
      }
    }
  }

  >span {
    position: absolute;
    bottom: 10%;
    left: 5%;
    font-size: 35px;
    color: white;
  }

  .board-info {
    position: absolute;
    right: 5%;
    bottom: 10%;
    padding: 10px 16px;
    color: white;
    font-size: 18px;
    line-height: 1.6;
    background-color: rgb(0 0 0 / 40%);
    border-radius: 8px;
  }

}

@keyframes image-loading-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
