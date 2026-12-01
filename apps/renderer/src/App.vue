<template>
  <PetRoot v-if="mode === 'pet'" />
  <IndexBar v-else-if="mode === 'index'" />
  <PanelRoot v-else />
</template>

<script setup lang="ts">
import { defineProps } from 'vue'
import PetRoot from './pet/PetRoot.vue'
import PanelRoot from './panel/PanelRoot.vue'
import IndexBar from './index/IndexBar.vue'

defineProps<{ mode?: string }>()
</script>

<!-- 原来是 index.html 的内联 style；Vite 7 的 html-inline-proxy 在带中文路径的工程里会构建失败，
     放到这里效果一致（仍是全局规则，保证透明桌宠窗口不被白底覆盖）。 -->
<style>
html, body { margin: 0; padding: 0; background: transparent; overflow: hidden; height: 100%; }
</style>
