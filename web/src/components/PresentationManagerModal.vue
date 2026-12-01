<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useProjectsStore } from '../composables/useProjectsStore'

const store = useProjectsStore()

const newPresName = ref('')
const selectedPresId = ref<string | null>(null)
const pickerViewId = ref<string>('')
const pickerNodeId = ref<string>('')

// Inline link editor per frame (frameId-based, resilient to reordering)
const editingLinkFrameId = ref<string | null>(null)
const linkTargetPresId = ref<string>('')
const linkTargetFrameId = ref<string>('')

const selectedPres = computed(
  () => store.activePresentations.value.find((p) => p.id === selectedPresId.value) ?? null
)

const pickerNodes = computed(() => {
  const view = store.activeViews.value.find((v) => v.id === pickerViewId.value)
  return view?.nodes ?? []
})

const linkTargetPres = computed(
  () => store.activePresentations.value.find((p) => p.id === linkTargetPresId.value) ?? null
)

// Pre-resolve frame info & links once per change instead of repeatedly in the template
const enrichedFrames = computed(() => {
  const pres = selectedPres.value
  if (!pres) return []
  return pres.frames.map((frame, index) => ({
    frame,
    index,
    info: store.resolveFrameInfo(frame),
    link: store.resolvePresentationLink(frame.linkTo),
  }))
})

const linkTargetFrames = computed(() => {
  const pres = linkTargetPres.value
  if (!pres) return []
  return pres.frames.map((tf, tidx) => ({
    id: tf.id,
    index: tidx,
    info: store.resolveFrameInfo(tf),
  }))
})

function syncPickerSelection(): void {
  if (
    !pickerViewId.value ||
    !store.activeViews.value.some((v) => v.id === pickerViewId.value)
  ) {
    pickerViewId.value = store.activeViewId.value ?? store.activeViews.value[0]?.id ?? ''
  }
  const nodes = pickerNodes.value
  if (!nodes.some((n) => n.id === pickerNodeId.value)) {
    pickerNodeId.value = nodes[0]?.id ?? ''
  }
}

watch(
  () => store.isPresentationManagerOpen.value,
  (open) => {
    if (!open) {
      editingLinkFrameId.value = null
      return
    }
    if (
      !selectedPresId.value ||
      !store.activePresentations.value.some((p) => p.id === selectedPresId.value)
    ) {
      selectedPresId.value = store.activePresentations.value[0]?.id ?? null
    }
    syncPickerSelection()
  }
)

watch([pickerViewId, () => pickerNodes.value.length], () => {
  const nodes = pickerNodes.value
  if (!nodes.some((n) => n.id === pickerNodeId.value)) {
    pickerNodeId.value = nodes[0]?.id ?? ''
  }
})

// Only reset linkTargetFrameId if it does not belong to the newly chosen presentation
watch(linkTargetPresId, () => {
  const frames = linkTargetPres.value?.frames ?? []
  if (!frames.some((f) => f.id === linkTargetFrameId.value)) {
    linkTargetFrameId.value = frames[0]?.id ?? ''
  }
})

function handleCreatePresentation(): void {
  const created = store.createPresentation(newPresName.value)
  newPresName.value = ''
  selectedPresId.value = created.id
  syncPickerSelection()
}

function handleRemovePresentation(id: string): void {
  store.removePresentation(id)
  if (selectedPresId.value === id) {
    selectedPresId.value = store.activePresentations.value[0]?.id ?? null
  }
}

function handleAddFrame(): void {
  if (!selectedPres.value || !pickerViewId.value || !pickerNodeId.value) return
  store.addFrameToPresentation(selectedPres.value.id, pickerViewId.value, pickerNodeId.value)
}

function handleAddAllFromView(): void {
  if (!selectedPres.value || !pickerViewId.value) return
  store.addAllViewNodesToPresentation(selectedPres.value.id, pickerViewId.value)
}

function openFrameLinkEditor(frameId: string): void {
  if (!selectedPres.value) return
  if (editingLinkFrameId.value === frameId) {
    editingLinkFrameId.value = null
    return
  }
  const frame = selectedPres.value.frames.find((f) => f.id === frameId)
  editingLinkFrameId.value = frameId

  if (frame?.linkTo) {
    linkTargetPresId.value = frame.linkTo.presentationId
    linkTargetFrameId.value = frame.linkTo.frameId
  } else {
    const other =
      store.activePresentations.value.find(
        (p) => p.id !== selectedPres.value!.id && p.frames.length > 0
      ) ??
      store.activePresentations.value.find((p) => p.id !== selectedPres.value!.id) ??
      selectedPres.value
    linkTargetPresId.value = other?.id ?? ''
    linkTargetFrameId.value = other?.frames[0]?.id ?? ''
  }
}

