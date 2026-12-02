<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useProjectsStore } from '../composables/useProjectsStore'

const store = useProjectsStore()

const newProjectName = ref('')
const newViewName = ref('')

const renaming = ref<{ kind: 'project' | 'view'; id: string; draft: string } | null>(null)
const confirmingDelete = ref<'project' | 'view' | null>(null)
const confirmingItemId = ref<string | null>(null)

const toolbarRef = ref<HTMLElement | null>(null)
const importInputRef = ref<HTMLInputElement | null>(null)
const importError = ref<string | null>(null)
const projectInputRef = ref<HTMLInputElement | null>(null)
const viewInputRef = ref<HTMLInputElement | null>(null)

function resetTransientUi(): void {
  importError.value = null
  renaming.value = null
  confirmingDelete.value = null
  confirmingItemId.value = null
}

function toggleMenu(menu: 'project' | 'view'): void {
  resetTransientUi()
  store.openTopMenu.value = store.openTopMenu.value === menu ? null : menu
  if (store.openTopMenu.value === 'project') {
    nextTick(() => projectInputRef.value?.focus())
  } else if (store.openTopMenu.value === 'view') {
    nextTick(() => viewInputRef.value?.focus())
  }
}

function handleDeleteActiveProject(): void {
  const id = store.activeProjectId.value
  if (!id) return
  confirmingItemId.value = null
  if (confirmingDelete.value !== 'project') {
    confirmingDelete.value = 'project'
    return
  }
  store.removeProject(id)
  resetTransientUi()
  store.openTopMenu.value = null
}

function handleDeleteActiveView(): void {
  const id = store.activeViewId.value
  if (!id) return
  confirmingItemId.value = null
  if (confirmingDelete.value !== 'view') {
    confirmingDelete.value = 'view'
    return
  }
  store.removeView(id)
  resetTransientUi()
  store.openTopMenu.value = null
}

function startRename(kind: 'project' | 'view', id: string, currentName: string): void {
  confirmingDelete.value = null
  confirmingItemId.value = null
  renaming.value = { kind, id, draft: currentName }
  nextTick(() => {
    const input = toolbarRef.value?.querySelector<HTMLInputElement>('.rename-input')
    input?.focus()
    input?.select()
  })
}

function commitRename(): void {
  if (!renaming.value) return
  const { kind, id, draft } = renaming.value
  renaming.value = null
  if (kind === 'project') store.renameProject(id, draft)
  else store.renameView(id, draft)
}

function cancelRename(): void {
  renaming.value = null
}

function handleSelectProject(id: string): void {
  store.selectProject(id)
  resetTransientUi()
  store.openTopMenu.value = null
}

function handleCreateProject(): void {
  store.createProject(newProjectName.value)
  newProjectName.value = ''
  resetTransientUi()
  store.openTopMenu.value = null
}

function handleRemoveProject(id: string): void {
  confirmingDelete.value = null
  if (confirmingItemId.value !== id) {
    confirmingItemId.value = id
    return
  }
  store.removeProject(id)
  confirmingItemId.value = null
}

function handleSelectView(id: string): void {
  store.selectView(id)
  resetTransientUi()
  store.openTopMenu.value = null
}

function handleCreateView(): void {
  store.createView(newViewName.value)
  newViewName.value = ''
  resetTransientUi()
  store.openTopMenu.value = null
}

function handleDuplicateView(id: string): void {
  store.duplicateView(id)
  resetTransientUi()
  store.openTopMenu.value = null
}

function handleRemoveView(id: string): void {
  confirmingDelete.value = null
  if (confirmingItemId.value !== id) {
    confirmingItemId.value = id
    return
  }
  store.removeView(id)
  confirmingItemId.value = null
}

function handleSelectIdeaTool(): void {
  resetTransientUi()
  store.openTopMenu.value = null
  store.setActiveTool('idea')
}

function handleSelectDecisionTool(): void {
  resetTransientUi()
  store.openTopMenu.value = null
  store.setActiveTool('decision')
}

function openPresentations(): void {
  resetTransientUi()
  store.openTopMenu.value = null
  store.isPresentationManagerOpen.value = true
}

