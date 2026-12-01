<script setup lang="ts">
import GraphCanvas from './components/GraphCanvas.vue'
import HelpModal from './components/HelpModal.vue'
import NodeDetailsBar from './components/NodeDetailsBar.vue'
import PresentationManagerModal from './components/PresentationManagerModal.vue'
import PresentationOverlay from './components/PresentationOverlay.vue'
import TopToolbar from './components/TopToolbar.vue'
</script>

<template>
  <main class="fluin-app">
    <TopToolbar />
    <GraphCanvas />
    <NodeDetailsBar />
    <PresentationManagerModal />
    <PresentationOverlay />
    <HelpModal />
  </main>
</template>

<style scoped>
.fluin-app {
  position: relative;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: #080b12;
}
</style>