function saveFrameLink(frameId: string): void {
  if (!selectedPres.value || !linkTargetPresId.value || !linkTargetFrameId.value) return
  store.setFramePresentationLink(selectedPres.value.id, frameId, {
    presentationId: linkTargetPresId.value,
    frameId: linkTargetFrameId.value,
  })
  editingLinkFrameId.value = null
}

function clearFrameLink(frameId: string): void {
  if (!selectedPres.value) return
  store.setFramePresentationLink(selectedPres.value.id, frameId, null)
  editingLinkFrameId.value = null
}

function close(): void {
  store.isPresentationManagerOpen.value = false
}
</script>

<template>
  <Transition name="modal">
    <div
      v-if="store.isPresentationManagerOpen.value"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pres-modal-title"
      @mousedown.self="close"
    >
      <div class="modal-card">
        <div class="modal-header">
          <div>
            <h2 id="pres-modal-title">Apresentações do Projeto</h2>
            <p class="subtitle">
              Monte sequências de frames misturando blocos de qualquer View e linke uma apresentação à outra.
            </p>
          </div>
          <button type="button" class="close-btn" title="Fechar (Esc)" @click="close">×</button>
        </div>

        <div class="modal-body">
          <!-- Left: presentations list -->
          <aside class="pres-sidebar">
            <form class="create-form" @submit.prevent="handleCreatePresentation">
              <input
                v-model="newPresName"
                type="text"
                class="input"
                placeholder="Nova apresentação..."
                maxlength="48"
              />
              <button type="submit" class="btn-add" title="Criar apresentação">+</button>
            </form>

            <div v-if="store.activePresentations.value.length > 0" class="pres-list">
              <div
                v-for="pres in store.activePresentations.value"
                :key="pres.id"
                class="pres-item"
                :class="{ active: pres.id === selectedPresId }"
                @click="selectedPresId = pres.id"
              >
                <div class="pres-item-info">
                  <span class="pres-name">{{ pres.name }}</span>
                  <span class="pres-meta">{{ pres.frames.length }} frames</span>
                </div>
                <button
                  type="button"
                  class="icon-btn danger"
                  title="Remover apresentação"
                  @click.stop="handleRemovePresentation(pres.id)"
                >
                  ×
                </button>
              </div>
            </div>

            <p v-else class="empty-hint">
              Crie sua primeira apresentação acima para montar a ordem dos frames.
            </p>
          </aside>

          <!-- Right: selected presentation frame builder -->
          <section class="pres-editor">
            <template v-if="selectedPres">
              <div class="editor-head">
                <input
                  :value="selectedPres.name"
                  type="text"
                  class="title-input"
                  aria-label="Nome da apresentação"
                  @change="
                    store.renamePresentation(
                      selectedPres.id,
                      ($event.target as HTMLInputElement).value
                    )
                  "
                />
                <button
                  type="button"
                  class="btn-play"
                  :disabled="selectedPres.frames.length === 0"
                  @click="store.startPresentation(selectedPres.id, 0)"
                >
                  ▶ Apresentar
                </button>
              </div>

              <!-- Add frame bar -->
              <div class="picker-bar">
                <select v-model="pickerViewId" class="select">
                  <option v-for="v in store.activeViews.value" :key="v.id" :value="v.id">
                    View: {{ v.name }}
                  </option>
                </select>

                <select v-model="pickerNodeId" class="select" :disabled="pickerNodes.length === 0">
                  <option v-if="pickerNodes.length === 0" value="">Sem blocos nessa view</option>
                  <option v-for="n in pickerNodes" :key="n.id" :value="n.id">
                    {{ n.kind === 'decision' ? '◆' : '▭' }} {{ n.text || 'Sem título' }}
                  </option>
                </select>

                <button
                  type="button"
                  class="btn-primary"
                  :disabled="!pickerNodeId"
                  @click="handleAddFrame"
                >
                  + Frame
                </button>

                <button
                  type="button"
                  class="btn-secondary"
                  :disabled="pickerNodes.length === 0"
                  title="Adicionar todos os blocos desta View na ordem do fluxo"
                  @click="handleAddAllFromView"
                >
                  + Todos da View
                </button>
              </div>

              <!-- Ordered frames list -->
              <div v-if="enrichedFrames.length > 0" class="frames-list">
                <div
                  v-for="item in enrichedFrames"
                  :key="item.frame.id"
                  class="frame-card"
                >
                  <div class="frame-row">
                    <span class="frame-num">#{{ item.index + 1 }}</span>
                    <span class="kind-pill" :class="item.info.nodeKind">
                      {{ item.info.nodeKind === 'decision' ? '◆' : '▭' }}
                    </span>
                    <div class="frame-main">
                      <span class="frame-title">{{ item.info.nodeText }}</span>
                      <span class="frame-view">{{ item.info.viewName }}</span>
                    </div>

                    <span v-if="item.link" class="frame-link-badge">
                      ↗ {{ item.link.presentation.name }} #{{ item.link.frameIndex + 1 }}
                    </span>

                    <div class="frame-actions">
                      <button
                        type="button"
                        class="icon-btn"
                        :class="{
                          active: editingLinkFrameId === item.frame.id || Boolean(item.frame.linkTo),
                        }"
                        title="Linkar este frame a outra apresentação"
                        @click="openFrameLinkEditor(item.frame.id)"
                      >
                        ↗
                      </button>
                      <button
                        type="button"
                        class="icon-btn"
                        :disabled="item.index === 0"
                        title="Mover para cima"
                        @click="
                          store.movePresentationFrame(
                            selectedPres.id,
                            item.index,
                            item.index - 1
                          )
                        "
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        class="icon-btn"
                        :disabled="item.index === enrichedFrames.length - 1"
                        title="Mover para baixo"
                        @click="
                          store.movePresentationFrame(
                            selectedPres.id,
                            item.index,
                            item.index + 1
                          )
                        "
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        class="icon-btn danger"
                        title="Remover frame"
                        @click="store.removeFrameFromPresentation(selectedPres.id, item.frame.id)"
                      >
                        ×
                      </button>
                    </div>
                  </div>

                  <!-- Inline cross-presentation link editor -->
                  <div v-if="editingLinkFrameId === item.frame.id" class="link-editor">
                    <span class="link-label">Ir para apresentação:</span>
                    <select v-model="linkTargetPresId" class="select small">
                      <option
                        v-for="p in store.activePresentations.value"
                        :key="p.id"
                        :value="p.id"
                      >
                        {{ p.name }} ({{ p.frames.length }} frames)
                      </option>
                    </select>

                    <select
                      v-model="linkTargetFrameId"
                      class="select small"
                      :disabled="linkTargetFrames.length === 0"
                    >
                      <option v-if="linkTargetFrames.length === 0" value="">Sem frames</option>
                      <option
                        v-for="tf in linkTargetFrames"
                        :key="tf.id"
                        :value="tf.id"
                      >
                        Frame #{{ tf.index + 1 }} — {{ tf.info.nodeText }}
                      </option>
                    </select>

                    <button
                      v-if="item.frame.linkTo"
                      type="button"
                      class="btn-link-clear"
                      @click="clearFrameLink(item.frame.id)"
                    >
                      Limpar
                    </button>
                    <button
                      type="button"
                      class="btn-link-save"
                      :disabled="!linkTargetFrameId"
                      @click="saveFrameLink(item.frame.id)"
                    >
                      Salvar
                    </button>
                  </div>
                </div>
              </div>

              <div v-else class="empty-frames">
                Nenhum frame ainda. Selecione uma View e um bloco acima e clique em
                <strong>+ Frame</strong> ou <strong>+ Todos da View</strong>.
              </div>
            </template>

            <div v-else class="empty-frames">
              Selecione ou crie uma apresentação à esquerda para começar.
            </div>
          </section>
        </div>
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
  background: rgba(4, 7, 14, 0.7);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.modal-card {
  width: 100%;
  max-width: 860px;
  max-height: 82vh;
  display: flex;
  flex-direction: column;
  border-radius: 18px;
  background: rgba(15, 23, 42, 0.96);
  border: 1px solid rgba(148, 163, 184, 0.22);
  box-shadow:
    0 24px 64px rgba(0, 0, 0, 0.65),
    inset 0 1px 0 rgba(255, 255, 255, 0.06);
  overflow: hidden;
}

