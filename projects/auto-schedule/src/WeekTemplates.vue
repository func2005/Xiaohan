<script setup>
import { computed, onMounted, ref, watch } from 'vue';

const props = defineProps({
  weekStart: { type: String, required: true },
  hours: { type: Array, required: true },
  demands: { type: Array, required: true },
});
const emit = defineEmits(['refresh']);
const labels = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const roles = ['全部岗位', '店经理', '值班', '普通伙伴', '灵工'];
const fields = { minimum: '最低', target: '目标', maximum: '最大' };
const templates = ref([]);
const draft = ref(null);
const applying = ref(null);
const selected = ref([]);
const preview = ref(null);
const busy = ref(false);
const message = ref('');
const failed = ref(false);
const defaultTemplate = computed(() => templates.value.find(item => item.enabled && !item.invalid_reason));
const week = computed(() => labels.map((label, index) => {
  const date = new Date(Date.parse(props.weekStart + 'T00:00:00Z') + index * 86400000).toISOString().slice(0, 10);
  const hours = props.hours.find(item => Number(item.weekday) === (index + 1) % 7);
  return { date, label, open: hours?.opening_time || '', close: hours?.closing_time || '' };
}));
function reset() {
  draft.value = null;
  applying.value = null;
  selected.value = [];
  preview.value = null;
  message.value = '';
}
watch(() => props.weekStart, () => { if (applying.value) reset(); });
watch([selected, () => props.demands], () => { preview.value = null; }, { deep: true });

async function request(body, action = '') {
  const res = await fetch('/api/week-templates' + action, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || '周需求模板操作失败');
  return data;
}
async function run(task) {
  if (busy.value) return;
  busy.value = true;
  failed.value = false;
  message.value = '';
  try { await task(); }
  catch (error) { failed.value = true; message.value = error.message; }
  finally { busy.value = false; }
}
async function load() { templates.value = await request(); }
onMounted(() => run(load));

function newRule(index) {
  const { open, close } = week.value[index];
  return { role: '全部岗位', start_time: open, end_time: close, minimum: 1, target: 2, maximum: 3 };
}
function edit(item) {
  reset();
  draft.value = {
    id: item?.id, name: item?.name || '', enabled: item?.enabled ?? true,
    days: labels.map((_, i) => ({
      rows: item?.days[i]?.rows.map(row => ({ ...row, role: row.role || '全部岗位' })) ?? [newRule(i)],
    })),
  };
}
function save(body) {
  run(async () => {
    const saved = await request(body);
    reset();
    await load();
    message.value = `已保存「${saved.name}」${saved.enabled ? '，新周将使用此模板' : '，当前已停用'}`;
  });
}
function choose(item) {
  reset();
  applying.value = item;
  selected.value = week.value.filter((_, i) => item.days[i].rows.length).map(day => day.date);
}
function apply(confirm) {
  const data = { id: applying.value.id, weekStart: props.weekStart, dates: [...selected.value] };
  run(async () => {
    if (!confirm) {
      const result = await request({ ...data, preview: true }, '/apply');
      if (props.weekStart === data.weekStart && applying.value?.id === data.id) preview.value = result;
      return;
    }
    const token = preview.value.token;
    preview.value = null;
    const result = await request({ ...data, token }, '/apply');
    reset();
    message.value = `已应用 ${result.applied.length} 天，新增 ${result.inserted} 点，覆盖 ${result.updated} 点`;
    emit('refresh');
  });
}
</script>