const syncLabels = {
  idle: { text: '', title: '' },
  'local-only': {
    text: 'Local',
    title: 'No server connected — changes are saved in this browser only. Click to retry.',
  },
  syncing: { text: 'Syncing…', title: 'Syncing with the server…' },
  synced: { text: 'Synced', title: 'All changes are saved on the server. Click to sync now.' },
  error: { text: 'Sync error', title: 'Sync failed — click to retry.' },
} as const

const syncLabel = computed(() => syncLabels[store.syncStatus.value])

function fileSafeName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'project'
}

function handleExportProject(): void {
  const project = store.activeProject.value
  const json = store.exportActiveProject()
  if (!project || !json) return
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${fileSafeName(project.name)}.fluin.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function handleImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    store.importProjects(await file.text())
    resetTransientUi()
    store.openTopMenu.value = null
  } catch (err) {
    importError.value = err instanceof Error ? err.message : 'Could not import this file.'
  }
}

function onClickOutside(event: MouseEvent): void {
  if (!store.openTopMenu.value) return
  const target = event.target as Node | null
  if (toolbarRef.value && target && !toolbarRef.value.contains(target)) {
    resetTransientUi()
    store.openTopMenu.value = null
  }
}

onMounted(() => {
  window.addEventListener('mousedown', onClickOutside)
})

onUnmounted(() => {
  window.removeEventListener('mousedown', onClickOutside)
})
</script>

