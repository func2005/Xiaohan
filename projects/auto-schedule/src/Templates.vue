<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps({ data: { type: Object, required: true } });
const emit = defineEmits(['refresh']);
const roles = ['店经理', '值班', '普通伙伴', '灵工'];
const shiftKinds = ['早班', '中间班', '晚班', '高峰班'];
const message = ref('');
const busy = ref(false);
const shiftDraft = ref(makeShiftDraft());
const editingShiftId = ref(null);
const localShiftTemplates = ref([]);

function makeShiftDraft() {
  return { name: '', category: '早班', role_scope: '普通伙伴', employment_type_scope: '', start_time: '07:00', end_time: '15:00', break_start: '11:00', break_end: '11:30', priority: 70, enabled: true };
}
const activeShiftTemplates = computed(() => localShiftTemplates.value.filter(item => item.enabled));
function notify(text) { message.value = text; setTimeout(() => { if (message.value === text) message.value = ''; }, 2600); }
async function api(path, options = {}) { const response = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options }); const data = await response.json(); if (!response.ok) throw new Error(data.message || '请求失败'); return data; }
watch(() => props.data.templates, value => { if (Array.isArray(value)) localShiftTemplates.value = value.map(item => ({ ...item })); }, { deep: true, immediate: true });
function resetShiftDraft() { shiftDraft.value = makeShiftDraft(); editingShiftId.value = null; }
function editShiftTemplate(item) { editingShiftId.value = item.id; shiftDraft.value = { ...makeShiftDraft(), ...item, enabled: Boolean(item.enabled), role_scope: item.role_scope || '' }; }
function toMinutes(value) { const [hours, minutes] = String(value || '00:00').split(':').map(Number); return hours * 60 + minutes; }
function durationText(item = shiftDraft.value) { const start = toMinutes(item.start_time); const end = toMinutes(item.end_time); const breakMinutes = item.break_start && item.break_end ? Math.max(0, toMinutes(item.break_end) - toMinutes(item.break_start)) : Number(item.break_minutes || 0); return Math.max(0, end - start - breakMinutes); }
async function saveShiftTemplate() {
  try {
    busy.value = true;
    const duration = durationText();
    if (duration <= 0) throw new Error('工作时段必须晚于休息时段');
    const payload = { ...shiftDraft.value, category: shiftDraft.value.category || '固定时长', duration_minutes: toMinutes(shiftDraft.value.end_time) - toMinutes(shiftDraft.value.start_time), break_minutes: shiftDraft.value.break_start && shiftDraft.value.break_end ? toMinutes(shiftDraft.value.break_end) - toMinutes(shiftDraft.value.break_start) : 0 };
    const saved = editingShiftId.value ? await api(`/api/templates/${editingShiftId.value}`, { method: 'PATCH', body: JSON.stringify(payload) }) : await api('/api/templates', { method: 'POST', body: JSON.stringify(payload) });
    const index = localShiftTemplates.value.findIndex(item => item.id === saved.id);
    if (index >= 0) localShiftTemplates.value[index] = saved; else localShiftTemplates.value.push(saved);
    notify(editingShiftId.value ? '班次模板已更新' : '班次模板已创建'); resetShiftDraft(); emit('refresh');
  } catch (error) { notify(error.message); } finally { busy.value = false; }
}
async function toggleShiftTemplate(item) {
  try {
    const updated = await api(`/api/templates/${item.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !item.enabled }) });
    const index = localShiftTemplates.value.findIndex(row => row.id === item.id);
    if (index >= 0) localShiftTemplates.value[index] = updated;
    notify(updated.enabled ? '模板已启用' : '模板已停用'); emit('refresh');
  } catch (error) { notify(error.message); }
}
</script>

<template>
  <div class="template-workspace">
    <div v-if="message" class="notice success">{{ message }}</div>
    <section class="panel form-panel">
      <div class="panel-header"><div><h2>班次模板</h2><p>按员工岗位和班次类型维护工作、休息时段。班表生成时会自动参考已启用模板。</p></div><button class="secondary-button" @click="resetShiftDraft">新建模板</button></div>
      <div class="template-shift-editor">
        <label>模板名称<input v-model="shiftDraft.name" placeholder="例如：值班早班" /></label>
        <div class="form-row"><label>员工岗位<select v-model="shiftDraft.role_scope"><option value="">全部岗位</option><option v-for="role in roles" :key="role" :value="role">{{ role }}</option></select></label><label>班次类型<select v-model="shiftDraft.category"><option v-for="kind in shiftKinds" :key="kind">{{ kind }}</option></select></label><label>优先级<input v-model.number="shiftDraft.priority" type="number" min="0" /></label></div>
        <div class="form-row"><label>工作开始<input v-model="shiftDraft.start_time" type="time" step="900" /></label><label>工作结束<input v-model="shiftDraft.end_time" type="time" step="900" /></label><label>休息开始<input v-model="shiftDraft.break_start" type="time" step="900" /></label><label>休息结束<input v-model="shiftDraft.break_end" type="time" step="900" /></label></div>
        <div class="template-duration"><strong>工作时长 {{ (durationText() / 60).toFixed(1) }} 小时</strong><span>工作时段总时长 − 休息时段时长</span></div>
        <div class="modal-actions"><button v-if="editingShiftId" class="secondary-button" @click="resetShiftDraft">取消编辑</button><button class="primary-button" :disabled="busy || !shiftDraft.name" @click="saveShiftTemplate">{{ editingShiftId ? '保存修改' : '创建班次模板' }}</button></div>
      </div>
      <div class="shift-template-list"><div v-for="item in localShiftTemplates" :key="item.id" class="shift-template-card"><div><strong>{{ item.name }}</strong><span>{{ item.role_scope || '全部岗位' }} · {{ item.category || '固定时长' }}</span><small>{{ item.start_time }}–{{ item.end_time }} · 休息 {{ item.break_start || '—' }}–{{ item.break_end || '—' }} · 工作 {{ (durationText(item) / 60).toFixed(1) }}h</small></div><div class="shift-template-actions"><button class="text-button" @click="editShiftTemplate(item)">编辑</button><button class="text-button" @click="toggleShiftTemplate(item)">{{ item.enabled ? '停用' : '启用' }}</button></div></div></div>
    </section>
  </div>
</template>