<template>
  <details class="panel week-templates">
    <summary>周需求模板 <span>{{ defaultTemplate ? '默认 · ' + defaultTemplate.name : '新周按营业时间使用 1 / 2 / 3 人' }}</span></summary>
    <fieldset :disabled="busy">
      <template v-if="draft">
        <div class="actions">
          <label>模板名称 <input v-model.trim="draft.name" placeholder="例如：常规营业周"></label>
          <label><input type="checkbox" v-model="draft.enabled"> 启用为新周默认</label>
        </div>
        <p>按 15 分钟设置。同岗位时段不能重叠。新周中未配置的日期将按营业时间使用 1 / 2 / 3 人。</p>
        <section v-for="(day, index) in draft.days" :key="index" class="day-editor">
          <header>
            <strong>{{ labels[index] }}</strong><small>{{ week[index].open }}–{{ week[index].close }}</small>
            <button type="button" class="text-button" @click="day.rows.push(newRule(index))">添加时段</button>
          </header>
          <div v-for="(row, i) in day.rows" :key="i" class="rule">
            <label>开始 <input type="time" step="900" v-model="row.start_time"></label>
            <label>结束 <input type="time" step="900" v-model="row.end_time"></label>
            <label>范围 <select v-model="row.role"><option v-for="role in roles" :key="role" :value="role">{{ role === '全部岗位' ? '所有伙伴' : role }}</option></select></label>
            <label v-for="(label, key) in fields" :key="key">{{ label }} <input type="number" min="0" step="1" v-model.number="row[key]"></label>
            <button type="button" class="text-button" @click="day.rows.splice(i, 1)">移除</button>
          </div>
        </section>
        <div class="actions">
          <button type="button" class="primary-button" @click="save(draft)">保存周需求模板</button>
          <button type="button" class="secondary-button" @click="reset">取消编辑</button>
        </div>
      </template>
      <template v-else-if="applying">
        <h3>应用「{{ applying.name }}」</h3>
        <div class="actions">
          <label v-for="(day, i) in week" :key="day.date">
            <input type="checkbox" v-model="selected" :value="day.date" :disabled="!applying.days[i].rows.length">
            {{ day.label }} {{ day.date.slice(5) }}
          </label>
        </div>
        <p>仅写入所选日期下列时段和范围。其余需求和班次保持不变。</p>
        <div v-if="preview" class="preview">
          <strong>新增 {{ preview.inserted }} 个需求点，覆盖 {{ preview.updated }} 个需求点</strong>
          <div v-for="(row, index) in preview.ranges" :key="index" class="range">
            <span>{{ row.date }}</span><span>{{ row.start_time }}–{{ row.end_time }}</span>
            <span>{{ row.role === '全部岗位' ? '所有伙伴' : row.role }}</span>
            <span>{{ row.minimum }} / {{ row.target }} / {{ row.maximum }} 人</span>
          </div>
        </div>
        <div class="actions">
          <button v-if="!preview" type="button" class="primary-button" :disabled="!selected.length" @click="apply(false)">预览覆盖范围</button>
          <button v-else type="button" class="primary-button" @click="apply(true)">确认应用周需求模板</button>
          <button type="button" class="secondary-button" @click="reset">取消应用</button>
        </div>
      </template>
      <template v-else>
        <div class="actions">
          <button type="button" class="secondary-button" @click="edit()">新建周需求模板</button>
          <p>新周使用最近保存或启用的有效模板。已有需求需手动应用。</p>
        </div>
        <div v-for="item in templates" :key="item.id" class="entry">
          <strong>{{ item.name }}</strong>
          <small :class="{ warning: item.invalid_reason }">{{ item.invalid_reason || (item.enabled ? '已启用' : '已停用') }}</small>
          <div class="actions">
            <button type="button" class="text-button" @click="edit(item)">编辑</button>
            <button type="button" class="text-button" :disabled="!!item.invalid_reason && !item.enabled" @click="save({ id: item.id, enabled: !item.enabled })">{{ item.enabled ? '停用' : '启用' }}</button>
            <button type="button" class="text-button" :disabled="!item.enabled || !!item.invalid_reason" @click="choose(item)">应用到本周</button>
          </div>
        </div>
      </template>
    </fieldset>
    <p v-if="message" role="status" :class="{ warning: failed }">{{ message }}</p>
  </details>
</template>

<style scoped>
.week-templates { padding: 16px 20px; margin-bottom: 16px; font-size: 12px; }
summary { cursor: pointer; font-size: 15px; font-weight: 700; }
summary span, small, p { color: #677287; font-size: 12px; font-weight: 400; }
summary span { margin-left: 12px; }
fieldset { min-width: 0; margin: 12px 0 0; padding: 0; border: 0; }
.actions, header, .rule, .entry, .range { display: flex; gap: 10px 16px; flex-wrap: wrap; align-items: center; }
header button, .entry .actions { margin-left: auto; }
.day-editor, .entry, .range { border-top: 1px solid #e5e9ef; padding: 10px 0; }
.day-editor:last-of-type { margin-bottom: 12px; }
.rule { margin-top: 8px; }
input:not([type=checkbox]), select { border: 1px solid #dde1e9; border-radius: 6px; padding: 6px; color: inherit; background: white; }
input[type=number] { width: 58px; }
.preview { max-height: 280px; overflow: auto; background: #f6f7fc; padding: 12px; margin-bottom: 12px; }
.preview strong { display: block; margin-bottom: 10px; }
.warning { color: #ae3d36; }
button:disabled { opacity: .5; cursor: not-allowed; }
</style>