.modal-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.14);
}

.modal-header h2 {
  font-size: 16px;
  font-weight: 600;
  color: #f8fafc;
}

.subtitle {
  margin-top: 3px;
  font-size: 12px;
  color: #94a3b8;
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

.modal-body {
  display: grid;
  grid-template-columns: 235px 1fr;
  min-height: 410px;
  overflow: hidden;
}

.pres-sidebar {
  border-right: 1px solid rgba(148, 163, 184, 0.14);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
}

.create-form {
  display: flex;
  gap: 6px;
}

.input,
.select {
  height: 32px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(11, 15, 26, 0.78);
  color: #f8fafc;
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
  min-width: 0;
}

.input {
  flex: 1;
}

.input:focus,
.select:focus {
  border-color: rgba(56, 189, 248, 0.65);
}

.btn-add {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(56, 189, 248, 0.18);
  color: #7dd3fc;
  font-size: 18px;
  cursor: pointer;
  flex-shrink: 0;
}

.pres-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pres-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 10px;
  cursor: pointer;
  color: #cbd5e1;
  transition: background 0.14s ease;
}

.pres-item:hover {
  background: rgba(148, 163, 184, 0.12);
}

.pres-item.active {
  background: rgba(56, 189, 248, 0.16);
  color: #e0f2fe;
}