<template>
  <header v-if="!store.isPresenting.value" ref="toolbarRef" class="top-toolbar" role="banner">
    <div class="brand">
      <span class="brand-dot" />
      <span class="brand-name">Fluin</span>
      <button
        v-if="store.syncStatus.value !== 'idle'"
        type="button"
        class="sync-pill"
        :class="store.syncStatus.value"
        :title="syncLabel.title"
        :aria-label="syncLabel.title"
        @click="store.syncNow()"
      >
        <span class="sync-dot" />
        <span>{{ syncLabel.text }}</span>
      </button>
      <button
        v-if="store.syncStatus.value === 'synced' || store.syncStatus.value === 'syncing'"
        type="button"
        class="sync-pill follow-pill"
        :class="{ on: store.followAgent.value }"
        :aria-pressed="store.followAgent.value"
        title="Follow: jump to what an agent (MCP) is editing"
        @click="store.followAgent.value = !store.followAgent.value"
      >
        Follow
      </button>
    </div>

    <div class="divider" />

    <!-- Context breadcrumb: Project / View -->
    <div class="context-group">
      <!-- Projects dropdown -->
      <div class="dropdown">
        <button
          class="dropdown-trigger"
          :class="{ open: store.openTopMenu.value === 'project' }"
          :aria-expanded="store.openTopMenu.value === 'project'"
          aria-haspopup="listbox"
          title="Switch, create, or manage projects"
          @click="toggleMenu('project')"
        >
          <span class="trigger-label">
            {{ store.activeProject.value?.name ?? 'Project' }}
          </span>
          <svg
            viewBox="0 0 24 24"
            class="chevron"
            :class="{ rotated: store.openTopMenu.value === 'project' }"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>

        <Transition name="menu">
          <div v-if="store.openTopMenu.value === 'project'" class="dropdown-menu" role="listbox">
            <div class="menu-caption">Projects</div>
            <form class="create-form" @submit.prevent="handleCreateProject">
              <input
                ref="projectInputRef"
                v-model="newProjectName"
                type="text"
                class="create-input"
                placeholder="New project..."
                maxlength="48"
              />
              <button type="submit" class="create-btn" title="Create project">+</button>
            </form>

            <div class="menu-divider" />

            <div v-if="store.projects.value.length > 0" class="item-list">
              <div
                v-for="project in store.projects.value"
                :key="project.id"
                class="menu-item"
                :class="{ active: project.id === store.activeProjectId.value }"
                role="option"
                :aria-selected="project.id === store.activeProjectId.value"
                @click="renaming?.id !== project.id && handleSelectProject(project.id)"
              >
                <span class="item-dot" />
                <input
                  v-if="renaming?.kind === 'project' && renaming.id === project.id"
                  v-model="renaming.draft"
                  type="text"
                  class="rename-input"
                  maxlength="48"
                  @click.stop
                  @keydown.enter.prevent="commitRename"
                  @keydown.esc.stop.prevent="cancelRename"
                  @blur="commitRename"
                />
                <span v-else class="item-name">{{ project.name }}</span>

                <button
                  type="button"
                  class="icon-action"
                  title="Rename project"
                  @click.stop="startRename('project', project.id, project.name)"
                >
                  <svg viewBox="0 0 24 24" class="small-icon">
                    <path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4 12.5-12.5z" />
                  </svg>
                </button>
                <button
                  type="button"
                  class="icon-action danger"
                  :class="{ confirming: confirmingItemId === project.id }"
                  :title="
                    confirmingItemId === project.id
                      ? 'Click again to delete project'
                      : 'Delete project'
                  "
                  @click.stop="handleRemoveProject(project.id)"
                >
                  <span v-if="confirmingItemId === project.id" class="confirm-tag">OK?</span>
                  <svg v-else viewBox="0 0 24 24" class="small-icon">
                    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
                  </svg>
                </button>
              </div>
            </div>

            <p v-else class="empty-state">No projects created yet.</p>

            <div class="menu-divider" />
            <div class="file-actions">
              <button
                type="button"
                class="menu-file-btn"
                :disabled="!store.activeProject.value"
                title="Download the current project as a .json file"
                @click="handleExportProject"
              >
                <svg viewBox="0 0 24 24" class="small-icon">
                  <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
                </svg>
                <span>Export</span>
              </button>
              <button
                type="button"
                class="menu-file-btn"
                title="Add projects from an exported .json file"
                @click="importInputRef?.click()"
              >
                <svg viewBox="0 0 24 24" class="small-icon">
                  <path d="M12 15V4M7 9l5-5 5 5M5 20h14" />
                </svg>
                <span>Import</span>
              </button>
              <input
                ref="importInputRef"
                type="file"
                accept="application/json,.json"
                class="hidden-file-input"
                @change="handleImportFile"
              />
            </div>
            <p v-if="importError" class="menu-error" role="alert">{{ importError }}</p>

            <template v-if="store.activeProject.value">
              <div class="menu-divider" />
              <button
                type="button"
                class="menu-danger-btn"
                :class="{ confirming: confirmingDelete === 'project' }"
                @click="handleDeleteActiveProject"
              >
                <svg viewBox="0 0 24 24" class="small-icon">
                  <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
                </svg>
                <span>
                  {{
                    confirmingDelete === 'project'
                      ? 'Click again to confirm'
                      : 'Delete current project'
                  }}
                </span>
              </button>
            </template>
          </div>
        </Transition>
      </div>

      <span class="slash">/</span>

      <!-- Views dropdown -->
      <div class="dropdown">
        <button
          class="dropdown-trigger view-trigger"
          :class="{ open: store.openTopMenu.value === 'view' }"
          :aria-expanded="store.openTopMenu.value === 'view'"
          aria-haspopup="listbox"
          title="Switch, create, or duplicate project views"
          @click="toggleMenu('view')"
        >
          <span class="view-badge-dot" />
          <span class="trigger-label">
            {{ store.activeView.value?.name ?? 'New view' }}
          </span>
          <svg
            viewBox="0 0 24 24"
            class="chevron"
            :class="{ rotated: store.openTopMenu.value === 'view' }"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>

        <Transition name="menu">
          <div v-if="store.openTopMenu.value === 'view'" class="dropdown-menu" role="listbox">
            <div class="menu-caption">Project views</div>
            <form class="create-form" @submit.prevent="handleCreateView">
              <input
                ref="viewInputRef"
                v-model="newViewName"
                type="text"
                class="create-input"
                placeholder="e.g. Client, Dev, Product..."
                maxlength="40"
              />
              <button type="submit" class="create-btn" title="Create view">+</button>
            </form>

            <div class="menu-divider" />

            <div v-if="store.activeViews.value.length > 0" class="item-list">
              <div
                v-for="view in store.activeViews.value"
                :key="view.id"
                class="menu-item"
                :class="{ active: view.id === store.activeViewId.value }"
                role="option"
                :aria-selected="view.id === store.activeViewId.value"
                @click="renaming?.id !== view.id && handleSelectView(view.id)"
              >
                <span class="item-dot view-dot" />
                <input
                  v-if="renaming?.kind === 'view' && renaming.id === view.id"
                  v-model="renaming.draft"
                  type="text"
                  class="rename-input"
                  maxlength="40"
                  @click.stop
                  @keydown.enter.prevent="commitRename"
                  @keydown.esc.stop.prevent="cancelRename"
                  @blur="commitRename"
                />
                <span v-else class="item-name">{{ view.name }}</span>
                <span v-if="renaming?.id !== view.id" class="item-count">
                  {{ view.nodes.length }}
                </span>

                <button
                  type="button"
                  class="icon-action"
                  title="Rename view"
                  @click.stop="startRename('view', view.id, view.name)"
                >
                  <svg viewBox="0 0 24 24" class="small-icon">
                    <path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4 12.5-12.5z" />
                  </svg>
                </button>
                <button
                  type="button"
                  class="icon-action"
                  title="Duplicate view as template"
                  @click.stop="handleDuplicateView(view.id)"
                >
                  <svg viewBox="0 0 24 24" class="small-icon">
                    <rect x="9" y="9" width="11" height="11" rx="2" />
                    <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
                  </svg>
                </button>
                <button
                  type="button"
                  class="icon-action danger"
                  :class="{ confirming: confirmingItemId === view.id }"
                  :title="
                    confirmingItemId === view.id ? 'Click again to delete view' : 'Delete view'
                  "
                  @click.stop="handleRemoveView(view.id)"
                >
                  <span v-if="confirmingItemId === view.id" class="confirm-tag">OK?</span>
                  <svg v-else viewBox="0 0 24 24" class="small-icon">
                    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
                  </svg>
                </button>
              </div>
            </div>

            <p v-else class="empty-state">No views in this project.</p>

            <template v-if="store.activeView.value">
              <div class="menu-divider" />
              <button
                type="button"
                class="menu-danger-btn"
                :class="{ confirming: confirmingDelete === 'view' }"
                @click="handleDeleteActiveView"
              >
                <svg viewBox="0 0 24 24" class="small-icon">
                  <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
                </svg>
                <span>
                  {{
                    confirmingDelete === 'view' ? 'Click again to confirm' : 'Delete current view'
                  }}
                </span>
              </button>
            </template>
          </div>
        </Transition>
      </div>
    </div>

    <div class="divider" />

    <!-- Create elements -->
    <div class="create-group">
      <button
        class="action-btn idea"
        :class="{ active: store.activeTool.value === 'idea' }"
        title="Select Idea tool and click on canvas to place (R)"
        @click="handleSelectIdeaTool"
      >
        <svg viewBox="0 0 24 24" class="icon">
          <rect x="3" y="6" width="18" height="12" rx="3" />
        </svg>
        <span>Idea</span>
      </button>

      <button
        class="action-btn decision"
        :class="{ active: store.activeTool.value === 'decision' }"
        title="Select Decision tool and click on canvas to place (D)"
        @click="handleSelectDecisionTool"
      >
        <svg viewBox="0 0 24 24" class="icon">
          <path d="M12 3l9 9-9 9-9-9 9-9z" />
        </svg>
        <span>Decision</span>
      </button>
    </div>

    <div class="divider" />

    <!-- Presentations modal trigger -->
    <button
      type="button"
      class="action-btn present"
      title="Create, edit, and play project presentations (P)"
      @click="openPresentations"
    >
      <svg viewBox="0 0 24 24" class="icon">
        <polygon points="6 4 20 12 6 20 6 4" />
      </svg>
      <span>Presentations</span>
      <span v-if="store.activePresentations.value.length > 0" class="count-badge">
        {{ store.activePresentations.value.length }}
      </span>
    </button>

    <!-- Help modal link -->
    <button
      type="button"
      class="help-link"
      title="View keyboard shortcuts (?)"
      @click="store.isHelpOpen.value = true"
    >
      Help
    </button>
  </header>
