<script setup lang="ts">
import GraphCanvas from './components/GraphCanvas.vue'
import HelpModal from './components/HelpModal.vue'
import NodeDetailsBar from './components/NodeDetailsBar.vue'
import PresentationManagerModal from './components/PresentationManagerModal.vue'
import PresentationOverlay from './components/PresentationOverlay.vue'
import TopToolbar from './components/TopToolbar.vue'
import { useProjectsStore } from './composables/useProjectsStore'

const store = useProjectsStore()
</script>

<template>
  <main class="fluin-app">
    <TopToolbar />
    <GraphCanvas />
    <NodeDetailsBar />
    <PresentationManagerModal />
    <PresentationOverlay />
    <HelpModal />
    <div class="notices">
      <Transition name="warn">
        <div v-if="store.storageError.value" class="notice" role="alert">
          {{ store.storageError.value }}
        </div>
      </Transition>
      <Transition name="warn">
        <div v-if="store.syncMessage.value" class="notice" role="status">
          <span>{{ store.syncMessage.value }}</span>
          <button
            type="button"
            class="notice-close"
            aria-label="Dismiss"
            @click="store.dismissSyncMessage()"
          >
            ×
          </button>
        </div>
      </Transition>
    </div>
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

.notices {
  position: fixed;
  left: 18px;
  bottom: 18px;
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(420px, calc(100vw - 36px));
}

.notice {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid rgba(251, 113, 133, 0.5);
  background: rgba(76, 5, 25, 0.92);
  backdrop-filter: blur(12px);
  color: #ffe4e6;
  font-size: 12.5px;
  line-height: 1.45;
}

.notice-close {
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.7;
}

.notice-close:hover {
  opacity: 1;
}

.warn-enter-active,
.warn-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.warn-enter-from,
.warn-leave-to {
  opacity: 0;
  transform: translateY(6px);
}
</style>
