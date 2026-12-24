<script setup>
import { computed, nextTick, ref, watch } from 'vue';

const props = defineProps({ data: { type: Object, required: true } });
const emit = defineEmits(['refresh']);
const roles = ['店经理', '值班', '普通伙伴', '灵工'];
const employmentTypes = ['全职', '兼职', '学生兼职', '灵工'];
const categories = ['早班', '中间班', '晚班', '高峰班', '开铺班', '打烊班', '固定时长'];
const templates = computed(() => props.data.templates || []);
const nameInput = ref(null);
const employeeInputs = ref([]);
const feedback = ref(null);
const busy = ref(false);
const message = ref('');
const error = ref('');
const draft = ref(makeDraft());
const kinds = computed(() => Array.from(new Set([...categories, draft.value.category])));
const application = ref(null);
watch(() => props.data.weekStart, () => openApplication(null));
const applying = computed(() => templates.value.find(t => t.id === application.value?.template_id));
const candidates = computed(() => (props.data.employees || []).filter(employee => {
  const template = applying.value;
  if (!template || employee.active === 0) return false;
  if (template.role_scope && template.role_scope !== employee.role) return false;
  if (template.employment_type_scope && template.employment_type_scope !== employee.employment_type) return false;
  if (employee.role === '灵工' || employee.employment_type === '灵工') {
    return template.duration_minutes === 120 && !template.break_minutes;
  }
  return true;
}));

function makeDraft(item) {
  return {
    id: item?.id, updated_at: item?.updated_at, name: item?.name || '', category: item?.category || '早班',
    role_scope: item?.role_scope ?? '普通伙伴', employment_type_scope: item?.employment_type_scope || '',
    priority: item?.priority ?? 70,
    timing: item && !item.start_time ? 'duration' : 'clock',
    start_time: item?.start_time || '07:00', end_time: item?.end_time || '15:00',
    duration_minutes: item?.duration_minutes ?? 480,
    rest: !item || item.break_start ? 'clock' : item.break_minutes ? 'duration' : 'none',
    break_start: item ? item.break_start || '' : '11:00', break_end: item ? item.break_end || '' : '11:30',
    break_minutes: item?.break_minutes ?? 30,
  };
}