</template>

<style scoped>
.top-toolbar {
  position: fixed;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 14px;
  background: rgba(15, 23, 42, 0.78);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid rgba(148, 163, 184, 0.18);
  border-radius: 16px;
  box-shadow:
    0 12px 36px rgba(0, 0, 0, 0.45),
    inset 0 1px 0 rgba(255, 255, 255, 0.06);
  max-width: calc(100vw - 24px);
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 2px;
  user-select: none;
}

.brand-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: linear-gradient(135deg, #38bdf8, #a78bfa);
  box-shadow: 0 0 12px rgba(56, 189, 248, 0.85);
}

.brand-name {
  font-weight: 700;
  font-size: 14px;
  letter-spacing: 0.02em;
  color: #f8fafc;
}

.sync-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  background: rgba(148, 163, 184, 0.06);
  color: #94a3b8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s ease;
}

.sync-pill:hover {
  color: #f8fafc;
  border-color: rgba(148, 163, 184, 0.4);
}

.sync-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #64748b;
}

.sync-pill.synced .sync-dot {
  background: #34d399;
  box-shadow: 0 0 6px rgba(52, 211, 153, 0.8);
}

.sync-pill.syncing .sync-dot {
  background: #38bdf8;
  animation: sync-pulse 0.9s ease-in-out infinite alternate;
}

