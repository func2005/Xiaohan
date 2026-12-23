<script setup>
import { series, demandLabels } from './demandControls.js';

defineProps({ selected: { type: Array, required: true }, compact: Boolean });
defineEmits(['toggle', 'clear']);
</script>

<template>
  <div class="demand-series-switcher" :class="{ 'demand-series-switcher-compact': compact }"
       role="group" aria-label="选择调整曲线">
    <span v-if="!compact">调整曲线</span>
    <div class="series-options">
      <button v-for="(field, index) in series" :key="field" type="button"
              :class="{ selected: selected.includes(field) }"
              :aria-pressed="selected.includes(field)" :aria-label="demandLabels[field]"
              :aria-keyshortcuts="String(index + 1)"
              :title="'按住 ' + (index + 1) + ' 调整' + demandLabels[field] + '，松开取消'"
              @click.stop="$emit('toggle', field)">
        {{ compact ? demandLabels[field].slice(0, 2) : demandLabels[field] }}
        <kbd aria-hidden="true">{{ index + 1 }}</kbd>
      </button>
    </div>
    <div class="series-actions">
      <span>按住数字键可多选</span>
      <button type="button" class="series-clear" :disabled="!selected.length" @click.stop="$emit('clear')">全不选</button>
    </div>
  </div>
</template>