function minutes(value) {
  if (!value) return NaN;
  const [hours, mins] = value.split(':').map(Number);
  return hours * 60 + mins;
}
function clock(total) {
  if (!Number.isInteger(total) || total < 0 || total >= 1440) return '';
  return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
}
function workLabel(item) {
  const net = item.duration_minutes - item.break_minutes;
  return Number.isFinite(net) && net > 0 ? net / 60 + ' 小时' : '—';
}
function breakLabel(item) {
  if (item.break_start) return '休息 ' + item.break_start + '–' + item.break_end;
  return item.break_minutes ? '居中休息 ' + item.break_minutes + ' 分钟' : '无休息';
}
const payload = computed(() => {
  const d = draft.value;
  const fixed = d.timing === 'clock';
  const explicit = fixed && d.rest === 'clock' && (d.break_start || d.break_end);
  return {
    name: d.name.trim(), updated_at: d.updated_at, role_scope: d.role_scope, employment_type_scope: d.employment_type_scope,
    priority: d.priority, category: d.category,
    start_time: fixed ? d.start_time : null, end_time: fixed ? d.end_time : null,
    duration_minutes: fixed ? minutes(d.end_time) - minutes(d.start_time) : d.duration_minutes,
    break_start: explicit ? d.break_start : null, break_end: explicit ? d.break_end : null,
    break_minutes: explicit ? minutes(d.break_end) - minutes(d.break_start) : d.rest === 'duration' ? d.break_minutes : 0,
  };
});
function changeTiming() {
  const d = draft.value;
  if (d.timing === 'clock') {
    d.end_time = clock(minutes(d.start_time) + d.duration_minutes);
    return;
  }
  const duration = minutes(d.end_time) - minutes(d.start_time);
  if (duration > 0) d.duration_minutes = duration;
  if (d.rest === 'clock') {
    const pause = minutes(d.break_end) - minutes(d.break_start);
    d.rest = pause > 0 ? 'duration' : 'none';
    if (pause > 0) d.break_minutes = pause;
  }
}
function changeRest() {
  const d = draft.value;
  if (d.rest === 'duration') {
    const pause = minutes(d.break_end) - minutes(d.break_start);
    d.break_minutes = pause > 0 ? pause : d.break_minutes || 30;
  } else if (d.rest === 'clock' && !d.break_start && !d.break_end) {
    const pause = d.break_minutes || 30;
    const duration = minutes(d.end_time) - minutes(d.start_time);
    if (duration >= pause + 60) {
      const start = minutes(d.start_time) + Math.floor((duration - pause) / 30) * 15;
      d.break_start = clock(start);
      d.break_end = clock(start + pause);
    }
  }
}
function validate(item) {
  if (!item.name) return '请填写模板名称';
  if (!Number.isInteger(item.priority) || item.priority < 0 || item.priority > 100) return '优先级必须为 0–100 的整数';
  if (!Number.isInteger(item.duration_minutes) || item.duration_minutes < 15 || item.duration_minutes >= 1440
    || item.duration_minutes % 15) return '请设置当日有效的工作时间，时长须为 15 分钟的正整数倍';
  if (item.start_time && (minutes(item.start_time) % 15 || minutes(item.end_time) % 15)) return '工作起止时间须按 15 分钟对齐';
  if (Boolean(item.break_start) !== Boolean(item.break_end)) return '请同时填写休息开始和结束时间，或选择无休息';
  if (item.break_start && (minutes(item.break_start) % 15 || minutes(item.break_end) % 15
    || item.break_minutes <= 0 || minutes(item.break_start) < minutes(item.start_time) + 30
    || minutes(item.break_end) > minutes(item.end_time) - 30)) return '休息须按 15 分钟对齐，前后各保留至少 30 分钟工作时间';
  if (draft.value.rest === 'duration' && (!Number.isInteger(item.break_minutes) || item.break_minutes < 15
    || item.break_minutes % 15 || item.break_minutes + 60 > item.duration_minutes)) return '休息时长须为 15 分钟的正整数倍，前后各保留至少 30 分钟';
  if ([item.role_scope, item.employment_type_scope].includes('灵工')
    && (item.duration_minutes !== 120 || item.break_minutes)) return '灵工模板须连续工作两小时，且不含休息';
  return '';
}
function clearFeedback() {
  message.value = '';
  error.value = '';
}
function editTemplate(item) {
  clearFeedback();
  application.value = null;
  draft.value = makeDraft(item);
  nextTick(() => nameInput.value?.focus());
}
async function submit(path, method, body, success) {
  if (busy.value) return;
  busy.value = true;
  clearFeedback();
  try {
    const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || '操作失败，请检查输入');
    message.value = success(result);
    emit('refresh');
    nextTick(() => feedback.value?.scrollIntoView({block: 'nearest'}));
  } catch (reason) {
    error.value = reason.message;
  } finally {
    busy.value = false;
  }
}
function saveTemplate() {
  application.value = null;
  clearFeedback();
  error.value = validate(payload.value);
  if (error.value) return;
  const id = draft.value.id;
  submit(id ? '/api/templates/' + encodeURIComponent(id) : '/api/templates', id ? 'PATCH' : 'POST', payload.value, saved => {
    draft.value = makeDraft();
    return (id ? '班次模板已更新' : '班次模板已创建') + ' · ' + saved.name;
  });
}
function toggleTemplate(item) {
  application.value = null;
  submit('/api/templates/' + encodeURIComponent(item.id), 'PATCH', { enabled: !item.enabled, updated_at: item.updated_at }, updated => {
    if (draft.value.id === item.id && draft.value.updated_at === item.updated_at) draft.value.updated_at = updated.updated_at;
    return (updated.enabled ? '模板已启用' : '模板已停用') + ' · ' + updated.name;
  });
}
function openApplication(item) {
  clearFeedback();
  application.value = item ? { template_id: item.id, employee_id: '', date: props.data.weekStart, start_time: '09:00' } : null;
  if (item) nextTick(() => employeeInputs.value[0]?.focus());
}
function applyTemplate() {
  const { template_id, employee_id, date, start_time } = application.value;
  const employee = candidates.value.find(e => e.id === employee_id);
  if (!applying.value?.enabled || !employee || !date) return;
  const item = { employee_id, date };
  if (!applying.value.start_time) item.start_time = start_time;
  submit('/api/templates/apply', 'POST', { template_id, updated_at:applying.value.updated_at, items: [item] }, result => {
    const shift = result.shifts[0];
    application.value = null;
    return '已为' + employee.name + '创建并锁定班次 · ' + date + ' ' + shift.start_time.slice(-5) + '–' + shift.end_time.slice(-5);
  });
}
</script>

