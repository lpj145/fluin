<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useProjectsStore } from '../composables/useProjectsStore'

const store = useProjectsStore()

const viewportW = ref(window.innerWidth)
const viewportH = ref(window.innerHeight)

function onResize(): void {
  viewportW.value = window.innerWidth
  viewportH.value = window.innerHeight
}

const currentPres = computed(() => store.activePresentation.value)
const currentFrame = computed(() => store.currentPresentationFrame.value)
const currentNode = computed(() => store.currentPresentationNode.value)

const notesPopoverStyle = computed(() => {
  const node = currentNode.value
  if (!node) return {}
  const cam = store.camera
  const rawX = (node.x - cam.x) * cam.zoom + viewportW.value / 2
  const nodeTopY = (node.y - node.height / 2 - cam.y) * cam.zoom + viewportH.value / 2

  const cardHalfW = Math.min(230, (viewportW.value - 32) / 2)
  const clampedX = Math.max(cardHalfW + 16, Math.min(viewportW.value - cardHalfW - 16, rawX))
  // Anchor bottom of popover 18px above the top edge of the shape, clamped inside viewport
  const desiredBottom = viewportH.value - (nodeTopY - 18)
  const clampedBottom = Math.max(120, Math.min(viewportH.value - 110, desiredBottom))

  return {
    left: `${clampedX}px`,
    bottom: `${clampedBottom}px`,
  }
})

const totalSteps = computed(() => currentPres.value?.frames.length ?? 0)
const stepNumber = computed(() => store.currentFrameIndex.value + 1)

const linkedTarget = computed(() =>
  store.resolvePresentationLink(currentFrame.value?.linkTo)
)

const lastReturn = computed(() => {
  const stack = store.presentationReturnStack.value
  return stack.length > 0 ? stack[stack.length - 1] : null
})

// --- Autoplay loop with smooth progress bar ---
const autoplayProgress = ref(0)
let autoplayRaf = 0
let stepStartedAt = 0

function stopAutoplayLoop(): void {
  if (autoplayRaf) {
    cancelAnimationFrame(autoplayRaf)
    autoplayRaf = 0
  }
  autoplayProgress.value = 0
}

function startAutoplayLoop(): void {
  stopAutoplayLoop()
  stepStartedAt = performance.now()

  const tick = (now: number) => {
    if (!store.isPresenting.value || !store.isAutoPlaying.value) {
      stopAutoplayLoop()
      return
    }
    const durationMs = store.autoplaySeconds.value * 1000
    const elapsed = now - stepStartedAt
    autoplayProgress.value = Math.min(1, elapsed / durationMs)

    if (elapsed >= durationMs) {
      const advanced = store.presentNext()
      if (!advanced) {
        store.isAutoPlaying.value = false
        stopAutoplayLoop()
        return
      }
      stepStartedAt = now
      autoplayProgress.value = 0
    }

    autoplayRaf = requestAnimationFrame(tick)
  }

  autoplayRaf = requestAnimationFrame(tick)
}

watch(
  [
    () => store.isPresenting.value,
    () => store.isAutoPlaying.value,
    () => store.autoplaySeconds.value,
    () => store.activePresentationId.value,
    () => store.currentFrameIndex.value,
    () => store.viewTransition.value,
  ],
  ([presenting, playing, _sec, _pres, _idx, transition]) => {
    if (presenting && playing && !transition) {
      startAutoplayLoop()
    } else {
      stopAutoplayLoop()
    }
  }
)

onMounted(() => {
  window.addEventListener('resize', onResize)
})

onUnmounted(() => {
  stopAutoplayLoop()
  window.removeEventListener('resize', onResize)
})

function onPresentationChange(event: Event): void {
  const select = event.target as HTMLSelectElement
  store.startPresentation(select.value, 0)
}

function onSpeedChange(event: Event): void {
  const select = event.target as HTMLSelectElement
  store.setAutoplaySeconds(Number(select.value))
}
</script>

