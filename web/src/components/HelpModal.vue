<script setup lang="ts">
import { useProjectsStore } from '../composables/useProjectsStore'

const store = useProjectsStore()

const shortcuts = [
  { keys: ['R'], description: 'Select Idea tool (click on canvas to place)' },
  { keys: ['D'], description: 'Select Decision tool (click on canvas to place)' },
  { keys: ['T'], description: 'Switch selected node type (Idea ↔ Decision)' },
  { keys: ['Ctrl', 'Arrows'], description: 'Create and connect a new Idea in arrow direction' },
  {
    keys: ['Ctrl', 'Shift', 'Arrows'],
    description: 'Create and connect a new Decision in arrow direction',
  },
  { keys: ['Alt', 'Arrows'], description: 'Navigate between nodes in arrow direction' },
  { keys: ['Ctrl', 'Z'], description: 'Undo' },
  { keys: ['Ctrl', 'Shift', 'Z'], description: 'Redo — or Ctrl + Y' },
  { keys: ['Double-click', 'Enter'], description: 'Edit text of selected node' },
  { keys: ['Double-click edge'], description: 'Toggle bidirectional flow (↔) or Yes/No branch' },
  { keys: ['B'], description: 'Toggle selected connection between → and ↔' },
  { keys: ['Shift', 'Drag'], description: 'Connect nodes (or drag from edge handles)' },
  { keys: ['Delete', 'Backspace'], description: 'Delete selected node or connection' },
  { keys: ['P'], description: 'Open Presentations manager' },
  { keys: ['← / →', 'Space'], description: 'Navigate frames during presentation' },
  { keys: ['A'], description: 'Play or pause Autoplay during presentation' },
  {
    keys: ['Enter', 'Backspace'],
    description: 'Dive into linked presentation / Return to previous',
  },
  { keys: ['0'], description: 'Center and fit view' },
  { keys: ['?'], description: 'Open or close this help modal' },
  { keys: ['Esc'], description: 'Cancel tool, editing, selection, or close modal' },
]

function close(): void {
  store.isHelpOpen.value = false
}
</script>

<template>
  <Transition name="modal">
    <div
      v-if="store.isHelpOpen.value"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-title"
      @mousedown.self="close"
    >
      <div class="modal-card">
        <div class="modal-header">
          <h2 id="help-title">Fluin Shortcuts</h2>
          <button type="button" class="close-btn" title="Close (Esc)" @click="close">×</button>
        </div>

        <ul class="shortcut-list">
          <li v-for="item in shortcuts" :key="item.description" class="shortcut-row">
            <span class="shortcut-desc">{{ item.description }}</span>
            <span class="shortcut-keys">
              <kbd v-for="k in item.keys" :key="k" class="kbd">{{ k }}</kbd>
            </span>
          </li>
        </ul>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(4, 7, 14, 0.65);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

.modal-card {
  width: 100%;
  max-width: 480px;
  max-height: 85vh;
  overflow-y: auto;
  padding: 18px 20px 20px;
  border-radius: 18px;
  background: rgba(15, 23, 42, 0.94);
  border: 1px solid rgba(148, 163, 184, 0.22);
  box-shadow:
    0 24px 60px rgba(0, 0, 0, 0.6),
    inset 0 1px 0 rgba(255, 255, 255, 0.06);
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.modal-header h2 {
  font-size: 15px;
  font-weight: 600;
  color: #f8fafc;
}

.close-btn {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #94a3b8;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.close-btn:hover {
  background: rgba(148, 163, 184, 0.16);
  color: #f8fafc;
}

.shortcut-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 10px;
  border-radius: 10px;
  background: rgba(11, 15, 26, 0.55);
  border: 1px solid rgba(148, 163, 184, 0.1);
}

.shortcut-desc {
  font-size: 12.5px;
  color: #cbd5e1;
}

.shortcut-keys {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.kbd {
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(30, 41, 59, 0.9);
  border: 1px solid rgba(148, 163, 184, 0.28);
  color: #e2e8f0;
  white-space: nowrap;
}

.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.16s ease;
}

.modal-enter-active .modal-card,
.modal-leave-active .modal-card {
  transition:
    transform 0.16s ease,
    opacity 0.16s ease;
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-from .modal-card,
.modal-leave-to .modal-card {
  transform: scale(0.96) translateY(-6px);
  opacity: 0;
}
</style>
