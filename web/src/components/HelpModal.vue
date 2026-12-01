<script setup lang="ts">
import { useProjectsStore } from '../composables/useProjectsStore'

const store = useProjectsStore()

const shortcuts = [
  { keys: ['R'], description: 'Ativar ferramenta Ideia (clique no canvas para posicionar)' },
  { keys: ['D'], description: 'Ativar ferramenta Decisão (clique no canvas para posicionar)' },
  { keys: ['T'], description: 'Trocar tipo do bloco selecionado (Ideia ↔ Decisão)' },
  { keys: ['Ctrl', 'Setas'], description: 'Criar e conectar nova Ideia na direção da seta' },
  { keys: ['Ctrl', 'Shift', 'Setas'], description: 'Criar e conectar nova Decisão na direção da seta' },
  { keys: ['Alt', 'Setas'], description: 'Navegar entre os blocos na direção da seta' },
  { keys: ['Ctrl', 'Z'], description: 'Desfazer (Undo)' },
  { keys: ['Ctrl', 'Shift', 'Z'], description: 'Refazer (Redo) — ou Ctrl + Y' },
  { keys: ['Duplo clique', 'Enter'], description: 'Editar texto do bloco selecionado' },
  { keys: ['Duplo clique na seta'], description: 'Alternar ramo de decisão entre Sim e Não' },
  { keys: ['Shift', 'Arrastar'], description: 'Conectar blocos (ou arraste das bolinhas)' },
  { keys: ['Delete', 'Backspace'], description: 'Remover bloco ou conexão selecionada' },
  { keys: ['P'], description: 'Abrir gerenciador de Apresentações' },
  { keys: ['← / →', 'Espaço'], description: 'Navegar entre frames durante a apresentação' },
  { keys: ['A'], description: 'Ligar ou pausar o Autoplay durante a apresentação' },
  { keys: ['Enter', 'Backspace'], description: 'Abrir link de apresentação / Voltar à anterior' },
  { keys: ['0'], description: 'Centralizar e enquadrar a visão' },
  { keys: ['?'], description: 'Abrir ou fechar esta ajuda' },
  { keys: ['Esc'], description: 'Cancelar ferramenta, edição, seleção ou fechar modal' },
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
          <h2 id="help-title">Atalhos do Fluin</h2>
          <button type="button" class="close-btn" title="Fechar (Esc)" @click="close">
            ×
          </button>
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
  transition: transform 0.16s ease, opacity 0.16s ease;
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