.follow-pill.on {
  color: #c4b5fd;
  border-color: rgba(167, 139, 250, 0.5);
  background: rgba(167, 139, 250, 0.12);
}

.sync-pill.error {
  color: #fda4af;
  border-color: rgba(251, 113, 133, 0.4);
}

.sync-pill.error .sync-dot {
  background: #fb7185;
}

@keyframes sync-pulse {
  from {
    opacity: 0.35;
  }
  to {
    opacity: 1;
  }
}

.divider {
  width: 1px;
  height: 22px;
  background: rgba(148, 163, 184, 0.2);
  flex-shrink: 0;
}

.context-group {
  display: flex;
  align-items: center;
  gap: 6px;
}

.slash {
  color: #475569;
  font-size: 15px;
  font-weight: 500;
  user-select: none;
}

.dropdown {
  position: relative;
}

.dropdown-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 126px;
  max-width: 190px;
  height: 34px;
  padding: 0 10px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  background: rgba(11, 15, 26, 0.55);
  color: #e2e8f0;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.16s ease;
}

.dropdown-trigger:hover,
.dropdown-trigger.open {
  background: rgba(30, 41, 59, 0.72);
  border-color: rgba(56, 189, 248, 0.45);
  color: #f8fafc;
}

.view-trigger:hover,
.view-trigger.open {
  border-color: rgba(167, 139, 250, 0.5);
}

.view-badge-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #a78bfa;
  box-shadow: 0 0 8px rgba(167, 139, 250, 0.75);
  flex-shrink: 0;
}

.trigger-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chevron {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  color: #94a3b8;
  flex-shrink: 0;
  transition: transform 0.18s ease;
}

.chevron.rotated {
  transform: rotate(180deg);
  color: #7dd3fc;
}

.dropdown-menu {
  position: absolute;
  top: calc(100% + 10px);
  left: 0;
  width: 292px;
  padding: 10px;
  border-radius: 14px;
  background: rgba(15, 23, 42, 0.95);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  border: 1px solid rgba(148, 163, 184, 0.2);
  box-shadow:
    0 18px 44px rgba(0, 0, 0, 0.55),
    inset 0 1px 0 rgba(255, 255, 255, 0.05);
}

.menu-caption {
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #64748b;
  margin-bottom: 7px;
  padding: 0 2px;
}

.create-form {
  display: flex;
  gap: 6px;
}

.create-input {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.2);
  background: rgba(11, 15, 26, 0.75);
  color: #f8fafc;
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
  transition: border-color 0.15s ease;
}

.create-input:focus {
  border-color: rgba(56, 189, 248, 0.65);
}

.create-input::placeholder {
  color: #64748b;
}

.create-btn {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(56, 189, 248, 0.18);
  color: #7dd3fc;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
  transition: all 0.15s ease;
}

.create-btn:hover {
  background: rgba(56, 189, 248, 0.3);
  color: #e0f2fe;
}

.menu-divider {
  height: 1px;
  margin: 10px 0 8px;
  background: rgba(148, 163, 184, 0.14);
}

.item-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 240px;
  overflow-y: auto;
}

.menu-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 8px;
  border-radius: 9px;
  color: #cbd5e1;
  font-size: 13px;
  cursor: pointer;
  transition:
    background 0.14s ease,
    color 0.14s ease;
}

.menu-item:hover {
  background: rgba(148, 163, 184, 0.12);
  color: #f8fafc;
}

.menu-item.active {
  background: rgba(56, 189, 248, 0.15);
  color: #e0f2fe;
}

.item-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: rgba(148, 163, 184, 0.35);
  flex-shrink: 0;
}