<template>
  <div class="template-workspace">
    <p v-if="message" ref="feedback" class="template-feedback" role="status">{{ message }}</p>
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2>{{ draft.id ? '编辑班次模板' : '新建班次模板' }}</h2>
          <p>工作和休息时间按 15 分钟设置</p>
        </div>
        <button class="secondary-button" :disabled="busy" @click="editTemplate()">新建模板</button>
      </div>
      <form class="template-shift-editor" novalidate @submit.prevent="saveTemplate">
        <fieldset :disabled="busy">
          <label class="wide">模板名称<input ref="nameInput" v-model="draft.name" placeholder="例如：值班早班" required /></label>
          <label>员工岗位<select v-model="draft.role_scope">
            <option value="">全部岗位</option><option v-for="role in roles" :key="role">{{ role }}</option>
          </select></label>
          <label>用工类型<select v-model="draft.employment_type_scope">
            <option value="">不限制</option><option v-for="type in employmentTypes" :key="type">{{ type }}</option>
          </select></label>
          <label>班次类型<select v-model="draft.category">
            <option v-for="kind in kinds" :key="kind">{{ kind }}</option>
          </select></label>
          <label>优先级（0–100）<input v-model.number="draft.priority" type="number" min="0" max="100" step="1" required /></label>
          <label :class="{ wide: draft.timing === 'clock' }">工作时间方式<select v-model="draft.timing" @change="changeTiming">
            <option value="clock">指定起止时间</option><option value="duration">仅设时长</option>
          </select></label>
          <template v-if="draft.timing === 'clock'">
            <label>工作开始<input v-model="draft.start_time" type="time" step="900" required /></label>
            <label>工作结束<input v-model="draft.end_time" type="time" step="900" required /></label>
          </template>
          <label v-else>班次总时长（分钟）<input v-model.number="draft.duration_minutes" type="number" min="15" max="1425" step="15" required /></label>
          <label :class="{ wide: draft.rest !== 'duration' }">休息方式<select v-model="draft.rest" @change="changeRest">
            <option v-if="draft.timing === 'clock'" value="clock">指定休息时段</option>
            <option value="duration">按时长居中安排</option><option value="none">无休息</option>
          </select></label>
          <template v-if="draft.rest === 'clock'">
            <label>休息开始<input v-model="draft.break_start" type="time" step="900" /></label>
            <label>休息结束<input v-model="draft.break_end" type="time" step="900" /></label>
          </template>
          <label v-else-if="draft.rest === 'duration'">休息时长（分钟）<input v-model.number="draft.break_minutes" type="number" min="15" step="15" /></label>
        </fieldset>
        <p v-if="error && !application" class="template-error" role="alert">{{ error }}</p>
        <div class="editor-footer">
          <strong>净工时 {{ workLabel(payload) }}</strong>
          <button v-if="draft.id" type="button" class="secondary-button" :disabled="busy" @click="editTemplate()">取消编辑</button>
          <button class="primary-button" type="submit" :disabled="busy || !draft.name.trim()">{{ draft.id ? '保存修改' : '创建班次模板' }}</button>
        </div>
      </form>
    </section>
    <section class="panel">
      <div class="panel-header">
        <div><h2>已保存的模板</h2><p>已启用 {{ templates.filter(item => item.enabled).length }} 个，共 {{ templates.length }} 个</p></div>
      </div>
      <p v-if="!templates.length" class="empty">还没有模板。创建后可选择员工和日期应用。</p>
      <div class="shift-template-list">
        <article v-for="item in templates" :key="item.id" class="shift-template-card" :class="{ current: item.id === draft.id || item.id === applying?.id }">
          <div class="template-row">
            <div class="template-details">
              <strong>{{ item.name }} <span :class="['status-pill', item.enabled ? 'green' : 'gray']">{{ item.enabled ? '已启用' : '已停用' }}</span></strong>
              <span>{{ item.role_scope || '全部岗位' }} · {{ item.employment_type_scope || '不限用工类型' }} · {{ item.category }} · 优先级 {{ item.priority }}</span>
              <small>{{ item.start_time ? item.start_time + '–' + item.end_time : '总时长 ' + item.duration_minutes + ' 分钟' }} · {{ breakLabel(item) }} · 净工时 {{ workLabel(item) }}</small>
            </div>
            <div class="shift-template-actions">
              <button class="text-button" :disabled="busy" @click="editTemplate(item)">编辑</button>
              <button class="text-button" :disabled="busy" @click="toggleTemplate(item)">{{ item.enabled ? '停用' : '启用' }}</button>
              <button v-if="item.enabled" class="secondary-button" :disabled="busy" @click="openApplication(item)">应用</button>
            </div>
          </div>
          <form v-if="item.id === applying?.id && item.enabled" class="template-application" @submit.prevent="applyTemplate">
            <fieldset :disabled="busy">
              <label>选择员工<select ref="employeeInputs" v-model="application.employee_id" required>
                <option value="" disabled>请选择员工</option>
                <option v-for="employee in candidates" :key="employee.id" :value="employee.id">{{ employee.name }} · {{ employee.role }} · {{ employee.employment_type }}</option>
              </select></label>
              <label>排班日期<input v-model="application.date" type="date" required /></label>
              <label v-if="!item.start_time">班次开始<input v-model="application.start_time" type="time" step="900" required /></label>
            </fieldset>
            <p v-if="!candidates.length" class="template-error">没有符合岗位、用工类型和工时规则的员工。</p>
            <p v-else class="hint">应用后将新增并锁定班次，已有班次不会被覆盖。</p>
            <p v-if="error" class="template-error" role="alert">{{ error }}</p>
            <div class="editor-footer">
              <button type="button" class="secondary-button" :disabled="busy" @click="openApplication(null)">取消</button>
              <button type="submit" class="primary-button" :disabled="busy || !application.employee_id || !application.date">确认应用</button>
            </div>
          </form>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.template-workspace { display:grid; grid-template-columns:minmax(340px, 0.9fr) minmax(420px, 1.25fr); align-items:start; gap:16px; }
