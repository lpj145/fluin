<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useProjectsStore } from '../composables/useProjectsStore'

const store = useProjectsStore()

const isNotesOpen = ref(false)
const notesDraft = ref('')
let notesHistoryRecorded = false

const node = computed(() => store.selectedNode.value)

watch(
  () => node.value?.id,
  () => {
    isNotesOpen.value = false
    notesHistoryRecorded = false
    notesDraft.value = node.value?.notes ?? ''
  },
  { immediate: true }
)

function toggleNotes(): void {
  if (!node.value) return
  isNotesOpen.value = !isNotesOpen.value
  if (isNotesOpen.value) {
    notesDraft.value = node.value.notes ?? ''
    notesHistoryRecorded = false
  }
}

function onNotesFocus(): void {
  notesHistoryRecorded = false
}

function onNotesInput(): void {
  if (!node.value) return
  const shouldRecord = !notesHistoryRecorded
  notesHistoryRecorded = true
  store.updateNodeNotes(node.value.id, notesDraft.value, shouldRecord)
}

function onNotesBlur(): void {
  if (!node.value) return
  store.updateNodeNotes(node.value.id, notesDraft.value, false)
  notesHistoryRecorded = false
}
</script>

<template>
  <Transition name="dock">
    <div v-if="node && !store.isPresenting.value" class="details-dock">
      <Transition name="pop">
        <div v-if="isNotesOpen" class="popover-card">
          <div class="popover-head">
            <span>Notas / Detalhes (exibidos na apresentação)</span>
            <button type="button" class="mini-close" @click="isNotesOpen = false">×</button>
          </div>
          <textarea
            v-model="notesDraft"
            rows="3"
            class="notes-area"
            placeholder="Escreva explicações, contexto ou pontos de fala para este bloco..."
            @focus="onNotesFocus"
            @input="onNotesInput"
            @blur="onNotesBlur"
          />
        </div>
      </Transition>

      <div class="action-pill">
        <button
          type="button"
          class="pill-btn"
          :class="{ active: isNotesOpen, filled: Boolean(node.notes?.trim()) }"
          @click="toggleNotes"
        >
          <span>Notas</span>
          <span v-if="node.notes?.trim()" class="dot" />
        </button>

        <div class="pill-divider" />

        <button
          type="button"
          class="pill-btn"
          title="Alternar entre Ideia e Decisão (T)"
          @click="store.toggleNodeKind(node.id)"
        >
          {{ node.kind === 'idea' ? 'Trocar para Decisão' : 'Trocar para Ideia' }}
        </button>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.details-dock {
  position: fixed;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 25;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.popover-card {
  width: 340px;
  max-width: calc(100vw - 24px);
  padding: 12px 14px;
  border-radius: 14px;
  background: rgba(15, 23, 42, 0.94);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  border: 1px solid rgba(148, 163, 184, 0.22);
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  font-weight: 600;
  color: #94a3b8;
}

.mini-close {
  border: none;
  background: transparent;
  color: #94a3b8;
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
}

.mini-close:hover {
  color: #f8fafc;
}

.notes-area {
  width: 100%;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(11, 15, 26, 0.78);
  color: #f8fafc;
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
  resize: vertical;
  line-height: 1.45;
}

.notes-area:focus {
  border-color: rgba(167, 139, 250, 0.65);
}

.action-pill {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 8px;
  border-radius: 14px;
  background: rgba(15, 23, 42, 0.84);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid rgba(148, 163, 184, 0.18);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
}

.pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: #cbd5e1;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.14s ease;
}

.pill-btn:hover {
  background: rgba(148, 163, 184, 0.14);
  color: #f8fafc;
}

.pill-btn.active,
.pill-btn.filled {
  background: rgba(167, 139, 250, 0.16);
  border-color: rgba(167, 139, 250, 0.42);
  color: #ddd6fe;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #a78bfa;
}

.pill-divider {
  width: 1px;
  height: 18px;
  background: rgba(148, 163, 184, 0.2);
  margin: 0 2px;
}

.dock-enter-active,
.dock-leave-active,
.pop-enter-active,
.pop-leave-active {
  transition: opacity 0.16s ease, transform 0.16s ease;
}

.dock-enter-from,
.dock-leave-to,
.pop-enter-from,
.pop-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
</style>