<template>
  <Transition name="fade">
    <div v-if="store.isPresenting.value && currentPres" class="presentation-layer">
      <!-- Top bar: active presentation switcher + current view pill + return breadcrumb + exit -->
      <div class="present-top">
        <div class="present-left">
          <span class="live-dot" :class="{ playing: store.isAutoPlaying.value }" />
          <select
            class="pres-select"
            :value="currentPres.id"
            aria-label="Trocar apresentação"
            @change="onPresentationChange"
          >
            <option
              v-for="p in store.activePresentations.value"
              :key="p.id"
              :value="p.id"
              :disabled="p.frames.length === 0"
            >
              {{ p.name }} ({{ p.frames.length }})
            </option>
          </select>

          <span v-if="store.activeView.value" class="view-pill">
            View: {{ store.activeView.value.name }}
          </span>

          <button
            v-if="lastReturn"
            type="button"
            class="return-btn"
            title="Voltar para a apresentação anterior (Backspace)"
            @click="store.returnFromPresentationJump()"
          >
            ← Voltar para {{ lastReturn.presentationName }} #{{ lastReturn.frameNumber }}
          </button>
        </div>

        <button
          type="button"
          class="exit-btn"
          title="Sair da apresentação (Esc)"
          @click="store.stopPresentation()"
        >
          Sair <kbd>Esc</kbd>
        </button>
      </div>

      <!-- Portal transition veil when diving into / emerging from another View -->
      <Transition name="portal">
        <div
          v-if="store.viewTransition.value"
          class="portal-veil"
          :class="[store.viewTransition.value.phase, store.viewTransition.value.direction]"
        >
          <div class="portal-banner">
            <span class="portal-kicker">
              {{
                store.viewTransition.value.direction === 'in'
                  ? 'Entrando na view'
                  : 'Voltando para'
              }}
            </span>
            <strong class="portal-view-name">{{ store.viewTransition.value.targetViewName }}</strong>
          </div>
        </div>
      </Transition>

      <!-- Floating notes popover anchored right above the focused shape -->
      <Transition name="popover">
        <div
          v-if="currentNode?.notes?.trim() && !store.viewTransition.value"
          :key="currentNode.id"
          class="notes-popover"
          :style="notesPopoverStyle"
        >
          <div class="notes-popover-scroll">
            <div class="notes-title">{{ currentNode.text }}</div>
            <p class="notes-body">{{ currentNode.notes }}</p>
          </div>
        </div>
      </Transition>

      <!-- Bottom dock: cross-presentation link + step controls & autoplay -->
      <div class="present-bottom">
        <!-- Cross-presentation portal jump button -->
        <button
          v-if="linkedTarget && currentFrame?.linkTo"
          type="button"
          class="portal-btn"
          title="Ir para a apresentação linkada (Enter)"
          @click="store.jumpToPresentationLink(currentFrame.linkTo)"
        >
          <span>
            ↗ Ir para <strong>{{ linkedTarget.presentation.name }}</strong> · Frame #{{
              linkedTarget.frameIndex + 1
            }}
            ({{ linkedTarget.frameLabel }})
          </span>
          <kbd>Enter</kbd>
        </button>

        <!-- Step controls + Autoplay -->
        <div class="controls-wrap">
          <div
            v-if="store.isAutoPlaying.value"
            class="autoplay-progress"
            :style="{ transform: `scaleX(${autoplayProgress})` }"
          />

          <div class="controls-bar">
            <button
              type="button"
              class="nav-btn"
              :disabled="stepNumber <= 1 && !lastReturn"
              @click="store.presentPrev()"
            >
              ← Anterior
            </button>

            <span class="step-counter">
              <strong>{{ stepNumber }}</strong> / {{ totalSteps }}
            </span>

            <button
              type="button"
              class="nav-btn primary"
              :disabled="stepNumber >= totalSteps && !linkedTarget"
              @click="store.presentNext()"
            >
              {{ stepNumber >= totalSteps && linkedTarget ? 'Continuar ↗' : 'Próximo →' }}
            </button>

            <div class="bar-divider" />

            <button
              type="button"
              class="nav-btn autoplay-btn"
              :class="{ active: store.isAutoPlaying.value }"
              title="Ligar/pausar autoplay (A)"
              @click="store.toggleAutoPlay()"
            >
              <svg v-if="!store.isAutoPlaying.value" viewBox="0 0 24 24" class="mini-icon">
                <polygon points="6 4 20 12 6 20 6 4" />
              </svg>
              <svg v-else viewBox="0 0 24 24" class="mini-icon">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
              <span>{{ store.isAutoPlaying.value ? 'Pausar' : 'Autoplay' }}</span>
            </button>

            <select
              class="speed-select"
              :value="store.autoplaySeconds.value"
              title="Tempo por bloco no autoplay"
              @change="onSpeedChange"
            >
              <option :value="2">2s</option>
              <option :value="4">4s</option>
              <option :value="6">6s</option>
              <option :value="8">8s</option>
            </select>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.presentation-layer {
  position: fixed;
  inset: 0;
  z-index: 40;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 18px 20px;
}

