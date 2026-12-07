<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  burned?: boolean
  burning?: boolean
  remainText?: string
  progress?: number
  showRemainPrefix?: boolean
}>(), {
  burned: false,
  burning: false,
  remainText: 'XXXXX',
  progress: 80,
  showRemainPrefix: true
})

const format = () => ''
const state = computed(() => props.burned && !props.burning)
</script>

<template>
    <div class="outRound">
      <div class="headerBg">
        <div style="display: flex; justify-content: space-around; align-items: center;
        width: 100%;height: 93%;">
          <span>{{ props.showRemainPrefix ? `剩余时间：${props.remainText}` : props.remainText }}</span>
            <div style="display: inline-flex; align-items: center;">
            <el-icon size="22px" color="rgb(0, 230, 81)" v-if="state">
              <SuccessFilled />
            </el-icon>
            <el-icon size="22px" color="rgb(230, 186, 0)" v-if="!state">
              <WarningFilled />
            </el-icon>
            <span >
              {{ props.burning ? '烧录中' : state ? '已烧录' : '未上传' }}
            </span>
          </div>
        </div>
        <div style="width: 108%; height: 10%;">
          <el-progress :percentage="props.progress" :format="format" color="rgb(101, 231, 0)"/>
        </div>
      </div>
    </div>
</template>

<style lang="scss" scoped>
    .outRound{
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    .headerBg{
      width: 100%;
      height: 60%;
      background-color: rgb(226, 226, 226);
      border-radius: 40px;
      overflow: hidden;
      span{
        font-size: 22px;
      }
    }
  }
</style>