.menu-item.active .item-dot {
  background: #38bdf8;
  box-shadow: 0 0 8px rgba(56, 189, 248, 0.8);
}

.menu-item.active .item-dot.view-dot {
  background: #a78bfa;
  box-shadow: 0 0 8px rgba(167, 139, 250, 0.85);
}

.item-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rename-input {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid rgba(56, 189, 248, 0.65);
  background: rgba(11, 15, 26, 0.9);
  color: #f8fafc;
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
}

.item-count {
  font-size: 11px;
  color: #64748b;
  padding: 0 3px;
}

.icon-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 4px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #64748b;
  cursor: pointer;
  opacity: 0.7;
  transition: all 0.14s ease;
}

.menu-item:hover .icon-action,
.menu-item.active .icon-action,
.icon-action.confirming {
  opacity: 1;
}

.icon-action:hover {
  background: rgba(148, 163, 184, 0.18);
  color: #e2e8f0;
}

.icon-action.danger:hover {
  background: rgba(251, 113, 133, 0.18);
  color: #fda4af;
}

.icon-action.danger.confirming {
  background: rgba(225, 29, 72, 0.35);
  color: #ffe4e6;
}

.confirm-tag {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.menu-danger-btn {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid rgba(251, 113, 133, 0.28);
  background: rgba(251, 113, 133, 0.08);
  color: #fda4af;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.menu-danger-btn:hover {
  background: rgba(251, 113, 133, 0.18);
  border-color: rgba(251, 113, 133, 0.5);
  color: #ffe4e6;
}

.menu-danger-btn.confirming {
  background: rgba(225, 29, 72, 0.35);
  border-color: rgba(251, 113, 133, 0.8);
  color: #fff1f2;
  font-weight: 600;
}

.file-actions {
  display: flex;
  gap: 6px;
}

.menu-file-btn {
  flex: 1;
  height: 32px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.2);
  background: rgba(148, 163, 184, 0.06);
  color: #cbd5e1;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.menu-file-btn:hover:not(:disabled) {
  background: rgba(56, 189, 248, 0.12);
  border-color: rgba(56, 189, 248, 0.45);
  color: #f8fafc;
}

.menu-file-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.hidden-file-input {
  display: none;
}

.menu-error {
  margin: 8px 2px 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: #fda4af;
}

.small-icon {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.empty-state {
  padding: 12px 6px;
  text-align: center;
  font-size: 12px;
  color: #64748b;
}

.create-group {
  display: flex;
  align-items: center;
  gap: 6px;
}

.action-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 11px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: rgba(148, 163, 184, 0.08);
  color: #e2e8f0;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.16s ease;
}

.action-btn.idea:hover,
.action-btn.idea.active {
  background: rgba(56, 189, 248, 0.18);
  border-color: rgba(56, 189, 248, 0.55);
  color: #7dd3fc;
  box-shadow: 0 0 14px rgba(56, 189, 248, 0.18);
}

.action-btn.decision:hover,
.action-btn.decision.active {
  background: rgba(251, 191, 36, 0.18);
  border-color: rgba(251, 191, 36, 0.55);
  color: #fde68a;
  box-shadow: 0 0 14px rgba(251, 191, 36, 0.18);
}

.action-btn.present {
  background: rgba(52, 211, 153, 0.14);
  border-color: rgba(52, 211, 153, 0.35);
  color: #6ee7b7;
}

.action-btn.present:hover:not(:disabled) {
  background: rgba(52, 211, 153, 0.24);
  border-color: rgba(52, 211, 153, 0.6);
  color: #a7f3d0;
}

.action-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.count-badge {
  font-size: 10.5px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(52, 211, 153, 0.22);
  color: #a7f3d0;
}

.icon {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.85;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex-shrink: 0;
}

.help-link {
  border: none;
  background: transparent;
  color: #94a3b8;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  padding: 6px 8px;
  border-radius: 8px;
  cursor: pointer;
  transition:
    color 0.15s ease,
    background 0.15s ease;
}

.help-link:hover {
  color: #f8fafc;
  background: rgba(148, 163, 184, 0.12);
}

.menu-enter-active,
.menu-leave-active {
  transition:
    opacity 0.15s ease,
    transform 0.15s ease;
}

.menu-enter-from,
.menu-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
</style>