.present-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.present-left {
  display: flex;
  align-items: center;
  gap: 10px;
  pointer-events: auto;
}

.live-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #34d399;
  box-shadow: 0 0 12px rgba(52, 211, 153, 0.9);
}

.live-dot.playing {
  animation: pulseDot 1.2s ease-in-out infinite;
}

@keyframes pulseDot {
  0%,
  100% {
    transform: scale(1);
    opacity: 1;
  }
  50% {
    transform: scale(1.35);
    opacity: 0.7;
  }
}

.pres-select {
  height: 34px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(15, 23, 42, 0.84);
  backdrop-filter: blur(14px);
  color: #f8fafc;
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  outline: none;
  cursor: pointer;
}

.view-pill {
  height: 30px;
  padding: 0 10px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  background: rgba(167, 139, 250, 0.16);
  border: 1px solid rgba(167, 139, 250, 0.4);
  color: #ddd6fe;
  font-size: 12px;
  font-weight: 500;
}

.return-btn,
.exit-btn {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(15, 23, 42, 0.84);
  backdrop-filter: blur(14px);
  color: #cbd5e1;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s ease;
}

.return-btn:hover {
  border-color: rgba(167, 139, 250, 0.55);
  color: #ddd6fe;
}

.exit-btn:hover {
  border-color: rgba(251, 113, 133, 0.45);
  color: #fda4af;
}

.exit-btn kbd,
.portal-btn kbd {
  font-family: inherit;
  font-size: 10px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(30, 41, 59, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.25);
  color: #94a3b8;
}

