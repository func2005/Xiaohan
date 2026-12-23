<script setup>
import { computed, onMounted, ref } from 'vue';
const props = defineProps({ weekStart: { type: String, required: true }, mode: { type: String, default: 'demand' } });
const emit = defineEmits(['imported']);
const source = ref('json');
const text = ref('');
const jsonText = ref('');
const image = ref('');
const dates = ref('');
const start = ref('');
const end = ref('');
const role = ref('');
const preview = ref(null);
const needsRevalidation = ref(false);
const busy = ref(false);
const message = ref('');
const aiConfig = ref({ provider: 'chat-completions', base_url: '', model: '', enabled: false, send_scope: { confirmed: false, fields: [] }, image_retention_enabled: false, image_retention_days: 0 });
const aiKey = ref('');
const showSettings = ref(props.mode === 'settings');
const audit = ref(null);
const importRows = computed(() => preview.value?.changes || preview.value?.points || []);
const errors = computed(() => preview.value?.errors || []);
const warnings = computed(() => preview.value?.warnings || []);
function notify(value) { message.value = value; window.clearTimeout(notify.timer); notify.timer = window.setTimeout(() => { message.value = ''; }, 3000); }
async function api(path, options = {}) { const response = await fetch(path, { headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }, ...options }); const data = await response.json(); if (!response.ok) { const error = new Error(data.message || '请求失败'); error.data = data; throw error; } return data; }
function parsedJson() { try { return JSON.parse(jsonText.value); } catch { throw new Error('JSON 格式错误'); } }
function selectedScope() { return { dates: dates.value.split(',').map(item => item.trim()).filter(Boolean), start: start.value || '', end: end.value || '', role: role.value || '' }; }
function pointPayload(points) {
  return { version: 1, weekStart: props.weekStart, rows: points.map(point => ({ date: point.date, weekday: ((new Date(`${point.date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1, start: point.start_time, end: point.end_time, scope: ['全部岗位', 'all', '所有伙伴'].includes(point.role) ? 'all' : 'role', ...(point.role && !['全部岗位', 'all', '所有伙伴'].includes(point.role) ? { role: point.role } : {}), minimum: Number(point.minimum), target: Number(point.target), maximum: Number(point.maximum), note: point.note || undefined })), uncertainties: [] };
}
async function loadAiConfig() {
  try { const result = await api('/api/ai/config'); if (result.config) aiConfig.value = { ...aiConfig.value, ...result.config, image_retention_enabled: result.config.image_retention?.enabled ?? result.config.image_retention_enabled ?? false, image_retention_days: result.config.image_retention?.days ?? result.config.image_retention_days ?? 0 }; }
  catch { /* local import remains available when optional AI config is unavailable */ }
}
async function previewImport() {
  busy.value = true; preview.value = null; needsRevalidation.value = false;
  try {
    const body = { source: source.value, weekStart: props.weekStart, scope: selectedScope() };
    if (source.value === 'json') body.payload = parsedJson();
    if (source.value === 'text') body.text = text.value;
    if (source.value === 'image') body.image = image.value;
    const result = await api('/api/import/preview', { method: 'POST', body: JSON.stringify(body) });
    preview.value = result.preview; needsRevalidation.value = false; audit.value = null; notify(result.preview.valid ? `已解析 ${result.preview.totalPoints} 个需求点` : '存在错误，请修正后再确认');
  } catch (error) { notify(error.message); }
  finally { busy.value = false; }
}
async function revalidateCorrections() {
  if (!preview.value?.changes?.length) return notify('没有可修正的预览行');
  busy.value = true;
  try {
    const payload = pointPayload(preview.value.changes);
    const result = await api('/api/import/preview', { method: 'POST', body: JSON.stringify({ source: 'json', payload, scope: preview.value.scope || selectedScope() }) });
    jsonText.value = JSON.stringify(payload, null, 2); preview.value = result.preview; needsRevalidation.value = false; audit.value = null; notify(result.preview.valid ? '修正已重新校验' : '修正后仍有错误');
  } catch (error) { notify(error.message); }
  finally { busy.value = false; }
}
function editPoint(point, field, value) { point[field] = Math.max(0, Number(value)); needsRevalidation.value = true; }
async function confirmImport() {
  if (!preview.value?.valid || errors.value.length || warnings.value.some(item => item.field === 'confidence')) return notify('错误或低置信度字段处理完成后才能确认');
  if (needsRevalidation.value) return notify('预览内容已修改，请先应用修正并重新校验');
  busy.value = true;
  try { const body = { source: source.value, payload: preview.value.payload, scope: preview.value.scope || selectedScope(), token: preview.value.token, image: source.value === 'image' ? image.value : undefined, modelSummary: source.value === 'image' ? { provider: aiConfig.value.provider, model: aiConfig.value.model, source: 'visual-import' } : { provider: 'local', enabled: false } }; const result = await api('/api/import/confirm', { method: 'POST', body: JSON.stringify(body) }); notify(`已原子写入 ${result.imported} 个需求点`); emit('imported', result); }
  catch (error) { notify(error.message); }
  finally { busy.value = false; }
}
async function saveAi() {
  busy.value = true;
  try { await api('/api/ai/config', { method: 'POST', body: JSON.stringify({ ...aiConfig.value, api_key: aiKey.value, image_retention: { enabled: aiConfig.value.image_retention_enabled, days: Number(aiConfig.value.image_retention_days || 0) } }) }); aiKey.value = ''; notify('AI 配置已保存，密钥不会回显'); }
  catch (error) { notify(error.message); }
  finally { busy.value = false; }
}
async function testAi() { try { const result = await api('/api/ai/test', { method: 'POST', body: '{}' }); notify(result.message || '连接测试完成'); } catch (error) { notify(error.message); } }
async function runAudit() { if (!preview.value) return notify('请先预览需求'); try { const result = await api('/api/ai/audit', { method: 'POST', body: JSON.stringify({ payload: preview.value.payload, scope: preview.value.scope || selectedScope() }) }); audit.value = result.audit; } catch (error) { notify(error.message); } }
async function runSuggestions() { if (!preview.value) return notify('请先预览需求'); try { const result = await api('/api/ai/suggest', { method: 'POST', body: JSON.stringify({ payload: preview.value.payload, scope: preview.value.scope || selectedScope() }) }); audit.value = { ...(audit.value || {}), suggestions: result.suggestions?.suggestions || result.suggestions || [] }; } catch (error) { notify(error.message); } }
function imageSelected(event) { const file = event.target.files?.[0]; if (!file) return; if (file.size > 10 * 1024 * 1024) return notify('截图不能超过 10 MB'); const reader = new FileReader(); reader.onload = () => { image.value = reader.result; }; reader.readAsDataURL(file); }
onMounted(loadAiConfig);
</script>

<template>
  <section class="demand-import panel">
    <header class="import-header"><div><h2>需求导入</h2><p>先预览并修正，确认后由服务端在一个事务中写入。</p></div><button class="text-button" type="button" @click="showSettings = !showSettings">{{ showSettings ? '隐藏 AI 设置' : '外部 AI 设置' }}</button></header>
    <div v-if="showSettings" class="ai-settings">
      <h3>可选外部 AI</h3><p class="import-help">默认关闭。只有明确开启并确认发送范围后才会发送需求内容。关闭或失败时仍可粘贴 JSON 使用本地排班。</p>
      <div class="import-form-grid"><label>提供商<input v-model="aiConfig.provider" autocomplete="off"></label><label>模型<input v-model="aiConfig.model" autocomplete="off" placeholder="填写服务商提供的模型标识"></label><label class="wide">兼容 API 地址<input v-model="aiConfig.base_url" autocomplete="off" placeholder="https://.../v1"></label><label>API 密钥<input v-model="aiKey" type="password" autocomplete="new-password" placeholder="通过系统加密后保存在本机"></label></div>
      <label class="check-row"><input v-model="aiConfig.enabled" type="checkbox">启用外部 AI</label><label class="check-row"><input v-model="aiConfig.send_scope.confirmed" type="checkbox">我确认只发送当前选择的需求日期、时段和岗位</label>
      <div class="retention-row"><label class="check-row"><input v-model="aiConfig.image_retention_enabled" type="checkbox">在本机保留原始截图</label><label>保留天数<input v-model.number="aiConfig.image_retention_days" type="number" min="0" max="3650" step="1"></label></div>
      <div class="import-actions"><button class="secondary-button" type="button" @click="saveAi">保存设置</button><button class="secondary-button" type="button" :disabled="!aiConfig.enabled" @click="testAi">测试连接</button></div>
    </div>
    <div class="import-toolbar"><label class="source-choice"><input v-model="source" type="radio" value="json"> JSON</label><label class="source-choice"><input v-model="source" type="radio" value="text"> 文字</label><label class="source-choice"><input v-model="source" type="radio" value="image"> 截图</label><label>日期范围（逗号分隔）<input v-model="dates" placeholder="留空表示整周"></label><label>开始<input v-model="start" type="time"></label><label>结束<input v-model="end" type="time"></label><label>岗位范围<select v-model="role"><option value="">全部</option><option value="全部岗位">全部岗位</option><option value="店经理">店经理</option><option value="值班">值班</option><option value="普通伙伴">普通伙伴</option><option value="灵工">灵工</option></select></label></div>
    <textarea v-if="source === 'json'" v-model="jsonText" class="import-input" rows="9" placeholder='粘贴需求交换格式 v1 JSON'></textarea>
    <textarea v-else-if="source === 'text'" v-model="text" class="import-input" rows="6" placeholder="每行示例：2026-12-21 07:00-10:00 1/2/3"></textarea>
    <div v-else class="image-input"><input type="file" accept="image/png,image/jpeg,image/webp" @change="imageSelected"><span>{{ image ? '截图已读取，点击预览识别' : '选择截图。未启用外部 AI 时请先让自己的 AI 生成 JSON' }}</span></div>
    <div class="import-actions"><button class="primary-button" type="button" :disabled="busy" @click="previewImport">{{ busy ? '处理中…' : '校验并预览' }}</button><button class="secondary-button" type="button" :disabled="busy || !preview?.valid || needsRevalidation" @click="confirmImport">确认写入</button><button class="secondary-button" type="button" :disabled="busy || !preview" @click="runAudit">本地审计</button><button class="secondary-button" type="button" :disabled="busy || !preview" @click="runSuggestions">给出建议</button></div>
    <div v-if="preview" class="import-preview"><div class="preview-summary"><strong>{{ preview.valid ? '可以确认' : '需要修正' }}</strong><span>{{ preview.totalPoints }} 个 15 分钟需求点</span><span>{{ preview.changes?.filter(item => item.action === 'insert').length || 0 }} 新增</span><span>{{ preview.changes?.filter(item => item.action === 'update').length || 0 }} 覆盖</span><span v-if="preview.scope?.dates?.length">范围：{{ preview.scope.dates.join('、') }}</span></div><ul v-if="errors.length" class="import-errors"><li v-for="(item, index) in errors" :key="`e-${index}`">{{ item.rowIndex === undefined ? '' : `第 ${item.rowIndex + 1} 行 ` }}{{ item.field }}：{{ item.reason }}</li></ul><ul v-if="warnings.length" class="import-warnings"><li v-for="(item, index) in warnings" :key="`w-${index}`">{{ item.reason }}</li></ul><div class="preview-table"><div v-for="(row, index) in importRows.slice(0, 80)" :key="`${row.date}-${row.start_time}-${row.role}`" class="preview-row"><span>{{ index + 1 }}</span><span>{{ row.date }} {{ row.start_time }}–{{ row.end_time }}</span><span>{{ row.role }}</span><label><input type="number" min="0" :value="row.minimum" @change="editPoint(row, 'minimum', $event.target.value)"> / <input type="number" min="0" :value="row.target" @change="editPoint(row, 'target', $event.target.value)"> / <input type="number" min="0" :value="row.maximum" @change="editPoint(row, 'maximum', $event.target.value)"></label><b>{{ row.action === 'update' ? '覆盖' : '新增' }}</b></div><small v-if="importRows.length > 80">仅显示前 80 条，确认仍按完整范围写入。</small></div><div class="import-actions"><button class="secondary-button" type="button" :disabled="busy || !preview.changes?.length" @click="revalidateCorrections">应用修正并重新校验</button></div><div v-if="audit" class="audit-box"><strong>审计结果</strong><span>需求点 {{ audit.summary?.points ?? 0 }}，最低 {{ audit.summary?.minimum ?? 0 }}，目标 {{ audit.summary?.target ?? 0 }}，最大 {{ audit.summary?.maximum ?? 0 }}</span><ul><li v-for="(item, index) in (audit.suggestions || [])" :key="index">{{ typeof item === 'string' ? item : item.suggestion || JSON.stringify(item) }}</li></ul></div></div>
    <p v-if="message" class="import-message" role="status">{{ message }}</p>
  </section>
</template>

<style scoped>
.demand-import { padding: 18px 20px 20px; margin-bottom: 16px; }
.import-header { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; border-bottom: 1px solid #eef0f3; padding-bottom: 13px; }
.import-header h2 { margin: 0; font-size: 15px; }.import-header p,.import-help { margin: 5px 0 0; color: #8993a3; font-size: 11px; line-height: 1.5; }
.ai-settings { margin: 14px 0; border: 1px solid #e5e7ef; border-radius: 8px; padding: 13px; background: #fbfbfe; }.ai-settings h3 { margin: 0; font-size: 13px; }.import-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 10px; }.import-form-grid .wide { grid-column: 1/-1; }.import-form-grid label,.import-toolbar label { color: #6f7989; font-size: 10px; font-weight: 700; }.import-form-grid input,.import-toolbar input { display: block; width: 100%; margin-top: 5px; border: 1px solid #dde1e9; border-radius: 6px; padding: 8px; background: #fff; }.check-row { display: block; margin-top: 10px; color: #657082; font-size: 11px; font-weight: 600; }.check-row input { margin-right: 7px; }
.import-toolbar { display: flex; align-items: end; gap: 10px; flex-wrap: wrap; padding: 14px 0 10px; }.source-choice { display: flex; align-items: center; gap: 4px; padding-bottom: 8px; }.source-choice input { width: auto; }.import-input { width: 100%; border: 1px solid #dde1e9; border-radius: 7px; padding: 10px; font: 12px/1.5 ui-monospace, monospace; resize: vertical; }.image-input { display: flex; gap: 10px; align-items: center; padding: 18px; background: #fafbfe; border: 1px dashed #d9ddea; border-radius: 7px; color: #8b95a4; font-size: 11px; }.import-actions { display: flex; gap: 8px; margin-top: 12px; }.import-actions button:disabled { opacity: .5; cursor: not-allowed; }.import-preview { border-top: 1px solid #eef0f3; margin-top: 16px; padding-top: 14px; }.preview-summary { display: flex; gap: 15px; align-items: center; color: #7d8796; font-size: 11px; }.preview-summary strong { color: #168454; font-size: 12px; }.import-errors,.import-warnings { padding: 8px 25px; margin: 10px 0 0; font-size: 11px; line-height: 1.55; }.import-errors { color: #bd5656; background: #fff5f5; }.import-warnings { color: #ad7626; background: #fffaf0; }.preview-table { margin-top: 12px; border: 1px solid #edf0f3; border-radius: 7px; overflow: auto; max-height: 260px; }.preview-row { min-width: 760px; display: grid; grid-template-columns: 34px 190px 100px 240px 50px; gap: 8px; padding: 8px 10px; border-top: 1px solid #f1f2f5; font-size: 10px; color: #677283; align-items: center; }.preview-row:first-child { border-top: 0; }.preview-row input { width: 48px; border: 1px solid #dde1e9; border-radius: 4px; padding: 3px; font-size: 10px; }.preview-row b { color: #625ad4; }.preview-table small { display: block; padding: 8px; color: #9ba3af; }.retention-row { display: flex; align-items: end; gap: 14px; }.retention-row > label:last-child { color: #6f7989; font-size: 10px; font-weight: 700; }.retention-row > label:last-child input { display: block; width: 100px; margin-top: 5px; border: 1px solid #dde1e9; border-radius: 6px; padding: 8px; background: #fff; }.audit-box { margin-top: 12px; padding: 10px; border: 1px solid #dfe3f2; border-radius: 7px; background: #fafbff; display: grid; gap: 5px; color: #606b7b; font-size: 11px; }.audit-box strong { color: #5149c3; }.audit-box ul { margin: 3px 0 0; padding-left: 18px; }.import-message { margin: 13px 0 0; color: #5d55d2; font-size: 11px; }
</style>
