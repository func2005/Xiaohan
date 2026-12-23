import { computed, ref } from 'vue';

export const series = ['minimum', 'target', 'maximum'];
export const demandLabels = { minimum: '最低人数', target: '目标人数', maximum: '最高人数' };

export function createDemandControls() {
  const clicked = ref(new Set());
  const held = ref(new Map());
  const selected = computed(() => {
    const keys = new Set(held.value.values());
    return series.filter(field => clicked.value.has(field) || keys.has(field));
  });

  function toggle(field) {
    if (selected.value.includes(field)) {
      clicked.value.delete(field);
      for (const [code, value] of held.value) {
        if (value === field) held.value.delete(code);
      }
    } else clicked.value.add(field);
  }

  function press(event) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing ||
        event.target?.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target?.tagName)) return false;
    if (!/^[123]$/.test(event.key)) return false;
    if (!event.repeat) {
      const field = series[Number(event.key) - 1];
      // Holding the shortcut takes over this button until release.
      clicked.value.delete(field);
      held.value.set(event.code || event.key, field);
    }
    return true;
  }

  function release(event) { held.value.delete(event.code || event.key); }
  function releaseKeys() { held.value.clear(); }
  function clear() { clicked.value.clear(); releaseKeys(); }
  return { selected, toggle, press, release, releaseKeys, clear };
}

// Limit the common offset at the nearest unselected neighbour or zero.
export function adjustDemandPoint(point, delta, fields) {
  const patch = {};
  for (const [i, field] of series.entries()) {
    if (!fields.includes(field)) continue;
    const prev = series[i - 1], next = series[i + 1];
    if (!fields.includes(prev)) delta = Math.max(delta, (prev ? point[prev] : 0) - point[field]);
    if (next && !fields.includes(next)) delta = Math.min(delta, point[next] - point[field]);
  }
  for (const field of fields) patch[field] = Number(point[field]) + delta;
  return patch;
}