.present-bottom {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.portal-veil {
  position: fixed;
  inset: 0;
  z-index: 35;
  pointer-events: none;
  display: flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(
    circle at center,
    rgba(56, 189, 248, 0.16) 0%,
    rgba(15, 23, 42, 0.88) 48%,
    rgba(8, 11, 18, 0.96) 100%
  );
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  transition: opacity 0.28s ease;
}

.portal-veil.diving {
  opacity: 1;
}

.portal-veil.emerging {
  opacity: 0;
}

.portal-banner {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 16px 28px;
  border-radius: 18px;
  background: rgba(15, 23, 42, 0.78);
  border: 1px solid rgba(167, 139, 250, 0.45);
  box-shadow: 0 0 42px rgba(167, 139, 250, 0.25);
  transform: scale(1);
  transition: transform 0.28s ease;
}

.portal-veil.emerging .portal-banner {
  transform: scale(1.14);
}

.portal-kicker {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: #a78bfa;
}

.portal-view-name {
  font-size: 20px;
  font-weight: 700;
  color: #f8fafc;
  letter-spacing: 0.01em;
}

.portal-enter-active {
  transition: opacity 0.24s ease;
}

.portal-leave-active {
  transition: opacity 0.24s ease;
}

.portal-enter-from,
.portal-leave-to {
  opacity: 0;
}

.notes-popover {
  position: fixed;
  transform: translateX(-50%);
  pointer-events: auto;
  width: 460px;
  max-width: calc(100vw - 32px);
  padding: 14px 18px;
  border-radius: 16px;
  background: rgba(15, 23, 42, 0.92);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  border: 1px solid rgba(56, 189, 248, 0.34);
  box-shadow:
    0 20px 48px rgba(0, 0, 0, 0.55),
    0 0 24px rgba(56, 189, 248, 0.12);
}

.notes-popover-scroll {
  max-height: 36vh;
  overflow-y: auto;
}

.notes-popover::after {
  content: '';
  position: absolute;
  left: 50%;
  bottom: -6px;
  width: 11px;
  height: 11px;
  transform: translateX(-50%) rotate(45deg);
  background: rgba(15, 23, 42, 0.96);
  border-right: 1px solid rgba(56, 189, 248, 0.34);
  border-bottom: 1px solid rgba(56, 189, 248, 0.34);
}

.notes-title {
  font-size: 13px;
  font-weight: 600;
  color: #7dd3fc;
  margin-bottom: 5px;
}

.notes-body {
  font-size: 13.5px;
  line-height: 1.5;
  color: #e2e8f0;
  white-space: pre-wrap;
}

.portal-btn {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  height: 38px;
  padding: 0 16px;
  border-radius: 12px;
  border: 1px solid rgba(167, 139, 250, 0.65);
  background: rgba(88, 28, 135, 0.35);
  backdrop-filter: blur(16px);
  color: #e9d5ff;
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
  box-shadow: 0 0 24px rgba(167, 139, 250, 0.28);
  transition: all 0.16s ease;
}

.portal-btn:hover {
  background: rgba(124, 58, 237, 0.42);
  transform: translateY(-1px);
}

.controls-wrap {
  pointer-events: auto;
  position: relative;
  border-radius: 14px;
  overflow: hidden;
  background: rgba(15, 23, 42, 0.86);
  backdrop-filter: blur(16px);
  border: 1px solid rgba(148, 163, 184, 0.2);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
}

.autoplay-progress {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2.5px;
  transform-origin: left center;
  background: linear-gradient(90deg, #34d399, #38bdf8);
}

.controls-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
}

.bar-divider {
  width: 1px;
  height: 20px;
  background: rgba(148, 163, 184, 0.2);
  margin: 0 2px;
}

.nav-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  background: rgba(30, 41, 59, 0.55);
  color: #e2e8f0;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.14s ease;
}

.nav-btn:hover:not(:disabled) {
  background: rgba(51, 65, 85, 0.75);
}

.nav-btn.primary {
  border-color: rgba(56, 189, 248, 0.45);
  background: rgba(56, 189, 248, 0.18);
  color: #7dd3fc;
}

.nav-btn.primary:hover:not(:disabled) {
  background: rgba(56, 189, 248, 0.3);
}

.nav-btn.autoplay-btn.active {
  border-color: rgba(52, 211, 153, 0.55);
  background: rgba(52, 211, 153, 0.18);
  color: #6ee7b7;
}

.nav-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.mini-icon {
  width: 13px;
  height: 13px;
  fill: currentColor;
}

.speed-select {
  height: 32px;
  padding: 0 8px;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  background: rgba(11, 15, 26, 0.72);
  color: #cbd5e1;
  font-family: inherit;
  font-size: 12px;
  outline: none;
  cursor: pointer;
}

.step-counter {
  font-size: 12.5px;
  color: #94a3b8;
  min-width: 52px;
  text-align: center;
}

.step-counter strong {
  color: #f8fafc;
}

.fade-enter-active,
.fade-leave-active,
.popover-enter-active,
.popover-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.popover-enter-from,
.popover-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(8px) scale(0.98);
}
</style>
