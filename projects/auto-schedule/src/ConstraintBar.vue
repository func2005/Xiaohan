<script setup>
import { computed } from 'vue';

const props = defineProps({
  item: { type: Object, required: true },
  windowLabel: { type: String, required: true },
  employee: { type: String, required: true },
  role: { type: String, default: '' },
  selected: Boolean,
  preview: Boolean,
  editable: Boolean,
});
const emit = defineEmits(['begin', 'select']);
const clock = value => value.slice(-5);
const interval = computed(() => clock(props.item.start_time) + '–' + clock(props.item.end_time));
const reason = computed(() => props.item.reason || '不可排班');
const description = computed(() =>
  [props.employee, reason.value, interval.value, '含缓冲 ' + props.windowLabel].join(' · '));

function start(event, mode) {
  if (props.preview || event.button !== 0) return;
  if (props.editable) emit('begin', event, mode);
  else emit('select');
}
</script>

<template>
  <div class="constraint-card" :class="{ selected, 'preview-constraint':preview, movable:editable }"
       :title="description" @pointerdown.stop="start($event, 'move')" @dblclick.stop>
    <button v-if="editable" class="constraint-handle start" aria-label="调整禁排开始时间"
            @pointerdown.stop="start($event, 'resize-start')" @click.stop="!$event.detail && emit('select')"></button>
    <button type="button" class="constraint-body" :tabindex="preview ? -1 : 0"
            :aria-label="description" :aria-pressed="selected"
            @click.stop="!preview && !$event.detail && emit('select')">
      <span class="constraint-caption">
        <strong>{{ interval }}</strong>
        <span>{{ preview ? employee + ' · 禁排' : reason }}</span>
      </span>
    </button>
    <button v-if="editable" class="constraint-handle end" aria-label="调整禁排结束时间"
            @pointerdown.stop="start($event, 'resize-end')" @click.stop="!$event.detail && emit('select')"></button>
  </div>
</template>

<style scoped>
.constraint-card {
  container-type: inline-size;
  box-sizing: border-box;
  /* Constraints stay neutral so they remain visually distinct from shift bars. */
  background: #d5dae1;
  color: #263442;
  border: 1px solid #8e99a7;
  cursor: pointer;
  opacity: 1;
  touch-action: none;
  user-select: none;
}
.constraint-card::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: repeating-linear-gradient(-45deg, #ecf0f3 0 4px, #e3e8ed 4px 6px);
  clip-path: polygon(0 0,var(--before) 0,var(--before) 100%,var(--after) 100%,var(--after) 0,100% 0,100% 100%,0 100%);
  pointer-events: none;
}
.constraint-card.movable { cursor: grab; }
.constraint-card.selected, .constraint-card:focus-within {
  border-color: #37475b;
  box-shadow: 0 0 0 2px #37475b, 0 2px 7px #22314124;
  z-index: 5;
}
.constraint-card.preview-constraint {
  pointer-events: none;
  border: 2px dashed #657180;
  background: #d5dae1;
  opacity: 1;
  z-index: 6;
}
.constraint-body {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  width: 100%;
  background: transparent;
  border: 0;
  color: inherit;
  font: inherit;
  padding: 0;
  cursor: inherit;
}
.constraint-caption { display: grid; place-items: center; gap: 4px; pointer-events: none; }
.constraint-caption strong { font-size: 12px; font-variant-numeric: tabular-nums; line-height: 1.3; }
.constraint-caption span {
  font-size: 10px;
  font-weight: 500;
  max-width: calc(100cqw - 20px);
  overflow: hidden;
  text-overflow: ellipsis;
}
.constraint-handle { width: min(7px, 20%); z-index: 1; }
@container (width < 100px) {
  .constraint-caption { position:relative; z-index:3; gap:0; background:#edf0f4; border-radius:4px; padding:3px 4px; transform:translateX(var(--label-shift,0px)); }
  .constraint-caption strong { font-size: 10px; }
  .constraint-caption span { display:none; }
}
</style>