.pres-item-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.pres-name {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pres-meta {
  font-size: 11px;
  color: #64748b;
}

.pres-editor {
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
}

.editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.title-input {
  flex: 1;
  height: 34px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: rgba(11, 15, 26, 0.55);
  color: #f8fafc;
  font-family: inherit;
  font-size: 14px;
  font-weight: 600;
  outline: none;
}

.title-input:focus {
  border-color: rgba(56, 189, 248, 0.55);
}

.btn-play {
  height: 34px;
  padding: 0 14px;
  border-radius: 10px;
  border: 1px solid rgba(52, 211, 153, 0.55);
  background: rgba(52, 211, 153, 0.2);
  color: #6ee7b7;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.btn-play:hover:not(:disabled) {
  background: rgba(52, 211, 153, 0.3);
  color: #a7f3d0;
}

.btn-play:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.picker-bar {
  display: grid;
  grid-template-columns: 1fr 1.2fr auto auto;
  gap: 7px;
}

.btn-primary,
.btn-secondary {
  height: 32px;
  padding: 0 11px;
  border-radius: 9px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.btn-primary {
  border: 1px solid rgba(56, 189, 248, 0.5);
  background: rgba(56, 189, 248, 0.18);
  color: #7dd3fc;
}

.btn-secondary {
  border: 1px solid rgba(167, 139, 250, 0.4);
  background: rgba(167, 139, 250, 0.14);
  color: #ddd6fe;
}

.btn-primary:disabled,
.btn-secondary:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.frames-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.frame-card {
  border-radius: 11px;
  background: rgba(11, 15, 26, 0.65);
  border: 1px solid rgba(148, 163, 184, 0.14);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.frame-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.frame-num {
  font-size: 11.5px;
  font-weight: 700;
  color: #64748b;
  min-width: 24px;
}

.kind-pill {
  font-size: 12px;
}

.kind-pill.idea {
  color: #38bdf8;
}

.kind-pill.decision {
  color: #fbbf24;
}

.frame-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.frame-title {
  font-size: 13px;
  color: #f1f5f9;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.frame-view {
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(167, 139, 250, 0.14);
  color: #c4b5fd;
  white-space: nowrap;
}

.frame-link-badge {
  font-size: 10.5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(124, 58, 237, 0.22);
  border: 1px solid rgba(167, 139, 250, 0.45);
  color: #ddd6fe;
  white-space: nowrap;
}

.frame-actions {
  display: flex;
  align-items: center;
  gap: 3px;
}

.icon-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #94a3b8;
  font-size: 13px;
  cursor: pointer;
}

.icon-btn:hover:not(:disabled) {
  background: rgba(148, 163, 184, 0.16);
  color: #f8fafc;
}

.icon-btn.active {
  color: #c4b5fd;
  background: rgba(167, 139, 250, 0.18);
}

.icon-btn.danger:hover:not(:disabled) {
  background: rgba(251, 113, 133, 0.18);
  color: #fda4af;
}

.icon-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.link-editor {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.12);
}

.link-label {
  font-size: 11px;
  color: #94a3b8;
}

.select.small {
  height: 28px;
  font-size: 11.5px;
  flex: 1;
  min-width: 130px;
}

.btn-link-save,
.btn-link-clear {
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}

.btn-link-save {
  border: 1px solid rgba(167, 139, 250, 0.55);
  background: rgba(167, 139, 250, 0.2);
  color: #ddd6fe;
}

.btn-link-clear {
  border: 1px solid rgba(251, 113, 133, 0.35);
  background: rgba(251, 113, 133, 0.1);
  color: #fda4af;
}

.empty-hint,
.empty-frames {
  padding: 24px 12px;
  text-align: center;
  font-size: 12.5px;
  color: #64748b;
  line-height: 1.5;
}

.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.16s ease;
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

@media (max-width: 760px) {
  .modal-body {
    grid-template-columns: 1fr;
  }
  .pres-sidebar {
    border-right: none;
    border-bottom: 1px solid rgba(148, 163, 184, 0.14);
  }
  .picker-bar {
    grid-template-columns: 1fr 1fr;
  }
}
</style>