.panel-header { align-items:center; padding:16px 20px; }
.panel-header p, .hint, .empty { color:#657184; font-size:12px; }
.template-shift-editor, .empty { background:white; padding:16px 20px 20px; border:0; }
fieldset { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; min-width:0; padding:0; margin:0; border:0; }
label { display:grid; min-width:0; gap:5px; color:#566175; font-size:12px; font-weight:600; }
.wide, .template-feedback { grid-column:1 / -1; }
input, select { display:block; width:100%; min-width:0; min-height:35px; border:1px solid #dae0e8; border-radius:7px; padding:6px 9px; color:#303c52; background:#fff; font:inherit; font-weight:400; }
input:focus, select:focus, button:focus-visible { outline:2px solid #7569dc; outline-offset:1px; }
button { white-space:nowrap; }
button:disabled { opacity:0.55; cursor:not-allowed; }
.editor-footer, .template-row, .shift-template-actions { display:flex; align-items:center; justify-content:flex-end; gap:12px; flex-wrap:wrap; }
.editor-footer { margin-top:16px; font-size:13px; }
.editor-footer strong { margin-right:auto; font-variant-numeric:tabular-nums; }
.shift-template-list { margin:0; gap:0; }
.shift-template-card { display:block; min-width:0; border:0; border-bottom:1px solid #edf0f4; padding:17px 20px; border-radius:0; }
.shift-template-card:last-child { border:0; border-radius:0 0 11px 11px; }
.shift-template-card.current { background:#f8f8ff; }
.template-row { justify-content:space-between; }
.template-details { min-width:0; overflow-wrap:anywhere; }
.template-details strong { font-size:14px; }
.template-details .status-pill { display:inline-flex; margin:0 0 0 5px; vertical-align:middle; }
.template-details > span, .template-details > small { color:#5c697d; font-size:12px; margin-top:6px; font-variant-numeric:tabular-nums; }
.shift-template-actions { gap:13px; }
.shift-template-actions .secondary-button { padding:7px 12px; color:#5148c9; }
.template-application { margin-top:14px; padding-top:14px; border-top:1px solid #e7e7f5; }
.template-feedback, .template-error { margin:0; border-radius:7px; padding:10px 14px; color:#176343; background:#e5f8ef; font-size:13px; line-height:1.55; }
.template-error { margin-top:12px; background:#fff1f1; color:#a83243; }
@media (max-width: 1070px) { .template-workspace { grid-template-columns:minmax(0,1fr); } }
@media (max-width: 530px) { fieldset { grid-template-columns:minmax(0,1fr); } }
</style>

