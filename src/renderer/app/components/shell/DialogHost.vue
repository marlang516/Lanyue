<script setup lang="ts">
import { ref } from 'vue';
import { dialogState, settleDialog } from '../../core/dialog';
import { useModalAccessibility } from '../../composables/useModalAccessibility';
import { t } from '../../core/i18n';
import Icon from '../common/Icon.vue';

const inputEl = ref<HTMLInputElement | null>(null);
const dialogEl = ref<HTMLElement | null>(null);
useModalAccessibility(
  () => dialogState.open,
  dialogEl,
  () => settleDialog(false),
  () => dialogState.kind === 'prompt' ? inputEl.value : null,
);
</script>

<template>
  <Teleport to="body">
    <Transition name="dlg">
      <div v-if="dialogState.open" class="mask" @mousedown.self="settleDialog(false)">
        <div ref="dialogEl" class="dlg ly-card" role="dialog" aria-modal="true" :aria-label="dialogState.title || t('shell.dialogLabel')" tabindex="-1">
          <div class="hd">
            <span class="ico" :class="{ danger: dialogState.danger }">
              <Icon :name="dialogState.danger ? 'warning' : 'info'" :size="17" />
            </span>
            <h3>{{ dialogState.title }}</h3>
          </div>

          <p v-if="dialogState.body" class="body">{{ dialogState.body }}</p>

          <dl v-if="dialogState.kind === 'info' && dialogState.rows.length" class="rows">
            <div v-for="(row, i) in dialogState.rows" :key="i" class="row">
              <dt>{{ row.label }}</dt>
              <dd :title="row.value">{{ row.value }}</dd>
            </div>
          </dl>

          <label v-if="dialogState.kind === 'prompt'" class="field">
            <span v-if="dialogState.inputLabel">{{ dialogState.inputLabel }}</span>
            <input
              ref="inputEl" v-model="dialogState.inputValue"
              :placeholder="dialogState.placeholder" class="ly-input"
              @keydown.enter.prevent="settleDialog(true)"
            />
          </label>

          <div v-if="dialogState.kind === 'pick'" class="opts" role="listbox" :aria-label="dialogState.title || t('shell.dialogLabel')">
            <button
              v-for="o in dialogState.options" :key="o.id" type="button" class="opt" role="option" :aria-selected="false"
              @click="settleDialog(true, o.id)"
            >
              <span class="opt-label">{{ o.label }}</span>
              <span v-if="o.hint" class="opt-hint">{{ o.hint }}</span>
            </button>
          </div>

          <div class="ft">
            <button v-if="dialogState.cancelText" class="ly-btn" @click="settleDialog(false)">
              {{ dialogState.cancelText }}
            </button>
            <button
              v-if="dialogState.kind !== 'pick'"
              class="ly-btn" :class="dialogState.danger ? 'ly-btn-danger' : 'ly-btn-primary'"
              @click="settleDialog(true)"
            >
              {{ dialogState.okText }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.mask {
  position: fixed; inset: 0; z-index: var(--z-modal);
  background: rgba(12, 16, 28, .4);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  display: flex; align-items: center; justify-content: center;
  padding: var(--sp-6);
}
.dlg { width: min(440px, 94vw); padding: var(--sp-6); box-shadow: var(--shadow-pop); }
.hd { display: flex; align-items: center; gap: var(--sp-3); }
.ico {
  width: 32px; height: 32px; flex-shrink: 0;
  border-radius: var(--r-md);
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--accent-soft); color: var(--au-1-ink);
}
.ico.danger { background: rgba(229, 72, 77, .12); color: var(--danger-ink); }
.hd h3 { font-size: var(--fs-lg); font-weight: var(--fw-bold); }
.body { margin-top: var(--sp-3); color: var(--ink-2); font-size: var(--fs-sm); line-height: 1.65; white-space: pre-wrap; }
.rows { margin: var(--sp-4) 0 0; display: flex; flex-direction: column; gap: 2px; }
.rows .row {
  display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: var(--sp-3);
  padding: 6px 0; border-bottom: 1px solid var(--hairline);
}
.rows .row:last-child { border-bottom: 0; }
.rows dt { font-size: var(--fs-xs); color: var(--ink-3); }
.rows dd {
  margin: 0; font-size: var(--fs-sm); color: var(--ink);
  overflow-wrap: anywhere; line-height: 1.5;
}
.opts { margin-top: var(--sp-4); display: flex; flex-direction: column; gap: 4px; max-height: 280px; overflow-y: auto; }
.opt {
  display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3);
  padding: 9px var(--sp-3); border: 1px solid var(--hairline); border-radius: var(--r-md);
  background: transparent; color: inherit; text-align: left; cursor: pointer;
  transition: background var(--dur-1), border-color var(--dur-1);
}
.opt:hover, .opt:focus-visible { background: var(--glass-3); border-color: var(--accent-line); outline: none; }
.opt-label { font-size: var(--fs-sm); font-weight: var(--fw-med); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.opt-hint { flex-shrink: 0; font-size: var(--fs-2xs); color: var(--ink-3); }
.field { display: block; margin-top: var(--sp-4); }
.field > span { display: block; font-size: var(--fs-xs); color: var(--ink-3); margin-bottom: var(--sp-2); }
.ft { margin-top: var(--sp-6); display: flex; justify-content: flex-end; gap: var(--sp-2); }

.dlg-enter-active, .dlg-leave-active { transition: opacity var(--dur-1) var(--ease); }
.dlg-enter-active .dlg, .dlg-leave-active .dlg { transition: transform var(--dur-2) var(--ease-emph), opacity var(--dur-1); }
.dlg-enter-from, .dlg-leave-to { opacity: 0; }
.dlg-enter-from .dlg, .dlg-leave-to .dlg { transform: translateY(8px) scale(.97); opacity: 0; }
</style>