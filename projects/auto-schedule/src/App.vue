<script setup>
import ConstraintBar from './ConstraintBar.vue';
import WeekTemplates from './WeekTemplates.vue';
import { nextTick, computed, onMounted, onUnmounted, ref, watch } from 'vue';
import DemandSeries from './DemandSeries.vue';
import { adjustDemandPoint, createDemandControls, demandLabels, series } from './demandControls.js';
import DemandImport from './DemandImport.vue';
import Templates from './Templates.vue';

const view = ref('schedule');
const viewMode = ref('week');
const weekStart = ref(monday(new Date()));
const selectedDate = ref(weekStart.value);
const store = ref({ name: '本地门店', opening_time: '07:00', closing_time: '22:00', preparation_minutes: 60, wrap_up_minutes: 30 });
const settingsDraft = ref({});
const businessHoursDraft = ref([]);
const employees = ref([]);
const shifts = ref([]);
const constraints = ref([]);
const quarterShifts = ref([]);
const quarter = ref({ start_date: '', end_date: '', length_weeks: 13 });
const demands = ref([]);
const templates = ref([]);
const businessHours = ref([]);
const archivedEmployees = ref([]);
const allEmployees = computed(()=>[...employees.value,...archivedEmployees.value]);
const generationRuns = ref([]);
const generated = ref(false);
const needsSetup = ref(false);
const loaded = ref(false);
const loadError = ref('');
const currentWeek = ref(weekStart.value);
const retryWeek = ref(null);
const constraintDraft = ref(null);
const detailPanel = ref(null);
const constraintOriginal = computed(()=>constraints.value.find(row=>row.id===constraintDraft.value?.id));
const hasConstraintChanges = computed(()=>{
  const item=constraintOriginal.value;
  const draft=constraintDraft.value;
  return !!item && (draft.start_time!==timeLabel(item.start_time) || draft.end_time!==timeLabel(item.end_time) || draft.reason!==item.reason);
});
const draftWindow = computed(()=>{
  const d=constraintDraft.value;
  if(!d?.start_time || !d.end_time || d.start_time>=d.end_time) return '';
  return windowLabel({...d,start_time:d.date+'T'+d.start_time,end_time:d.date+'T'+d.end_time});
});
const showDateDetails = ref(false);
const saving = ref(false);
const priorityNames = { templates:'模板优先', fairness:'岗位均衡', target:'接近目标', excess:'减少超额', cost:'成本', hours:'总工时' };
const priorityOrder = ref([]);
const prioritiesText = computed(()=>(preflight.value?.priorities || []).map(k=>priorityNames[k]).join(' → '));
const selectedShiftId = ref(null);
const selectedEmployeeId = ref(null);
const busy = ref(true);
const generating = ref(false);
const showPreflight = ref(false);
const preflight = ref(null);
const generationResult = ref(null);
const generationStage = ref('');
const generationElapsed = ref(0);
const generationRunId = ref(null);
const aiGapAnalysis = ref('');
const aiGapBusy = ref(false);
let generationPoller = null;
const toast = ref('');
const showEmployeeModal = ref(false);
const editingEmployeeId = ref(null);
const employeeDraft = ref({ name: '', role: '普通伙伴', employment_type: '兼职', hourly_rate: 22, target_hours: 32, max_hours: 40, quarter_target_hours: 416, min_hours: 0, skill_level: '中级' });
const dragState = ref(null);
const createDragState = ref(null);
const createPreview = ref(null);
const demandSelection = ref({ date: '', role: '', start: null, end: null });
const demandDragState = ref(null);
const weekDragShift = ref(null);
const weekDropTarget = ref(null);
const constraintMode = ref(false);
const employeeSearch = ref('');
const shiftDraft = ref(null);
const demandDraft = ref(null);
const shortcutDefaults = { previousWeek: '[', nextWeek: ']', scheduleMode: 'm', save: 's' };
const shortcutDraft = ref({ ...shortcutDefaults });
const showShortcutSettings = ref(false);
const breakDragState = ref(null);
const demandVisualDate = ref(weekStart.value);
const demandRoleFilter = ref('所有伙伴');
const curves = createDemandControls();
const demandAdjustFields = curves.selected;
const chartVisible = computed(() => view.value === 'requirements' || (view.value === 'schedule' && viewMode.value === 'day'));
const demandSaving = ref(false);
const conflictFilter = ref('all');

const roles = ['店经理', '值班', '普通伙伴', '灵工'];
const employmentTypes = ['全职', '兼职', '学生兼职', '灵工'];
const roleColors = { '店经理': '#8b5cf6', '值班': '#0ea5e9', '普通伙伴': '#f59e0b', '灵工': '#10b981' };
const roleBackgrounds = { '店经理': '#f1eaff', '值班': '#e9f6ff', '普通伙伴': '#fff5df', '灵工': '#e8fbf3' };

function pad(value) { return String(value).padStart(2, '0'); }
function isoDate(date) { return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; }
function parseDate(value) { return new Date(`${value}T00:00:00`); }
function monday(value) { const date = new Date(value.getFullYear(), value.getMonth(), value.getDate()); const day = date.getDay(); date.setDate(date.getDate() - (day === 0 ? 6 : day - 1)); return isoDate(date); }
function addDays(value, amount) { const date = parseDate(value); date.setDate(date.getDate() + amount); return isoDate(date); }
function dateLabel(value) { const date = parseDate(value); return `${date.getMonth() + 1}月${date.getDate()}日`; }
function weekday(value) { return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][parseDate(value).getDay()]; }
function timeValue(value) { const match = String(value || '').match(/T(\d{2}):(\d{2})/); return match ? Number(match[1]) * 60 + Number(match[2]) : 0; }
function timeLabel(value) { const match = String(value || '').match(/T(\d{2}):(\d{2})/); return match ? `${match[1]}:${match[2]}` : ''; }
function clockMinutes(value) { const match = String(value || '').match(/^(\d{2}):(\d{2})/); return match ? Number(match[1]) * 60 + Number(match[2]) : 0; }
function shiftHours(shift) { const gross = timeValue(shift.end_time) - timeValue(shift.start_time); const breakMinutes = shift.break_start && shift.break_end ? Math.max(0, timeValue(shift.break_end) - timeValue(shift.break_start)) : 0; return Math.max(0, gross - breakMinutes) / 60; }
function snap(value) { return Math.round(value / 15) * 15; }
function minutesToTime(value) { const minutes = ((value % 1440) + 1440) % 1440; return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`; }
function joinDateTime(date, minutes) { return `${date}T${minutesToTime(minutes)}`; }
function initials(name) { return String(name || '').slice(0, 2); }
function roleColor(role) { return roleColors[role] || '#64748b'; }
function notify(message) { toast.value = message; clearTimeout(notify.timer); notify.timer = setTimeout(() => { toast.value = ''; }, 2400); }
async function api(path, options = {}) { const response = await fetch(path, { headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }, ...options }); const data = await response.json(); if (!response.ok) throw new Error(data.message || '请求失败'); return data; }
let loadSequence=0;
async function load() {
  const seq=++loadSequence;
  const targetWeek=weekStart.value;
  busy.value=true;
  try {
    const data=await api('/api/bootstrap?week='+targetWeek);
    if(seq!==loadSequence) return false;
    if (currentWeek.value!==targetWeek) clearSelection();
    currentWeek.value=targetWeek;
    needsSetup.value=data.needsSetup;
    store.value=data.settings;
    settingsDraft.value={...data.settings};
    priorityOrder.value=JSON.parse(data.settings.priority_order);
    businessHours.value=data.business_hours.slice().sort((a,b)=>a.weekday-b.weekday);
    businessHoursDraft.value=businessHours.value.map(row=>({...row}));
    employees.value=data.employees;
    archivedEmployees.value=data.archivedEmployees||[];
    shifts.value=data.shifts;
    constraints.value=data.constraints;
    quarterShifts.value=data.quarterShifts;
    quarter.value=data.quarter;
    demands.value=data.demands;
    templates.value=data.templates;
    generationRuns.value=data.runs || [];
    generated.value=data.generated;
    if(!days.value.includes(selectedDate.value)) selectedDate.value=targetWeek;
    if(!days.value.includes(demandVisualDate.value)) demandVisualDate.value=targetWeek;
    clearShiftDraft();
    clearDemandSelection();
    loadError.value='';
    loaded.value=true;
    return true;
  } catch(error) {
    if(seq!==loadSequence) return false;
    retryWeek.value=targetWeek;
    loadError.value='读取 '+targetWeek+' 当周失败。'+error.message;
    weekStart.value=currentWeek.value;
    if(!days.value.includes(selectedDate.value)) selectedDate.value=currentWeek.value;
    if(!days.value.includes(demandVisualDate.value)) demandVisualDate.value=currentWeek.value;
    return false;
  } finally { if(seq===loadSequence) busy.value=false; }
}
async function initialize(mode) {
  if(saving.value) return;
  saving.value=true;
  try {
    await api('/api/initialize',{method:'POST',body:JSON.stringify({mode})});
    if(mode==='empty') view.value='settings';
    await load();
  } catch(error) { notify(error.message); await load(); }
  finally { saving.value=false; }
}
function changeView(target) {
  if(target===view.value || !discardChanges()) return;
  if(view.value==='settings') {
    settingsDraft.value={...store.value};
    businessHoursDraft.value=businessHours.value.map(row=>({...row}));
    priorityOrder.value=JSON.parse(store.value.priority_order || '[]');
  }
  clearSelection();
  view.value=target;
}
function clearDemandSelection(){
  demandSelection.value={date:'',role:'',start:null,end:null};
  demandDraft.value=null;
}
function clearSelection() {
  selectedShiftId.value=null;
  shiftDraft.value=null;
  selectedEmployeeId.value=null;
  constraintDraft.value=null;
  showDateDetails.value=false;
  clearDemandSelection();
}
function discardChanges() {
  if (saving.value) return false;
  if (hasConstraintChanges.value) {
    if(!window.confirm('禁排时段有未保存的修改，确定放弃？')) return false;
    constraintDraft.value=null;
  }
  if(!hasShiftDraftChanges.value) return true;
  if(!window.confirm('班次有未保存的修改。确定放弃这些修改？')) return false;
  clearShiftDraft();
  return true;
}
function preventDraftLoss(event) {
  if(hasShiftDraftChanges.value || hasConstraintChanges.value) {event.preventDefault(); event.returnValue='';}
}
const days = computed(() => Array.from({ length: 7 }, (_, index) => addDays(weekStart.value, index)));
const visibleDays = computed(() => viewMode.value === 'day' ? [selectedDate.value] : days.value);
const selectedShift = computed(() => selectedShiftId.value ? shifts.value.find(item => item.id === selectedShiftId.value) || null : null);
const employeeHours = computed(() => employees.value.map(employee => ({ ...employee, hours: shifts.value.filter(shift => shift.employee_id === employee.id).reduce((total, shift) => total + shiftHours(shift), 0) })));
const visibleEmployees = computed(() => employeeHours.value.filter(employee => !employeeSearch.value.trim() || employee.name.toLowerCase().includes(employeeSearch.value.trim().toLowerCase())));
const totalHours = computed(() => shifts.value.reduce((sum, s) => sum + shiftHours(s), 0));
const totalCost = computed(() => shifts.value.reduce((total, shift) => { const employee = allEmployees.value.find(item => item.id === shift.employee_id); return total + (employee?.hourly_rate || 0) * shiftHours(shift); }, 0));
const daySummary = computed(()=>{
  const items=shifts.value.filter(s=>s.date===selectedDate.value);
  return {count:items.length,hours:items.reduce((n,s)=>n+shiftHours(s),0),
    cost:items.reduce((n,s)=>n+shiftHours(s)*(allEmployees.value.find(e=>e.id===s.employee_id)?.hourly_rate||0),0)};
});
const lockedCount = computed(() => shifts.value.filter(item => item.locked).length);
const selectedEmployee = computed(() => allEmployees.value.find(item => item.id === (selectedShift.value?.employee_id || selectedEmployeeId.value)) || null);
const selectedShiftConstraints = computed(() => selectedShift.value ? constraints.value.filter(item => item.employee_id === selectedShift.value.employee_id && item.date === selectedShift.value.date && constraintWindow(item).start < timeValue(selectedShift.value.end_time) && constraintWindow(item).end > timeValue(selectedShift.value.start_time)) : []);
const selectedDemandPoints = computed(() => { if (!demandSelection.value || demandSelection.value.start === null || demandSelection.value.end === null) return []; const points = demandPointsForFilter(demandSelection.value.date, demandSelection.value.role || demandRoleFilter.value); const low = Math.min(demandSelection.value.start, demandSelection.value.end); const high = Math.max(demandSelection.value.start, demandSelection.value.end); return points.slice(low, high + 1); });
const selectedDemandActual = computed(() => selectedDemandPoints.value.reduce((sum, point) => sum + demandActual(point), 0));
const selectedDemandGap = computed(() => selectedDemandPoints.value.reduce((sum, point) => sum + (point.summary ? point.gap : Math.max(0, Number(point.minimum || 0) - demandActual(point))), 0));
const conflictItems = computed(() => { const items = []; for (const shift of shifts.value) { const employee = allEmployees.value.find(item => item.id === shift.employee_id); for (const constraint of constraints.value.filter(item => item.employee_id === shift.employee_id && item.date === shift.date)) { const window = constraintWindow(constraint); if (timeValue(shift.start_time) < window.end && timeValue(shift.end_time) > window.start) items.push({ key: `constraint-${shift.id}-${constraint.id}`, type: '禁排重叠', date: shift.date, employee: employee?.name || shift.employee_id, detail: `${timeLabel(constraint.start_time)}–${timeLabel(constraint.end_time)}，含缓冲 ${minutesToTime(window.start)}–${minutesToTime(window.end)}`, shiftId: shift.id }); } } for (const point of demands.value) { const actual = demandActual(point); if (actual < Number(point.minimum || 0)) items.push({ key: `gap-${point.id}`, type: '最低需求缺口', date: point.date, employee: isAllPartnerDemandFilter(point.role) ? '所有伙伴' : point.role, detail: `${point.start_time}–${point.end_time} 缺 ${Number(point.minimum) - actual} 人`, demandId: point.id }); } for (const employee of employeeHours.value) { if (employee.hours > Number(employee.max_hours || 0)) items.push({ key: `hours-${employee.id}`, type: '最高工时超限', employeeId:employee.id, date: selectedDate.value, employee: employee.name, detail: `${employee.hours.toFixed(1)}h / ${employee.max_hours}h` }); } return items; });
const filteredConflicts = computed(() => conflictFilter.value === 'all' ? conflictItems.value : conflictItems.value.filter(item => item.type === conflictFilter.value));
const hasShiftDraftChanges = computed(() => Boolean(selectedShift.value && shiftDraft.value && JSON.stringify(makeShiftDraft(selectedShift.value)) !== JSON.stringify(shiftDraft.value)));
const generationPreviewShifts = computed(() => { const source = Array.isArray(generationResult.value?.shifts) && generationResult.value.shifts.length ? generationResult.value.shifts : shifts.value; return source.filter(item => item.date >= weekStart.value && item.date <= addDays(weekStart.value, 6)); });
function generationShiftsFor(employeeId, date) { return generationPreviewShifts.value.filter(item => item.employee_id === employeeId && item.date === date).sort((a, b) => String(a.start_time).localeCompare(String(b.start_time))); }
function generationEmployeeSummary(employeeId) { const rows = generationPreviewShifts.value.filter(item => item.employee_id === employeeId); const counts = { opening: 0, middle: 0, closing: 0 }; rows.forEach(shift => { const start = clockMinutes(timeLabel(shift.start_time)); if (start < 9 * 60) counts.opening += 1; else if (start >= 13 * 60) counts.closing += 1; else counts.middle += 1; }); return `${rows.length} 班 · ${rows.reduce((sum, shift) => sum + shiftHours(shift), 0).toFixed(1)}h · 早 ${counts.opening} / 中 ${counts.middle} / 晚 ${counts.closing}`; }
async function analyzeGenerationGaps() { if (!generationResult.value) return; aiGapBusy.value = true; try { const gaps = generationResult.value.gaps || []; const doubleCoverageGaps = generationResult.value.doubleCoverageGaps || []; const summary = generationResult.value.summary || {}; const response = await api('/api/ai/explain', { method: 'POST', body: JSON.stringify({ diagnostics: { minimumGaps: gaps.reduce((sum, item) => sum + Number(item.gap || 0), 0), gaps, doubleCoverageGaps, freeDays: summary.freeDays || [], hours: summary.hours || totalHours.value, cost: summary.cost || totalCost.value, fairness: summary.fairness || [] } }) }); aiGapAnalysis.value = response.explanation || '暂无分析'; } catch (error) { aiGapAnalysis.value = `分析失败：${error.message}`; } finally { aiGapBusy.value = false; } }

const quarterStats = computed(() => allEmployees.value.filter(e=>e.active || quarterShifts.value.some(s=>s.employee_id===e.id)).map(employee => { const employeeShifts = quarterShifts.value.filter(shift => shift.employee_id === employee.id); const hours = employeeShifts.reduce((total, shift) => total + shiftHours(shift), 0); const target = Number(employee.quarter_target_hours ?? employee.target_hours * quarter.value.length_weeks); return { ...employee, hours, target, progress: target > 0 ? Math.min(100, hours / target * 100) : 0, cost: hours * Number(employee.hourly_rate || 0) }; }));
const quarterTotalHours = computed(() => quarterStats.value.reduce((total, employee) => total + employee.hours, 0));
const quarterTargetHours = computed(() => quarterStats.value.reduce((total, employee) => total + employee.target, 0));
const quarterTotalCost = computed(() => quarterStats.value.reduce((total, employee) => total + employee.cost, 0));
const quarterAverageProgress = computed(() => quarterTargetHours.value > 0 ? quarterTotalHours.value / quarterTargetHours.value * 100 : 0);
const axisHours = computed(()=>businessHoursForDate(view.value==='requirements'?demandVisualDate.value:selectedDate.value));
const timelineStartMinutes = computed(()=>clockMinutes(axisHours.value.opening_time));
const timelineEndMinutes = computed(()=>clockMinutes(axisHours.value.closing_time));
const timelineSpan = computed(() => timelineEndMinutes.value - timelineStartMinutes.value);
const timelineLabels = computed(() => { const labels = []; for (let minute = timelineStartMinutes.value; minute <= timelineEndMinutes.value; minute += 60) labels.push(minutesToTime(minute)); if (labels[labels.length - 1] !== minutesToTime(timelineEndMinutes.value)) labels.push(minutesToTime(timelineEndMinutes.value)); return labels; });
const demandRoles = computed(() => ['所有伙伴', '全部岗位', ...roles.filter(role => demands.value.some(item => item.role === role))]);
function isAllPartnerDemandFilter(filter) { return ['所有伙伴','全部岗位','all'].includes(filter); }
function demandPointsForFilter(date, filter) {
  const all = demands.value.filter(item => item.date === date);
  if (filter==='所有伙伴') return all.filter(item => isAllPartnerDemandFilter(item.role));
  if (filter!=='全部岗位') return all.filter(item=>item.role===filter);
  const times=new Map();
  for(const point of all.filter(item=>!isAllPartnerDemandFilter(item.role))) {
    const key=point.start_time;
    if(!times.has(key)) times.set(key,{...point,id:'sum-'+date+key,role:'全部岗位',summary:true,minimum:0,target:0,maximum:0,provided:0,gap:0});
    const row=times.get(key);
    for(const field of series) row[field]+=point[field];
    const provided=demandActual(point);
    row.provided+=provided;
    row.gap+=Math.max(0,point.minimum-provided);
  }
  return [...times.values()];
}
const demandChartPoints = computed(()=>demandPointsForFilter(demandVisualDate.value,demandRoleFilter.value));
const editableDemand = computed(()=>demandRoleFilter.value!=='全部岗位' && !!demandDraft.value);
const tableDemands = computed(()=>demandRoleFilter.value==='全部岗位'
  ? demandFor(demandVisualDate.value).filter(p=>!isAllPartnerDemandFilter(p.role))
  : demandChartPoints.value);
const demandChartPointsWithActual = computed(() => demandChartPoints.value.map(point => ({ ...point, actual: demandActual(point) })));
const demandChartMax = computed(() => Math.max(5, ...demandChartPoints.value.map(item => Number(item.maximum || 0))));
const selectedDemandRangeLabel = computed(() => {
  const points = selectedDemandPoints.value;
  return points.length ? points[0].start_time + '–' + points.at(-1).end_time : '';
});

function shiftsFor(employeeId, date) { return shifts.value.filter(shift => shift.employee_id === employeeId && shift.date === date); }
function constraintsFor(employeeId, date) { return constraints.value.filter(item => item.employee_id === employeeId && item.date === date); }
  function businessHoursForDate(date) {
    const weekdayIndex = parseDate(date).getDay();
    return businessHours.value.find(item => Number(item.weekday) === weekdayIndex)
      || { opening_time: store.value.opening_time, closing_time: store.value.closing_time };
  }
  function employeeDisabled(employeeId, date) {
    const hours = businessHoursForDate(date);
    const opening = clockMinutes(hours.opening_time);
    const closing = clockMinutes(hours.closing_time);
    return constraintsFor(employeeId, date).some(item =>
      timeValue(item.start_time) <= opening &&
      timeValue(item.end_time) >= closing &&
      item.reason === '整日禁排'
    );
  }
function constraintWindow(item) {
  const buffer = Number(store.value.buffer_minutes ?? 30);
  const { opening_time, closing_time } = businessHoursForDate(item.date || item.start_time.slice(0, 10));
  return {
    start: Math.max(clockMinutes(opening_time), timeValue(item.start_time) - buffer),
    end: Math.min(clockMinutes(closing_time), timeValue(item.end_time) + buffer)
  };
}
function constraintLane(item, items = []) {
  const rows = [...items]
    .map(current => ({
      id: current.id,
      ...constraintWindow(current),
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end || String(a.id).localeCompare(String(b.id)));
  const lanes = [];
  for (const current of rows) {
    let lane = lanes.findIndex(end => end <= current.start);
    if (lane < 0) lane = lanes.length;
    lanes[lane] = current.end;
    if (current.id === item.id) return lane;
  }
  return 0;
}
function constraintLaneCount(items = []) {
  return items.reduce((count, item) => Math.max(count, constraintLane(item, items) + 1), 0);
}
function overlapsConstraint(employeeId, date, startTime, endTime, ignoreId = null) {
  const start = timeValue(startTime);
  const end = timeValue(endTime);
  return constraintsFor(employeeId, date).some(item => {
    if (item.id === ignoreId) return false;
    const window = constraintWindow(item);
    return start < window.end && end > window.start;
  });
}
function windowLabel(item) {
  const range=constraintWindow(item);
  return minutesToTime(range.start)+'–'+minutesToTime(range.end);
}
function constraintStyle(item, index = 0, items = []) {
  const {start,end}=constraintWindow(item);
  const width=Math.max(15,end-start);
  const percent=minutes=>Math.max(0,Math.min(100,100*minutes/width))+'%';
  const center=((start+end)/2-timelineStartMinutes.value)/timelineSpan.value;
  const lane = items.length ? constraintLane(item, items) : index;
  return {
    left: timelineX(minutesToTime(start),100)+'%',
    width: (100*width/timelineSpan.value)+'%',
    top: (10+lane*64)+'px',
    '--before':percent(timeValue(item.start_time)-start),
    '--after':percent(timeValue(item.end_time)-start),
    '--label-shift': center<0.05?'30px':center>0.95?'-30px':'0px'
  };
}
function employeeRowHeight(employeeId) { const maxCount = Math.max(1, ...visibleDays.value.map(day => Math.max(shiftsFor(employeeId, day).length,viewMode.value==='day'?constraintLaneCount(constraintsFor(employeeId,day)):0))); return Math.max(84, maxCount * 68 + 16); }
function demandFor(date) { return demands.value.filter(item => item.date === date); }
function demandActual(point) { if(point.summary) return point.provided; const start = `${point.date}T${point.start_time}`; const end = `${point.date}T${point.end_time}`; const aggregate = isAllPartnerDemandFilter(point.role) || ['all', '所有伙伴', '全部岗位'].includes(point.role); return shifts.value.filter(shift => shift.date === point.date && (aggregate || shift.role === point.role) && shift.start_time < end && shift.end_time > start && !(shift.break_start && shift.break_end && shift.break_start < end && shift.break_end > start)).length; }
function shiftStyle(shift, index = 0) { if (!shift) return { display: 'none' }; const start = Math.max(timelineStartMinutes.value, timeValue(shift.start_time)); const end = Math.max(start + 15, timeValue(shift.end_time)); if (viewMode.value === 'week') return { left: '4%', width: '92%', top: `${10 + index * 64}px`, '--shift-color': roleColor(shift.role), '--shift-background': roleBackgrounds[shift.role] || '#f1f5f9' }; return { left: `${((start - timelineStartMinutes.value) / timelineSpan.value) * 100}%`, width: `${Math.min(100, ((end - start) / timelineSpan.value) * 100)}%`, top: `${10 + index * 64}px`, '--shift-color': roleColor(shift.role), '--shift-background': roleBackgrounds[shift.role] || '#f1f5f9' }; }
function demandBarStyle(point) { return { left: `${((clockMinutes(point.start_time) - timelineStartMinutes.value) / timelineSpan.value) * 100}%`, width: `${(15 / timelineSpan.value) * 100}%`, height: `${Math.max(12, point.target * 18)}%`, background: roleColor(point.role) }; }
function timelineX(time, width = 1000) { const minute = clockMinutes(time); return Math.max(0, Math.min(width, ((minute - timelineStartMinutes.value) / Math.max(1, timelineSpan.value)) * width)); }
function demandPointX(index, width = 1000, points = demandChartPoints.value) { const point = points[index]; return point ? timelineX(point.start_time, width) : 0; }
function demandPointXFor(index, points, width = 1000) { return demandPointX(index, width, points); }
function demandPointEndX(index, points, width = 1000) { const point = points[index]; if (!point) return 0; return timelineX(point.end_time,width); }
function demandRangeRect(start, end, points = demandChartPoints.value, width = 1000) { const left = demandPointX(start, width, points); const right = demandPointEndX(end, points, width); return { x: left, width: Math.max(1, right - left) }; }
function dayDemandSelectionStyle(day) { const points = demandPointsForFilter(day, demandRoleFilter.value); if (demandSelection.value.date !== day || demandSelection.value.start === null || !points.length) return { display: 'none' }; const low = Math.min(demandSelection.value.start, demandSelection.value.end); const high = Math.max(demandSelection.value.start, demandSelection.value.end); const range = demandRangeRect(low, high, points); return { left: `${range.x / 1000 * 100}%`, width: `${range.width / 1000 * 100}%` }; }
function demandPointY(value, height = 180) { return height - (Number(value || 0) / demandChartMax.value) * (height - 20) - 10; }
function demandPath(field, points = demandChartPoints.value, width = 1000, height = 180) { if (!points.length) return ''; const max = Math.max(5, ...points.map(item => Number(item.maximum || 0))); const y = value => height - (Number(value || 0) / max) * (height - 20) - 10; let path = `M ${timelineX(points[0].start_time, width)} ${y(points[0][field])}`; for (let index = 0; index < points.length; index += 1) { path += ` H ${demandPointEndX(index, points, width)}`; if (index < points.length - 1) path += points[index].end_time===points[index+1].start_time
    ? ` V ${y(points[index+1][field])}` : ` M ${timelineX(points[index+1].start_time,width)} ${y(points[index+1][field])}`; } return path; }
function demandSelectionRect(width = 1000) { if (demandSelection.value.start === null || demandSelection.value.end === null || !demandChartPoints.value.length) return { x: 0, width: 0 }; const start = Math.min(demandSelection.value.start, demandSelection.value.end); const end = Math.max(demandSelection.value.start, demandSelection.value.end); return demandRangeRect(start, end, demandChartPoints.value, width); }
function demandSelectionStyle() { const range = demandSelectionRect(); return range.width ? { left: `${range.x / 1000 * 100}%`, width: `${range.width / 1000 * 100}%` } : {}; }
function renderedShift(shift) { return dragState.value?.shift.id === shift.id ? dragState.value.preview : shift; }
function displayShiftTime(shift) { return `${timeLabel(shift.start_time)}–${timeLabel(shift.end_time)}`; }
function lockGlyph(shift) { return shift.locked ? '🔒' : '🔓'; }
function makeShiftDraft(shift) { return { id: shift.id, employee_id: shift.employee_id, role: shift.role, date: shift.date, start_time: timeLabel(shift.start_time), end_time: timeLabel(shift.end_time), break_start: timeLabel(shift.break_start), break_end: timeLabel(shift.break_end), locked: Boolean(shift.locked) }; }
function selectShift(shift) {
  if (shift.id===selectedShiftId.value && shiftDraft.value?.id===shift.id) return;
  if(!discardChanges()) return;
  clearSelection();
  selectedDate.value=shift.date;
  selectedShiftId.value = shift.id;
  selectedEmployeeId.value = shift.employee_id;
  shiftDraft.value = makeShiftDraft(shift);
}
function clearShiftDraft() {
  shiftDraft.value = selectedShift.value ? makeShiftDraft(selectedShift.value) : null;
  if(!shiftDraft.value) selectedShiftId.value=null;
}
function selectEmployee(employee) {
  if(!discardChanges()) return;
  clearSelection();
  selectedEmployeeId.value = employee.id;
}
function openEmployeeShifts(employee) {
  changeView('schedule');
  constraintMode.value=false;
  const shift=shifts.value.find(s=>s.employee_id===employee.id);
  if(!shift) { selectEmployee(employee); notify('该员工本周暂无班次'); return; }
  selectedDate.value=shift.date;
  selectShift(shift);
}
function selectConstraint(item, force=false) {
  if(!force && (constraintDraft.value?.id===item.id || !discardChanges())) return;
  clearSelection();
  selectedEmployeeId.value=item.employee_id;
  constraintDraft.value={...item,start_time:timeLabel(item.start_time),end_time:timeLabel(item.end_time)};
  nextTick(()=>detailPanel.value?.scrollTo({top:0}));
}
function closeConstraint() {
  if(discardChanges()) clearSelection();
}
async function commitConstraint(remove=false) {
  const draft=constraintDraft.value;
  if(!draft || saving.value || generating.value) return;
  if(remove && !window.confirm('删除 '+selectedEmployee.value?.name+' 在 '+draft.date+' 的这段禁排？')) return;
  if(!remove && !draftWindow.value) return notify('请填写有效的禁排起止时间');
  const data={start_time:draft.date+'T'+draft.start_time,end_time:draft.date+'T'+draft.end_time,
    reason:draft.reason.trim()||'不可排班',expectedUpdatedAt:draft.updated_at};
  const hours=businessHoursForDate(draft.date);
  if(data.reason==='整日禁排' && (draft.start_time!==hours.opening_time || draft.end_time!==hours.closing_time)) data.reason='不可排班';
  const buffer=Number(store.value.buffer_minutes);
  if(!remove && shiftsFor(draft.employee_id,draft.date).some(s=>timeValue(s.end_time)>timeValue(data.start_time)-buffer && timeValue(s.start_time)<timeValue(data.end_time)+buffer)
     && !window.confirm('该时段含缓冲后与现有班次冲突。保留班次并记录冲突？')) return;
  saving.value=true;
  try {
    const saved=await api('/api/constraints/'+draft.id,{method:remove?'DELETE':'PATCH',body:JSON.stringify(data)});
    await reloadConstraints();
    if(remove) clearSelection();
    else selectConstraint(saved,true);
    notify(remove?'禁排已删除':'禁排已修改');
  } catch(error){
    if(error.message.includes('重新加载')) { clearSelection(); await reloadConstraints(); }
    notify(error.message);
  } finally {saving.value=false;}
}
function shiftBreakStyle(shift) { if (!shift?.break_start || !shift?.break_end) return { display: 'none' }; const start = timeValue(shift.start_time); const breakStart = timeValue(shift.break_start); const breakEnd = timeValue(shift.break_end); const duration = Math.max(15, timeValue(shift.end_time) - start); return { left: `${Math.max(0, (breakStart - start) / duration * 100)}%`, width: `${Math.max(2, (breakEnd - breakStart) / duration * 100)}%` }; }
function selectDay(date) {
  if(!discardChanges()) return;
  clearSelection();
  selectedDate.value = date;
  showDateDetails.value=true;
  viewMode.value = 'day';
}
async function applyShiftDraft() {
  const draft=shiftDraft.value;
  const shift=selectedShift.value;
  if(!draft || !shift || saving.value) return false;
  if(draft.id!==shift.id) {clearShiftDraft();notify('选择已变化，请重新确认班次');return false;}
  const body = {employee_id:draft.employee_id,role:draft.role,date:draft.date,expectedUpdatedAt:shift.updated_at};
  for(const key of ['start_time','end_time','break_start','break_end']) body[key]=draft[key]?draft.date+'T'+draft[key]:null;
  saving.value=true;
  try {
    const saved=await api('/api/shifts/'+draft.id,{method:'PATCH',body:JSON.stringify(body)});
    replaceShift(saved);
    if(showPreflight.value) preflight.value=await api('/api/preflight?week='+weekStart.value);
    notify(shift.locked ? '班次属性已保存，生成时保留' : '班次属性已保存');
    return true;
  } catch(error) {
    clearShiftDraft();
    if (error.message.includes('其他窗口')) await load();
    if(showPreflight.value) showPreflight.value=false;
    notify('保存失败，'+error.message);
    return false;
  } finally {saving.value=false;}
}
async function deactivateEmployee(employee) {
  if (!window.confirm(`从排班名单移除 ${employee.name}？历史记录会保留。`)) return;
  try { await api(`/api/employees/${employee.id}`, { method: 'DELETE' }); await load(); if (selectedEmployeeId.value === employee.id) selectedEmployeeId.value = null; notify(`${employee.name} 已从排班名单移除`); } catch (error) { notify(`移除失败：${error.message}`); }
}
async function applyDemandDraft() {
  if(!editableDemand.value || !selectedDemandPoints.value.length || demandSaving.value) return;
  const points=selectedDemandPoints.value;
  const fields=demandAdjustFields.value.filter(k=>demandDraft.value[k]!=='' && points.some(p=>p[k]!==demandDraft.value[k]));
  if(!fields.length) return notify('请先选择曲线并输入需要修改的人数');
  const patch=Object.fromEntries(fields.map(k=>[k,demandDraft.value[k]]));
  if(fields.some(k=>!Number.isInteger(patch[k]) || patch[k]<0)) return notify('人数必须为非负整数');
  if(points.some(p=>{const v={...p,...patch};return v.minimum>v.target || v.target>v.maximum;})) return notify('调整后必须满足最低 ≤ 目标 ≤ 最大');
  demandSaving.value=true;
  try {
    const result=await api('/api/demands/batch',{method:'POST',body:JSON.stringify({items:points.map(p=>({id:p.id,...patch}))})});
    result.items.forEach((point,i)=>Object.assign(points[i],point));
    loadDemandDraft();
    notify('已保存选中曲线');
  } catch(error){loadDemandDraft();notify('保存失败，'+error.message);}
  finally { demandSaving.value=false; }
}
async function locateConflict(item) {
  if(!discardChanges()) return;
  clearSelection();
  view.value='schedule';
  viewMode.value='day';
  selectedDate.value=item.date;
  demandVisualDate.value=item.date;
  const point=demands.value.find(p=>p.id===item.demandId);
  if(point) demandRoleFilter.value=isAllPartnerDemandFilter(point.role)?'所有伙伴':point.role;
  await nextTick();
  if(point) {
    const role=demandRoleFilter.value;
    const index=demandPointsForFilter(item.date,role).findIndex(p=>p.id===point.id);
    if(index>=0) {
      demandSelection.value={date:item.date,role,start:index,end:index};
      loadDemandDraft();
    }
  } else if(item.shiftId) {
    const shift=shifts.value.find(s=>s.id===item.shiftId);
    if(shift) selectShift(shift);
  } else if(item.employeeId) selectedEmployeeId.value=item.employeeId;
  await nextTick();
  document.querySelector('.detail-panel')?.scrollTo({top:0});
}
function saveShortcuts() {
  const keys=['previousWeek','nextWeek','scheduleMode'].map(key=>shortcutDraft.value[key]?.trim()?.toLowerCase());
  if(keys.some(k=>!k || '123'.includes(k)) || new Set(keys).size!==keys.length) {
    shortcutDraft.value={...shortcutDefaults,...JSON.parse(localStorage.getItem('auto-schedule-shortcuts')||'{}')};
    return notify('快捷键不能为空、重复或占用数字 1、2、3');
  }
  localStorage.setItem('auto-schedule-shortcuts', JSON.stringify(shortcutDraft.value));
  notify('快捷键设置已保存');
}
function resetShortcuts() { shortcutDraft.value = { ...shortcutDefaults }; saveShortcuts(); }
function handleKeydown(event) {
  if(showPreflight.value || generating.value || generationResult.value || showEmployeeModal.value || needsSetup.value || busy.value || loadError.value) return;
  if (chartVisible.value && !busy.value && !generating.value && !showPreflight.value && !generationResult.value && curves.press(event)) {
    event.preventDefault();
    return;
  }
  if (event.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return; const key = event.key; if(view.value!=='schedule') return; if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === shortcutDraft.value.save.toLowerCase()) { event.preventDefault(); if (selectedShift.value && shiftDraft.value) applyShiftDraft(); else notify('当前没有待保存的属性'); return; } if(event.altKey||event.ctrlKey||event.metaKey||event.repeat) return; if (key.toLowerCase() === shortcutDraft.value.previousWeek.toLowerCase()) return cycleWeek(-1); if (key.toLowerCase() === shortcutDraft.value.nextWeek.toLowerCase()) return cycleWeek(1); if (key.toLowerCase() === shortcutDraft.value.scheduleMode.toLowerCase()) { constraintMode.value = !constraintMode.value; notify(constraintMode.value ? '已切换到禁排模式' : '已切换到排班模式'); } }
function cycleWeek(amount) { return jumpToDate(addDays(weekStart.value,amount*7)); }
function replaceShift(updated) {
  function sync(list,inside) {
    const index=list.findIndex(s=>s.id===updated.id);
    if(index>=0 && !inside) list.splice(index,1);
    else if(index>=0) list[index]=updated;
    else if(inside) list.push(updated);
  }
  sync(shifts.value,days.value.includes(updated.date));
  sync(quarterShifts.value,updated.date>=quarter.value.start_date && updated.date<=quarter.value.end_date);
  if(selectedShiftId.value===updated.id) {
    if(!days.value.includes(updated.date)) clearSelection();
    else {
      selectedDate.value=updated.date;
      selectedEmployeeId.value=updated.employee_id;
      shiftDraft.value=makeShiftDraft(updated);
    }
  }
}
function jumpToDate(value) {
  if(!value || generating.value || showPreflight.value || !discardChanges()) return;
  clearSelection();
  selectedDate.value=value;
  demandVisualDate.value=value;
  weekStart.value=monday(parseDate(value));
  load();
}
function selectDemandDay(date) { demandVisualDate.value=date; clearDemandSelection(); }
function loadDemandDraft() {
  const rows=selectedDemandPoints.value;
  demandDraft.value=rows.length?Object.fromEntries(series.map(key=>[key,rows.every(r=>r[key]===rows[0][key])?rows[0][key]:''])):null;
}
function cycleDemandDay(amount) { jumpToDate(addDays(demandVisualDate.value, amount)); }
function demandHasGap(point) { return point.summary ? point.gap>0 : demandActual(point)<point.minimum; }
function demandGapCount(date) { return demandFor(date).reduce((sum, point) => sum + Math.max(0, Number(point.minimum || 0) - demandActual(point)), 0); }

function beginCreatePointer(event, employee, date) {
  if (event.button !== 0 || event.target.closest('.shift-card, .constraint-card')) return;
  const type = constraintMode.value ? 'constraint' : 'shift';
  if (type === 'shift' && shiftsFor(employee.id, date).length) return notify('同一员工每天最多一段班次');
  const pointer = startRosterDrag(event, moveCreatePointer, endCreatePointer);
  if (!pointer) return;
  const startMinutes = snap(timelineStartMinutes.value + ((event.clientX - pointer.left) / pointer.cellWidth) * timelineSpan.value);
  createDragState.value = { ...pointer, employee, date, startMinutes, type };
}
  async function reloadConstraints() {
    const data = await api(`/api/bootstrap?week=${weekStart.value}`);
    constraints.value = data.constraints || [];
  }
async function toggleEmployeeAvailability(employee) {
  if (generating.value) return notify('生成期间当前周只读');
  if(!discardChanges()) return;
  const dates = viewMode.value === 'week' ? days.value : [selectedDate.value];
  const disabled = dates.some(date => !employeeDisabled(employee.id, date));
  const affected = shifts.value.filter(shift => shift.employee_id === employee.id && dates.includes(shift.date));
  const range = dates.length === 1 ? dates[0] : dates[0] + ' 至 ' + dates.at(-1);
  if ((dates.length > 1 || (disabled && affected.length)) &&
      !window.confirm(employee.name + '，' + range + '，' + (disabled
        ? '确认禁排？已有 ' + affected.length + ' 个班次将保留并标记冲突。'
        : '确认恢复排班？其他时段禁排将保留。'))) return;
  const scrollTop = window.scrollY;
  try {
    await api('/api/constraints/days', { method: 'POST', body: JSON.stringify({ employee_id: employee.id, dates, disabled }) });
    await reloadConstraints();
    if(constraintDraft.value && !constraintOriginal.value) clearSelection();
    requestAnimationFrame(() => window.scrollTo({ top: scrollTop, left: 0, behavior: 'auto' }));
    notify(disabled ? '已禁排选中日期' : '已恢复选中日期排班');
  } catch (error) { notify(error.message); }
}
function beginWeekShiftDrag(event, shift) {
  if (viewMode.value !== 'week' || !canEditShift(shift) || !discardChanges()) {
    event.preventDefault();
    return;
  }
  weekDragShift.value = shift;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', shift.id);
}
function setWeekDropTarget(employee, date) {
  const source = weekDragShift.value;
  if (!source || viewMode.value !== 'week') return;
  const { error, target } = planWeekDrop(source, employee, date);
  weekDropTarget.value = error ? null : { employeeId: employee.id, date };
  notify(error || (target ? '与 ' + employee.name + ' 交换 ' + displayShiftTime(target) : '转交给 ' + employee.name));
}
function clearWeekDropTarget() { weekDropTarget.value = null; }
async function dropWeekShift(employee, date) {
  const source = weekDragShift.value;
  weekDragShift.value = null;
  weekDropTarget.value = null;
  if (!source || viewMode.value !== 'week' || !canEditShift(source)) return;
  const { error, target } = planWeekDrop(source, employee, date);
  if (error) return notify(error);
  if (!target) {
    return saveShiftChange(source, { employee_id: employee.id, role: employee.role }, '已将班次换给 ' + employee.name);
  }
  try {
    const swapped = await api('/api/shifts/swap', {
      method: 'POST',
      body: JSON.stringify({
        firstId: source.id, secondId: target.id,
        firstExpectedUpdatedAt: source.updated_at, secondExpectedUpdatedAt: target.updated_at
      })
    });
    swapped.shifts.forEach(shift => replaceShift(shift));
    notify('已交换同一天的班次');
  } catch (error) { notify(error.message); }
}
function moveCreatePointer(event) {
  const state = createDragState.value;
  if (!state) return;
  const { employee, date, type } = state;
  const preview = lastLegalPosition(event, state, (_, start, end) => {
    const item = { employee_id: employee.id, date, start_time: joinDateTime(date, start), end_time: joinDateTime(date, end) };
    const plan = type === 'constraint' ? planConstraint(item) :
      { error: overlapsConstraint(employee.id, date, item.start_time, item.end_time) ? '已到禁排缓冲边界' : '' };
    if (type === 'shift' && isFlexEmployee(employee) && end - start > 120) return { error: '灵工班次须连续两小时' };
    return {
      ...plan, employeeId: employee.id, date, start, end, type, item,
      label: (type === 'constraint' ? '禁排 ' : '排班 ') + employee.name + ' ' + displayShiftTime(item)
    };
  });
  createPreview.value = preview;
  dragState.value = preview?.adjustment || null;
}
async function endCreatePointer() {
  const state = createDragState.value;
  const preview = createPreview.value;
  createDragState.value = null;
  createPreview.value = null;
  dragState.value = null;
  if (!preview || !state || generating.value) return;
  if (state.type === 'constraint') return saveConstraintRange(preview.item, preview.adjustment);
  return createEmployeeShift(state.employee, preview.item);
}
function beginDemandPointer(event, point, index) {
  if (event.button !== 0 || demandSaving.value || generating.value || demandDragState.value) return;
  if(!discardChanges()) return;
  selectedShiftId.value=null;
  shiftDraft.value=null;
  selectedEmployeeId.value=null;
  constraintDraft.value=null;
  showDateDetails.value=false;
  const rect = event.currentTarget.closest('svg').getBoundingClientRect();
  const { date, role, start, end } = demandSelection.value;
  const inside = date === point.date && role === demandRoleFilter.value && start !== null &&
    index >= Math.min(start, end) && index <= Math.max(start, end);
  const adjust = inside && !point.summary && demandAdjustFields.value.length > 0;
  if (!adjust) demandSelection.value = { date: point.date, role: demandRoleFilter.value, start: index, end: index };
  loadDemandDraft();
  const points = adjust ? selectedDemandPoints.value : [];
  const original = points.map(item => ({ ...item }));
  demandDragState.value = {
    adjust, rect, points, original, baseline: original, startY: event.clientY, lastY: event.clientY
  };
  window.addEventListener('pointermove', moveDemandPointer);
  window.addEventListener('pointerup', endDemandPointer);
  window.addEventListener('pointercancel', cancelDemandPointer);
}

// Start measuring from the current pointer when keys change mid-drag.
watch(demandAdjustFields, () => {
  const state = demandDragState.value;
  if (!state?.adjust) return;
  state.baseline = state.points.map(point => ({ ...point }));
  state.startY = state.lastY;
});

function moveDemandPointer(event) {
  const state = demandDragState.value;
  if (!state) return;
  if (!state.adjust) {
    const { date, role } = demandSelection.value;
    const points = demandPointsForFilter(date, role);
    const x = (event.clientX - state.rect.left) / state.rect.width * 1000;
    const index = points.findIndex(point => x < timelineX(point.end_time));
    demandSelection.value.end = index < 0 ? points.length - 1 : index;
    return;
  }
  state.lastY = event.clientY;
  const fields = demandAdjustFields.value;
  if (!fields.length) return;
  const delta = Math.round((state.startY - event.clientY) / 18);
  state.points.forEach((point, i) => Object.assign(point, adjustDemandPoint(state.baseline[i], delta, fields)));
  loadDemandDraft();
}

function stopDemandPointer() {
  window.removeEventListener('pointermove', moveDemandPointer);
  window.removeEventListener('pointerup', endDemandPointer);
  window.removeEventListener('pointercancel', cancelDemandPointer);
  const state = demandDragState.value;
  demandDragState.value = null;
  return state;
}

function cancelDemandPointer() {
  const state = stopDemandPointer();
  if (!state?.adjust) return;
  state.points.forEach((point, i) => Object.assign(point, state.original[i]));
  loadDemandDraft();
}

async function endDemandPointer() {
  const state = stopDemandPointer();
  if (!state) return;
  loadDemandDraft();
  if (!state.adjust) return;
  const items = [];
  state.points.forEach((point, i) => {
    const changed = series.filter(field => point[field] !== state.original[i][field]);
    if (changed.length) items.push({ id: point.id, ...Object.fromEntries(changed.map(field => [field, point[field]])) });
  });
  if (!items.length) return;
  demandSaving.value = true;
  try {
    await api('/api/demands/batch', { method: 'POST', body: JSON.stringify({ items }) });
    notify('已调整选中时段需求');
  } catch (error) {
    state.points.forEach((point, i) => Object.assign(point, state.original[i]));
    loadDemandDraft();
    notify(error.message);
  } finally {
    demandSaving.value = false;
  }
}

function isFlexEmployee(employee) {
  return employee?.role === '灵工' || employee?.employment_type === '灵工';
}
function invalidFlexShift(employee, shift) {
  return isFlexEmployee(employee) && (shift.break_start || timeValue(shift.end_time) - timeValue(shift.start_time) !== 120);
}
function canEditShift(shift) {
  if (generating.value) notify('生成期间当前周只读');
  else if (constraintMode.value) notify('请先切换到排班模式');
  else return true;
  return false;
}
function planWeekDrop(source, employee, date) {
  if (source.date !== date || source.employee_id === employee.id) return { error: '周视图只能拖到同一天的其他员工' };
  const target = shiftsFor(employee.id, date)[0];
  if (target && (target.start_time >= source.end_time || target.end_time <= source.start_time)) {
    return { error: '目标员工当天已有班次，只能交换时间重叠的班次' };
  }
  if (invalidFlexShift(employee, source) ||
      (target && invalidFlexShift(employees.value.find(item => item.id === source.employee_id), target))) {
    return { error: '灵工班次须连续两小时，不能安排休息' };
  }
  if (overlapsConstraint(employee.id, date, source.start_time, source.end_time) ||
      (target && overlapsConstraint(source.employee_id, date, target.start_time, target.end_time))) {
    return { error: '转交或交换后与禁排时段或缓冲窗口冲突' };
  }
  return { target };
}
async function saveShiftChange(shift, changes, message) {
  try {
    const saved = await api('/api/shifts/' + shift.id, {
      method: 'PATCH', body: JSON.stringify({ ...changes, expectedUpdatedAt: shift.updated_at })
    });
    replaceShift(saved);
    notify(message);
  } catch (error) { notify(error.message); }
}
async function createEmployeeShift(employee, item) {
  if (generating.value) return notify('生成期间当前周只读');
  if (shiftsFor(employee.id, item.date).length) return notify('同一员工每天最多一段班次');
  if (invalidFlexShift(employee, item)) return notify('灵工班次须连续两小时');
  if (overlapsConstraint(employee.id, item.date, item.start_time, item.end_time)) return notify('班次与禁排时段或缓冲窗口冲突');
  try {
    const created = await api('/api/shifts', { method: 'POST', body: JSON.stringify({ ...item, role: employee.role }) });
    replaceShift(created);
    if (selectedDate.value === created.date) selectShift(created);
    notify('已为 ' + employee.name + ' 新增班次');
  } catch (error) { notify('新增班次失败：' + error.message); }
}

// Keep pending changes out of the persisted rows until the pointer is released.
function startRosterDrag(event, move, finish) {
  if (generating.value) return notify('生成期间当前周只读');
  if (event.button !== 0 || !event.isPrimary || createDragState.value || dragState.value || breakDragState.value) return;
  const cell = event.currentTarget.closest('.day-cell');
  if (!cell || !discardChanges()) return;
  const rect = cell.getBoundingClientRect();
  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const unwatch = watch([view, viewMode, selectedDate, constraintMode, generating], cancel);
  function stop() {
    controller.abort();
    unwatch();
  }
  function cancel() {
    stop();
    createDragState.value = null;
    createPreview.value = null;
    dragState.value = null;
    breakDragState.value = null;
  }
  window.addEventListener('pointermove', next => { if (next.pointerId === event.pointerId) move(next); }, options);
  window.addEventListener('pointerup', next => {
    if (next.pointerId !== event.pointerId) return;
    stop();
    finish();
  }, options);
  window.addEventListener('pointercancel', cancel, options);
  window.addEventListener('blur', cancel, options);
  window.addEventListener('keydown', key => { if (key.key === 'Escape') cancel(); }, options);
  return { startX: event.clientX, cellWidth: rect.width, left: rect.left };
}

// Walk the fifteen-minute grid so a fast pointer cannot jump over a blocked interval.
function lastLegalPosition(event, state, evaluate) {
  const requested = snap((event.clientX - state.startX) / state.cellWidth * timelineSpan.value);
  const step = Math.sign(requested) * 15;
  const { mode, startMinutes, endMinutes } = state;
  let last = null;
  for (let delta = step; step && Math.abs(delta) <= Math.abs(requested); delta += step) {
    let start = startMinutes;
    let end = endMinutes;
    if (!mode) {
      start = Math.min(startMinutes, startMinutes + delta);
      end = Math.max(startMinutes, startMinutes + delta);
    } else {
      if (mode === 'move' || mode === 'resize-start') start += delta;
      if (mode !== 'resize-start') end += delta;
    }
    let error = '';
    if (start < timelineStartMinutes.value || end > timelineEndMinutes.value) error = '已到营业时间边界';
    else if (end - start < 15) error = '时段最短为 15 分钟';
    const candidate = error ? { error } : evaluate(delta, start, end);
    if (candidate.error) {
      if (state.error !== candidate.error) notify(candidate.error);
      state.error = candidate.error;
      return last;
    }
    last = candidate;
  }
  state.error = '';
  return last;
}
function planConstraint(item) {
  const shift = shiftsFor(item.employee_id, item.date)[0];
  if (!shift) return {};
  const window = constraintWindow(item);
  const start = timeValue(shift.start_time);
  const end = timeValue(shift.end_time);
  if (window.end <= start || window.start >= end) return {};
  const employee = employees.value.find(person => person.id === item.employee_id);
  if (isFlexEmployee(employee)) return { error: '灵工班次须连续两小时' };
  if (window.start > start && window.end < end) return { error: '无法从单侧缩短班次，请先在属性面板调整' };
  const nextStart = window.start <= start ? window.end : start;
  const nextEnd = window.start <= start ? end : window.start;
  if (nextEnd - nextStart < 15) return { error: '班次最短为 15 分钟' };
  if (shift.break_start && (timeValue(shift.break_start) - nextStart < 30 || nextEnd - timeValue(shift.break_end) < 30)) {
    return { error: '休息前后须各保留至少 30 分钟' };
  }
  const preview = { ...shift, start_time: joinDateTime(item.date, nextStart), end_time: joinDateTime(item.date, nextEnd) };
  return { adjustment: { shift, preview } };
}
async function saveConstraintRange(item, adjustment) {
  const body = { employee_id: item.employee_id, date: item.date, start_time: item.start_time, end_time: item.end_time, expectedUpdatedAt:item.updated_at };
  if (adjustment) {
    const { shift, preview } = adjustment;
    body.adjustShift = {
      id: shift.id, expectedUpdatedAt: shift.updated_at, start_time: preview.start_time, end_time: preview.end_time
    };
  }
  try {
    const { adjustedShift, ...saved } = await api('/api/constraints' + (item.id ? '/' + item.id : ''), {
      method: item.id ? 'PATCH' : 'POST', body: JSON.stringify(body)
    });
    if (adjustedShift) replaceShift(adjustedShift);
    if (days.value.includes(saved.date)) {
      const index = constraints.value.findIndex(current => current.id === saved.id);
      if (index >= 0) constraints.value[index] = saved;
      else constraints.value.push(saved);
      if (selectedDate.value === saved.date && constraintMode.value) selectConstraint(saved,true);
    }
    notify(adjustedShift ? '禁排时段与班次已同步调整' : '已保存禁排时段');
  } catch (error) { notify(error.message); }
}
function beginPointer(event, shift, mode = 'move') {
  if (!canEditShift(shift)) return;
  if (mode !== 'move' && isFlexEmployee(employees.value.find(person => person.id === shift.employee_id))) {
    return notify('灵工班次须连续两小时，只能整体移动');
  }
  const pointer = startRosterDrag(event, movePointer, endPointer);
  if (!pointer) return;
  selectShift(shift);
  dragState.value = {
    ...pointer, mode, shift, startMinutes: timeValue(shift.start_time), endMinutes: timeValue(shift.end_time), preview: shift
  };
}
function renderedConstraint(item) {
  const state = breakDragState.value;
  return state?.constraint?.id === item.id && state.preview ? state.preview : item;
}
function beginConstraintPointer(event, item, mode = 'move') {
  if (generating.value) return notify('生成期间当前周只读');
  if (!constraintMode.value || item.reason==='整日禁排') return selectConstraint(item);
  const pointer = startRosterDrag(event, moveConstraintPointer, endConstraintPointer);
  if (!pointer) return;
  breakDragState.value = {
    ...pointer, mode, constraint: item, startMinutes: timeValue(item.start_time), endMinutes: timeValue(item.end_time)
  };
}
function moveConstraintPointer(event) {
  const state = breakDragState.value;
  const item = state.constraint;
  const plan = lastLegalPosition(event, state, (_, start, end) => {
    const preview = { ...item, start_time: joinDateTime(item.date, start), end_time: joinDateTime(item.date, end) };
    return { preview, ...planConstraint(preview) };
  });
  state.preview = plan?.preview;
  dragState.value = plan?.adjustment || null;
}
async function endConstraintPointer() {
  const state = breakDragState.value;
  const adjustment = dragState.value;
  breakDragState.value = null;
  dragState.value = null;
  if (!state || generating.value) return;
  if (!state.preview) return selectConstraint(state.constraint);
  return saveConstraintRange(state.preview, adjustment);
}
function addBreak(shift) {
  if (!canEditShift(shift)) return;
  if (isFlexEmployee(employees.value.find(person => person.id === shift.employee_id))) return notify('灵工须连续工作两小时');
  const start = timeValue(shift.start_time);
  const end = timeValue(shift.end_time);
  if (end - start < 90) return notify('添加 30 分钟休息需至少 90 分钟班次');
  if (!discardChanges()) return;
  const breakStart = Math.min(start + 60, end - 60);
  return saveShiftChange(shift, {
    break_start: joinDateTime(shift.date, breakStart), break_end: joinDateTime(shift.date, breakStart + 30)
  }, '已添加 30 分钟休息');
}
function removeBreak(shift) {
  if (!canEditShift(shift) || !discardChanges()) return;
  return saveShiftChange(shift, { break_start: null, break_end: null }, '休息时段已移除');
}
function beginBreakPointer(event, shift, mode = 'move') {
  if (!canEditShift(shift) || !shift.break_start || !shift.break_end) return;
  const pointer = startRosterDrag(event, moveBreakPointer, endBreakPointer);
  if (!pointer) return;
  selectShift(shift);
  dragState.value = {
    ...pointer, mode, shift, startMinutes: timeValue(shift.break_start), endMinutes: timeValue(shift.break_end), preview: shift
  };
}
function moveBreakPointer(event) {
  const state = dragState.value;
  const shift = state.shift;
  state.preview = lastLegalPosition(event, state, (_, start, end) => {
    if (start - timeValue(shift.start_time) < 30 || timeValue(shift.end_time) - end < 30) {
      return { error: '休息前后须各保留至少 30 分钟' };
    }
    return { ...shift, break_start: joinDateTime(shift.date, start), break_end: joinDateTime(shift.date, end) };
  }) || shift;
}
function endBreakPointer() {
  const { shift, preview } = dragState.value;
  dragState.value = null;
  if (preview === shift || generating.value) return;
  return saveShiftChange(shift, { break_start: preview.break_start, break_end: preview.break_end }, '休息时段已调整');
}
function movePointer(event) {
  const state = dragState.value;
  const shift = state.shift;
  state.preview = lastLegalPosition(event, state, (delta, start, end) => {
    const preview = { ...shift, start_time: joinDateTime(shift.date, start), end_time: joinDateTime(shift.date, end) };
    if (overlapsConstraint(shift.employee_id, shift.date, preview.start_time, preview.end_time)) {
      return { error: '已到禁排缓冲边界' };
    }
    if (shift.break_start) {
      if (state.mode === 'move') {
        preview.break_start = joinDateTime(shift.date, timeValue(shift.break_start) + delta);
        preview.break_end = joinDateTime(shift.date, timeValue(shift.break_end) + delta);
      } else if (timeValue(shift.break_start) - start < 30 || end - timeValue(shift.break_end) < 30) {
        return { error: '休息前后须各保留至少 30 分钟' };
      }
    }
    return preview;
  }) || shift;
}
function endPointer() {
  const { shift, preview } = dragState.value;
  dragState.value = null;
  if (preview === shift || generating.value) return;
  const { start_time, end_time, break_start, break_end } = preview;
  return saveShiftChange(shift, { start_time, end_time, break_start, break_end }, '班次已调整并锁定');
}
function toggleLock(shift) {
  if (generating.value) return notify('生成期间当前周只读');
  if (constraintMode.value) return notify('请先切换到排班模式再调整锁定状态');
  if (!discardChanges()) return;
  return saveShiftChange(shift, { locked: !shift.locked }, shift.locked ? '已解除锁定' : '班次已锁定');
}
async function deleteShift(shift) {
  if (!canEditShift(shift) || !window.confirm('删除 ' + displayShiftTime(shift) + ' 班次？')) return;
  try {
    await api('/api/shifts/' + shift.id, { method: 'DELETE', body: JSON.stringify({ expectedUpdatedAt: shift.updated_at }) });
    shifts.value = shifts.value.filter(item => item.id !== shift.id);
    quarterShifts.value = quarterShifts.value.filter(item => item.id !== shift.id);
    if (selectedShiftId.value === shift.id) clearSelection();
    notify('班次已删除');
  } catch (error) { notify('删除失败：' + error.message); }
}
function addShift(rowEmployee = null, rowDate = null) {
  if (generating.value) return notify('生成期间当前周只读');
  if (constraintMode.value) return notify('禁排模式下请在员工日期格中拖动创建不可排班时段');
  const employee = rowEmployee || employees.value.find(item => item.id === selectedEmployeeId.value) || selectedEmployee.value || employees.value[0];
  if (!employee) return notify('请先选择员工');
  if (!discardChanges()) return;
  const date = rowDate || selectedDate.value;
  const hours = businessHoursForDate(date);
  const open = clockMinutes(hours.opening_time);
  const close = clockMinutes(hours.closing_time);
  const flex = isFlexEmployee(employee);
  if (flex && close - open < 120) return notify('营业时间不足两小时，无法安排灵工');
  const start = Math.max(open, Math.min(9 * 60, close - (flex ? 120 : 15)));
  const end = Math.min(close, start + (flex ? 120 : 480));
  return createEmployeeShift(employee, {
    employee_id: employee.id, date, start_time: joinDateTime(date, start), end_time: joinDateTime(date, end)
  });
}
function openEmployeeEditor(employee) { editingEmployeeId.value = employee.id; employeeDraft.value = { ...employee, target_hours:employee.default_target_hours??employee.target_hours }; showEmployeeModal.value = true; }
function closeEmployeeEditor() { showEmployeeModal.value = false; editingEmployeeId.value = null; employeeDraft.value = { name: '', role: '普通伙伴', employment_type: '兼职', hourly_rate: 22, target_hours: 32, max_hours: 40, quarter_target_hours: 416, min_hours: 0, skill_level: '中级' }; }
function calculateTarget() {
  employeeDraft.value.target_hours=Math.round(100*Number(employeeDraft.value.quarter_target_hours)/quarter.value.length_weeks)/100;
}
async function saveEmployeeForm() {
  if(saving.value) return;
  const draft=employeeDraft.value;
  if(!draft.name.trim()) return notify('请填写员工姓名');
  if(['min_hours','target_hours','max_hours','quarter_target_hours','hourly_rate'].some(k=>draft[k]==='' || draft[k]<0)) return notify('工时和时薪不能留空或小于零');
  if(draft.min_hours>draft.target_hours || draft.target_hours>draft.max_hours) return notify('工时应满足最低 ≤ 目标 ≤ 最高');
  const id=editingEmployeeId.value;
  saving.value=true;
  try {
    await api('/api/employees'+(id?'/'+id:''),{method:id?'PATCH':'POST',body:JSON.stringify({...draft,
      weekStart:weekStart.value,week_target_hours:draft.week_target_hours===''?null:draft.week_target_hours??null})});
    closeEmployeeEditor();
    await load();
    notify(id?'员工资料已更新':'员工已添加');
  } catch(error){notify(error.message);}
  finally{saving.value=false;}
}
async function restoreEmployee(employee) {
  try {
    await api('/api/employees/'+employee.id,{method:'PATCH',body:JSON.stringify({restore:true})});
    await load();
    notify('员工已恢复');
  } catch(error){notify(error.message);}
}
async function updateDemand(demand, field, input) {
  const value=input.value;
  if(value==='' || demandSaving.value) {input.value=demand[field];return notify('请输入有效人数，等待上次保存完成');}
  demandSaving.value=true;
  try {
    const saved=await api('/api/demands/'+demand.id,{method:'PATCH',body:JSON.stringify({[field]:Number(value)})});
    Object.assign(demand,saved);
    loadDemandDraft();
  } catch(error){input.value=demand[field];notify('保存失败，'+error.message);}
  finally{demandSaving.value=false;}
}
function syncHours(field, value) {
  settingsDraft.value[field]=value;
  for(const hours of businessHoursDraft.value) hours[field]=value;
}
function movePriority(index,delta) {
  const rows=priorityOrder.value;
  const [entry]=rows.splice(index,1);
  rows.splice(index+delta,0,entry);
}
async function saveSettings() {
  if (businessHoursDraft.value.some(item => !item.opening_time || !item.closing_time || item.opening_time >= item.closing_time)) return notify('每日营业时间必须有效，且开始时间早于结束时间');
  if (!Number.isInteger(Number(settingsDraft.value.buffer_minutes ?? 30)) || Number(settingsDraft.value.buffer_minutes ?? 30) < 0 || Number(settingsDraft.value.buffer_minutes ?? 30) % 15) return notify('禁排缓冲必须为非负15分钟倍数');
  if(saving.value) return;
  saving.value=true;
  try {
    await api('/api/settings',{method:'PATCH',body:JSON.stringify({...settingsDraft.value,
      priority_order:priorityOrder.value,business_hours:businessHoursDraft.value})});
    await load();
    notify('门店设置已保存');
  } catch(error){notify('设置未保存，'+error.message);}
  finally{saving.value=false;}
}
let activeGeneration=null;
async function openGenerationCheck() {
  if(generating.value || busy.value || saving.value) return;
  if(hasConstraintChanges.value) return notify('请先保存或放弃当前禁排修改');
  const week=weekStart.value;
  try {
    const report=await api('/api/preflight?week='+week);
    if(weekStart.value!==week || view.value!=='schedule') return;
    preflight.value=report;
    showPreflight.value=true;
  } catch(error){notify('生成前检查失败，'+error.message);}
}
async function pollGeneration(job) {
  if(activeGeneration!==job) return;
  try {
    const status=await api('/api/generate/status?week='+job.week);
    if(!status.running || activeGeneration!==job) return;
    generationStage.value=status.stage || '求解中';
    generationElapsed.value=Number(status.elapsedMs || 0);
    generationRunId.value=status.runId;
    if(job.cancelRequested && !job.cancelling) await sendCancel(job);
  } catch(error) { if(job.cancelRequested) notify('正在重试取消，'+error.message); }
}
async function sendCancel(job) {
  if(!generationRunId.value || activeGeneration!==job) return;
  job.cancelling=true;
  try {
    await api('/api/generate/cancel',{method:'POST',body:JSON.stringify({weekStart:job.week,runId:generationRunId.value})});
    if(activeGeneration===job) notify('已请求取消，正在恢复原班表');
  } catch(error) {
    job.cancelling=false;
    if(activeGeneration===job) notify('取消失败，'+error.message);
  }
}
async function cancelGeneration() {
  const job=activeGeneration;
  if (!job || job.cancelling) return;
  job.cancelRequested=true;
  generationStage.value='正在取消';
  if(generationRunId.value) await sendCancel(job);
  else await pollGeneration(job);
}
async function confirmGeneration(discard=false) {
  const week=preflight.value?.weekStart;
  if(saving.value || generating.value || !week || preflight.value.status==='error') return;
  if(week!==weekStart.value) {showPreflight.value=false;return notify('排班周已变化，请重新检查');}
  if(hasShiftDraftChanges.value && !discard) return;
  if(discard) clearShiftDraft();
  const job={week,cancelRequested:false,cancelling:false};
  activeGeneration=job;
  generationRunId.value=null;
  generationResult.value=null;
  aiGapAnalysis.value='';
  generating.value=true;
  showPreflight.value=false;
  generationStage.value='正在保存输入快照';
  generationElapsed.value=0;
  clearInterval(generationPoller);
  generationPoller=setInterval(()=>pollGeneration(job),500);
  try {
    const result=await api('/api/generate',{method:'POST',body:JSON.stringify({weekStart:week})});
    generationRunId.value=result.runId;
    generationResult.value={...result,week};
    if(result.committed) {
      clearSelection();
      await load();
      notify(result.gaps?.length?'已生成班表，仍有需求缺口':'已生成整周班表');
    } else notify(result.message || '生成未提交，原班表保持不变');
  } catch (error) {
    generationResult.value={error:error.message,week,committed:false};
    notify(error.message);
  } finally {
    if(!generationResult.value?.committed) await load();
    activeGeneration=null;
    generating.value=false;
    generationStage.value='';
    clearInterval(generationPoller);
  }
}
async function restoreLocalSnapshot() {
  const result=generationResult.value;
  if(!result?.committed || !result.runId || saving.value) return;
  saving.value=true;
  try {
    await api('/api/generate/restore',{method:'POST',body:JSON.stringify({weekStart:result.week,runId:result.runId})});
    clearSelection();
    if(await load()) notify('已恢复生成前班表');
  } catch(error){
    await load();
    notify('未恢复，'+error.message);
  } finally {
    saving.value=false;
    generationResult.value=null;
  }
}
function resetDemandInteraction() {
  cancelDemandPointer();
  curves.releaseKeys();
}
function onVisibilityChange() {
  if (document.hidden) resetDemandInteraction();
}
watch(chartVisible, visible => { if (!visible) resetDemandInteraction(); });
watch([view, viewMode, selectedDate, demandVisualDate, demandRoleFilter], () => {
  cancelDemandPointer();
  demandSelection.value = { date: '', role: '', start: null, end: null };
  demandDraft.value = null;
});
onMounted(() => {
  try { const saved = JSON.parse(localStorage.getItem('auto-schedule-shortcuts') || '{}'); shortcutDraft.value = { ...shortcutDefaults, ...saved }; } catch {}
  load();
  window.addEventListener('beforeunload',preventDraftLoss);
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('keyup', curves.release);
  window.addEventListener('blur', resetDemandInteraction);
  document.addEventListener('visibilitychange', onVisibilityChange);
});
onUnmounted(() => {
  clearInterval(generationPoller);
  resetDemandInteraction();
  window.removeEventListener('beforeunload',preventDraftLoss);
  window.removeEventListener('keydown', handleKeydown);
  window.removeEventListener('keyup', curves.release);
  window.removeEventListener('blur', resetDemandInteraction);
  document.removeEventListener('visibilitychange', onVisibilityChange);
});
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar">
      <div class="brand"><div class="brand-mark">⌁</div><div><strong>排班工作台</strong><span>{{ store.name }}</span></div></div>
      <div class="sidebar-label">工作区</div>
      <nav class="nav-list">
        <button :class="['nav-item', { active: view === 'dashboard' }]" @click="changeView('dashboard')"><span>⌂</span>总览</button>
        <button :class="['nav-item', { active: view === 'schedule' }]" @click="changeView('schedule')"><span>▦</span>周排班</button>
        <button :class="['nav-item', { active: view === 'employees' }]" @click="changeView('employees')"><span>♙</span>员工管理</button>
        <button :class="['nav-item', { active: view === 'requirements' }]" @click="changeView('requirements')"><span>⌁</span>岗位需求</button>
        <button :class="['nav-item', { active: view === 'templates' }]" @click="changeView('templates')"><span>◫</span>班次模板</button>
        <button :class="['nav-item', { active: view === 'quarter' }]" @click="changeView('quarter')"><span>▥</span>季度统计</button>
      </nav>
      <div class="sidebar-label">设置</div>
      <nav class="nav-list"><button :class="['nav-item', { active: view === 'settings' }]" @click="changeView('settings')"><span>⚙</span>门店设置</button></nav>
      <div class="sidebar-bottom"><div class="connection-dot"></div><div><strong>本地工作区</strong><span>{{ loadError ? '连接异常' : loaded ? '数据库已连接' : '正在连接' }}</span></div></div>
    </aside>

    <main class="main-content">
      <header class="topbar"><div class="breadcrumbs"><span>{{ store.name }}</span><i>/</i><strong>{{ view === 'schedule' ? '周排班' : view === 'employees' ? '员工管理' : view === 'requirements' ? '岗位需求' : view === 'settings' ? '门店设置' : view === 'quarter' ? '季度统计' : view === 'templates' ? '班次模板' : '总览' }}</strong></div><div class="topbar-actions"><span class="save-state">{{ loadError ? "载入失败" : saving || demandSaving ? "保存中…" : hasShiftDraftChanges || hasConstraintChanges ? "有未保存的修改" : "本地工作区" }}</span><button class="avatar" title="打开门店设置" @click="changeView('settings')">店</button></div></header>
      <div v-if="loadError" class="load-error" role="alert">{{ loadError }} <button class="secondary-button" @click="jumpToDate(retryWeek)">重试</button></div>
      <div v-if="busy && !loaded" class="loading"><div class="spinner"></div>正在载入本地数据</div>
      <section v-else-if="needsSetup" class="panel form-panel initial-setup">
        <h1>开始使用排班工作台</h1><p>可以从空门店开始录入，或使用 11 名示例员工熟悉排班流程。</p>
        <div class="modal-actions"><button class="secondary-button" :disabled="saving" @click="initialize('demo')">使用演示数据</button>
          <button class="primary-button" :disabled="saving" @click="initialize('empty')">从空门店开始</button></div>
      </section>
      <template v-else-if="loaded">
        <section v-if="view === 'dashboard'" class="page-section"><div class="page-heading"><div><p class="eyebrow">门店概览</p><h1>今天的排班准备得怎么样？</h1><p class="subtle">查看本周班表、人员工时和仍需关注的需求。</p></div><button class="primary-button" @click="view = 'schedule'">查看周排班 <span>→</span></button></div><div class="metric-grid"><div class="metric-card"><span>本周班次</span><strong>{{ shifts.length }}</strong><small>已锁定 {{ lockedCount }} 个</small></div><div class="metric-card"><span>排班工时</span><strong>{{ totalHours.toFixed(1) }}h</strong><small>覆盖 {{ new Set(shifts.map(s=>s.employee_id)).size }} 位员工</small></div><div class="metric-card"><span>预计人工成本</span><strong>¥{{ totalCost.toFixed(0) }}</strong><small>按当前时薪估算</small></div><div class="metric-card warning"><span>最低需求缺口</span><strong>{{ days.reduce((n,d)=>n+demandGapCount(d),0) }}</strong><small>按 15 分钟累计缺口人次</small></div></div><div class="dashboard-grid"><div class="panel"><div class="panel-header"><div><h2>本周排班</h2><p>快速查看员工班次分布</p></div><button class="text-button" @click="view = 'schedule'">打开排班 →</button></div><div class="mini-roster"><div v-for="employee in employeeHours.slice(0, 5)" :key="employee.id" class="mini-roster-row"><div class="employee-badge" :style="{ background: roleBackgrounds[employee.role], color: roleColor(employee.role) }">{{ initials(employee.name) }}</div><div class="mini-roster-info"><strong>{{ employee.name }}</strong><span>{{ employee.role }}</span></div><div class="mini-roster-bar"><div :style="{ width: `${Math.min(100, employee.hours / Math.max(employee.target_hours, 1) * 100)}%`, background: roleColor(employee.role) }"></div></div><b>{{ employee.hours.toFixed(1) }}h</b></div></div></div><div class="panel"><div class="panel-header"><div><h2>排班提醒</h2><p>需要经理确认的事项</p></div></div><div class="notice-list"><div class="notice"><span class="notice-icon amber">!</span><div><strong>{{ generated ? '本周已有自动排班记录' : '本周暂无已提交的排班结果' }}</strong><p>当前 {{ shifts.length }} 个班次，{{ conflictItems.length }} 项冲突或缺口。</p></div></div><div class="notice"><span class="notice-icon blue">↗</span><div><strong>已保留 {{ lockedCount }} 个班次</strong><p>重新生成时将保留经理锁定的班次。</p></div></div></div></div></div></section>

        <section v-else-if="view === 'schedule'" class="page-section schedule-page"><div class="page-heading schedule-heading"><div><p class="eyebrow">排班工作区</p><h1>周排班</h1><p class="subtle">周视图可同日换班，日视图可调整时间。锁定状态只影响自动生成，手动调整仍可继续。</p></div><div class="heading-actions">
            <details v-if="generationRuns.length" class="run-list"><summary>生成记录</summary>
              <p v-for="run in generationRuns" :key="run.id">{{ new Date(run.created).toLocaleString() }} · {{ ({committed:'已提交',cancelled:'已取消',failed:'失败',restored:'已恢复',infeasible:'不可行',running:'生成中'})[run.status] || run.status }} · {{ run.elapsed_ms ?? 0 }} ms · {{ run.rules_version || '旧版本' }}</p>
            </details></div></div><div class="metric-grid compact"><div class="metric-card"><span>排班工时</span><strong>{{ totalHours.toFixed(1) }}h</strong><small>目标工时的人工编辑结果</small></div><div class="metric-card"><span>员工人数</span><strong>{{ employees.length }}</strong><small>本周已安排 {{ new Set(shifts.map(item => item.employee_id)).size }} 人</small></div><div class="metric-card"><span>锁定班次</span><strong>{{ lockedCount }}</strong><small>重新生成时保留</small></div><div class="metric-card"><span>预计人工成本</span><strong>¥{{ totalCost.toFixed(0) }}</strong><small>按当前时薪和已排班工时计算</small></div></div><div class="schedule-toolbar"><div class="week-controls"><button class="icon-button" @click="cycleWeek(-1)">‹</button><button class="date-button" @click="jumpToDate(monday(new Date()))">本周</button><button class="icon-button" @click="cycleWeek(1)">›</button><strong>{{ dateLabel(weekStart) }} — {{ dateLabel(days[6]) }}</strong><label v-if="viewMode === 'day'" class="date-jump">跳转到 <input :value="selectedDate" type="date" @change="jumpToDate($event.target.value)" /></label></div><div class="view-switch"><button :class="{ selected: viewMode === 'week' }" @click="viewMode = 'week'">周视图</button><button :class="{ selected: viewMode === 'day' }" @click="viewMode = 'day'">日视图</button></div></div><div class="weekday-switcher"><button v-for="day in days" :key="day" :class="{ selected: day === selectedDate }" @click="selectDay(day)">{{ weekday(day) }}<small>{{ dateLabel(day) }}</small></button></div><div v-if="!employees.length" class="load-error">还没有在职员工。<button class="secondary-button" @click="changeView('employees')">添加员工</button></div>
          <div v-else-if="!shifts.length" class="subtle">本周暂无班次，可生成班表或在日视图手动安排。</div>
          <div class="schedule-layout"><div class="schedule-card"><div class="schedule-scroll"><div :class="['schedule-grid', { 'day-mode': viewMode === 'day' }]" :style="{ '--visible-days': visibleDays.length }"><div class="grid-corner">员工 / 班次</div><button v-for="day in visibleDays" :key="day" class="day-header" :class="{ selected: day === selectedDate, 'has-axis': viewMode === 'day' }" @click="selectDay(day)"><template v-if="viewMode === 'week'"><span>{{ weekday(day) }}</span><strong>{{ dateLabel(day) }}</strong><small>{{ demandFor(day).length ? `需求 ${demandFor(day)[0].target}–${demandFor(day)[0].maximum}${demandGapCount(day) ? ` · 缺 ${demandGapCount(day)}` : ''}` : '暂无需求' }}</small></template><div v-if="viewMode === 'day'" class="timeline-axis"><span v-for="(label, index) in timelineLabels" :key="label" :class="{ 'axis-near-end': timelineEndMinutes % 60 !== 0 && index === timelineLabels.length - 2, 'axis-end': index === timelineLabels.length - 1 }" :style="{ left: `${timelineX(label, 100)}%` }">{{ label }}</span></div></button><template v-if="viewMode === 'day'"><div class="grid-corner demand-corner"><strong>岗位需求</strong><select v-model="demandRoleFilter" @click.stop><option value="所有伙伴">所有伙伴</option><option value="全部岗位">全部岗位</option><option v-for="role in demandRoles.filter(role => role !== '所有伙伴' && role !== '全部岗位')" :key="role">{{ role }}</option></select><DemandSeries compact :selected="demandAdjustFields" @toggle="curves.toggle" @clear="curves.clear" /></div><div v-for="day in visibleDays" :key="`demand-${day}`" :class="['day-demand-cell', { 'has-gap': demandGapCount(day) > 0 }]"><svg viewBox="0 0 1000 90" preserveAspectRatio="none"><rect v-for="gapPoint in demandPointsForFilter(day, demandRoleFilter)" :key="`gap-${gapPoint.id}`" :x="timelineX(gapPoint.start_time)" :width="Math.max(1,timelineX(gapPoint.end_time)-timelineX(gapPoint.start_time))" height="90" :class="['demand-gap-region', { 'active': demandHasGap(gapPoint) }]" /><path :d="demandPath('minimum', demandPointsForFilter(day, demandRoleFilter), 1000, 90)" fill="none" stroke="#98a1b0" stroke-width="2" stroke-linejoin="miter" /><path :d="demandPath('maximum', demandPointsForFilter(day, demandRoleFilter), 1000, 90)" fill="none" stroke="#e0a24d" stroke-width="2" stroke-linejoin="miter" /><path :d="demandPath('target', demandPointsForFilter(day, demandRoleFilter), 1000, 90)" fill="none" stroke="#6159dc" stroke-width="3" stroke-linejoin="miter" /><path :d="demandPath('actual', demandPointsForFilter(day, demandRoleFilter).map(point => ({ ...point, actual: demandActual(point) })), 1000, 90)" fill="none" stroke="#10a875" stroke-width="2" stroke-dasharray="5 3" stroke-linejoin="miter" /><rect v-for="(point, pointIndex) in demandPointsForFilter(day, demandRoleFilter)" :key="point.id" :x="demandPointXFor(pointIndex, demandPointsForFilter(day, demandRoleFilter))" :width="Math.max(1, demandPointEndX(pointIndex, demandPointsForFilter(day, demandRoleFilter)) - demandPointXFor(pointIndex, demandPointsForFilter(day, demandRoleFilter)))" height="90" class="demand-hit-area" :class="{ 'range-only': !demandAdjustFields.length }" @pointerdown="beginDemandPointer($event, point, pointIndex)" /></svg><div class="day-demand-selection" :style="dayDemandSelectionStyle(day)"><strong>{{ selectedDemandRangeLabel }}</strong></div></div></template><template v-for="employee in employees" :key="employee.id"><div class="employee-row-label" :class="{ selected: employee.id === selectedEmployeeId }" :style="{ height: `${employeeRowHeight(employee.id)}px` }" @click="selectEmployee(employee)"><button class="employee-toggle" :class="{ disabled: viewMode === 'week' ? days.every(day => employeeDisabled(employee.id, day)) : employeeDisabled(employee.id, selectedDate) }" :title="viewMode === 'week' ? '切换整周排班' : '切换当天排班'" @click.stop="toggleEmployeeAvailability(employee)"><i></i></button><span class="employee-badge" :style="{ background: roleBackgrounds[employee.role], color: roleColor(employee.role) }">{{ initials(employee.name) }}</span><span><strong>{{ employee.name }}</strong><small>{{ employee.role }} · {{ (employeeHours.find(item => item.id === employee.id)?.hours || 0).toFixed(1) }}h</small></span></div><div v-for="day in visibleDays" :key="`${employee.id}-${day}`" class="day-cell" :class="{ 'drop-target': weekDropTarget && weekDropTarget.employeeId === employee.id && weekDropTarget.date === day }" :style="{ height: `${employeeRowHeight(employee.id)}px` }" @dblclick="viewMode === 'day' && addShift(employee, day)" @dragover.prevent @dragenter.prevent="setWeekDropTarget(employee, day)" @dragleave="clearWeekDropTarget" @drop.prevent="dropWeekShift(employee, day)" @pointerdown="viewMode === 'day' && beginCreatePointer($event, employee, day)"><div class="hour-lines"><i v-for="line in 6" :key="line" :style="{ left: `${line * 16.66}%` }"></i></div><template v-if="viewMode === 'day'">
                <ConstraintBar v-for="(constraint, constraintIndex) in constraintsFor(employee.id, day)" :key="constraint.id"
                  :item="renderedConstraint(constraint)" :employee="employee.name" :role="employee.role"
                  :selected="constraintDraft?.id === constraint.id || breakDragState?.constraint?.id === constraint.id"
                  :editable="constraintMode && constraint.reason!=='整日禁排'"
                  :window-label="windowLabel(renderedConstraint(constraint))"
                  :style="[constraintStyle(renderedConstraint(constraint),constraintIndex,constraintsFor(employee.id,day).map(renderedConstraint)), {'--constraint-color': roleColor(employee.role), '--constraint-background': roleBackgrounds[employee.role]}]"
                  @select="selectConstraint(constraint)" @begin="(event,mode)=>beginConstraintPointer(event,constraint,mode)" />
                <template v-if="createPreview && createPreview.employeeId===employee.id && createPreview.date===day">
                  <ConstraintBar v-if="createPreview.type==='constraint'" preview :item="createPreview.item" :employee="employee.name" :role="employee.role"
                    :window-label="windowLabel(createPreview.item)" :style="[constraintStyle(createPreview.item), {'--constraint-color': roleColor(employee.role), '--constraint-background': roleBackgrounds[employee.role]}]" />
                  <div v-else class="shift-card preview-shift" :style="shiftStyle({...createPreview.item,role:employee.role})">
                    <div class="shift-color"></div><span class="preview-label">{{createPreview.label}}</span>
                  </div>
                </template>
              </template><div v-for="(shift, shiftIndex) in shiftsFor(employee.id, day)" :key="shift.id" class="shift-card" :class="{ selected: shift.id === selectedShiftId, locked: shift.locked, 'week-dragging': weekDragShift && weekDragShift.id === shift.id }" :style="shiftStyle(renderedShift(shift), shiftIndex)" draggable="true" @click.stop="selectShift(shift)" @dragstart="beginWeekShiftDrag($event, shift)" @dragend="weekDragShift = null; weekDropTarget = null" @pointerdown.stop="viewMode === 'day' && beginPointer($event, shift)"><button v-if="viewMode === 'day'" class="resize-start-handle" title="调整开始时间" @pointerdown.stop="beginPointer($event, shift, 'resize-start')"></button><div class="shift-color"></div><div class="shift-content"><strong>{{ timeLabel(renderedShift(shift).start_time) }}–{{ timeLabel(renderedShift(shift).end_time) }}</strong><span>{{ shift.role }} <em>{{ lockGlyph(shift) }}</em></span></div><div v-if="viewMode === 'day' && renderedShift(shift) && renderedShift(shift).break_start" class="break-bar" :style="shiftBreakStyle(renderedShift(shift))" @pointerdown.stop="beginBreakPointer($event, shift)"><button class="break-handle start" @pointerdown.stop="beginBreakPointer($event, shift, 'resize-start')"></button><span>休息</span><button class="break-handle end" @pointerdown.stop="beginBreakPointer($event, shift, 'resize-end')"></button></div><button v-if="viewMode === 'day'" class="resize-handle" title="调整结束时间" @pointerdown.stop="beginPointer($event, shift, 'resize')"></button></div></div></template></div></div></div><aside ref="detailPanel" class="detail-panel"><div class="detail-panel-toolbar"><label class="constraint-toggle"><span>编辑模式</span><button :class="{ enabled: constraintMode }" @click="constraintMode = !constraintMode"><i></i>{{ constraintMode ? '禁排' : '排班' }}</button></label><div class="detail-toolbar-actions"><button class="primary-button" :disabled="generating" @click="openGenerationCheck">{{ generating ? '生成中…' : '生成班表' }}</button></div></div><div v-if="selectedShift" class="detail-content"><div class="detail-heading"><div><span class="detail-kicker">班次属性</span><h3>{{ selectedShift.role }}</h3><p>{{ selectedEmployee?.name }}</p></div><button class="close-button" @click="discardChanges() && clearSelection()">×</button></div><fieldset class="property-form" v-if="shiftDraft && shiftDraft.id===selectedShift.id" :disabled="saving || constraintMode"><label>员工<select v-model="shiftDraft.employee_id"><option v-for="employee in employees" :key="employee.id" :value="employee.id">{{ employee.name }}</option></select></label><label>岗位<select v-model="shiftDraft.role"><option v-for="role in roles" :key="role">{{ role }}</option></select></label><label>日期<input v-model="shiftDraft.date" type="date" /></label><div class="detail-time-group"><span>工作时间</span><div class="detail-time-pair"><input v-model="shiftDraft.start_time" type="time" step="900" aria-label="工作开始时间" /><b>—</b><input v-model="shiftDraft.end_time" type="time" step="900" aria-label="工作结束时间" /></div></div><div class="detail-time-group"><span>休息时间</span><div class="detail-time-pair"><input v-model="shiftDraft.break_start" type="time" step="900" placeholder="无" aria-label="休息开始时间" /><b>—</b><input v-model="shiftDraft.break_end" type="time" step="900" placeholder="无" aria-label="休息结束时间" /></div></div><div class="detail-edit-note">保存后按服务端规则校验。锁定状态只影响自动生成，手动调整仍可继续。</div><button class="primary-button full" @click="applyShiftDraft">应用班次修改</button>
          <button v-if="hasShiftDraftChanges" class="secondary-button" @click="clearShiftDraft">撤销草稿</button></fieldset><div v-if="selectedShiftConstraints.length" class="detail-block conflict-block"><label>禁排冲突</label><div v-for="item in selectedShiftConstraints" :key="item.id"><strong>{{ timeLabel(item.start_time) }}–{{ timeLabel(item.end_time) }}</strong><small>含缓冲窗口 {{ minutesToTime(constraintWindow(item).start) }}–{{ minutesToTime(constraintWindow(item).end) }} · {{ item.reason }}</small></div></div><div class="detail-block"><label>状态</label><span :class="['status-pill', selectedShift.locked ? 'green' : 'gray']">{{ selectedShift.locked ? '已锁定 · 生成时保留' : '可重排' }}</span></div><div class="detail-actions"><button class="secondary-button full" :disabled="constraintMode || saving" @click="selectedShift.break_start ? removeBreak(selectedShift) : addBreak(selectedShift)">{{ selectedShift.break_start ? '移除休息' : '＋ 添加休息' }}</button><button class="secondary-button full" @click="toggleLock(selectedShift)">{{ selectedShift.locked ? '解除锁定' : '锁定班次' }}</button><button class="danger-button full" :disabled="constraintMode || saving" @click="deleteShift(selectedShift)">删除班次</button></div></div><div v-else-if="constraintDraft" class="detail-content constraint-details">
            <div class="detail-heading">
              <div><span class="detail-kicker">禁排属性</span><h3>{{selectedEmployee?.name}}</h3>
                <p>{{constraintDraft.date}} · {{weekday(constraintDraft.date)}}</p></div>
              <button class="close-button" aria-label="关闭禁排属性" @click="closeConstraint">×</button>
            </div>
            <form class="property-form" novalidate @submit.prevent="commitConstraint()">
              <div class="constraint-times">
                <label>开始<input type="time" step="900" required v-model="constraintDraft.start_time"></label>
                <label>结束<input type="time" step="900" required v-model="constraintDraft.end_time"></label>
              </div>
              <label>原因<input v-model.trim="constraintDraft.reason" placeholder="请假或其他原因"></label>
              <div class="buffer-info"><span>含缓冲时段</span><strong>{{draftWindow || '时间无效'}}</strong>
                <small>前后各 {{store.buffer_minutes}} 分钟，限营业时间内</small></div>
              <button type="submit" class="primary-button full" :disabled="saving || !hasConstraintChanges">应用禁排修改</button>
              <button type="button" v-if="hasConstraintChanges && constraintOriginal" class="secondary-button full" @click="selectConstraint(constraintOriginal,true)">撤销修改</button>
              <button type="button" class="danger-button full" :disabled="saving" @click="commitConstraint(true)">删除禁排</button>
            </form>
          </div><div v-else-if="selectedDemandPoints.length" class="detail-content"><div class="detail-heading"><div><span class="detail-kicker">需求选区</span><h3>{{ demandSelection.role }}</h3><p>{{ selectedDemandPoints[0].start_time }}–{{ selectedDemandPoints[selectedDemandPoints.length - 1].end_time }}</p></div></div><div class="selection-stats"><span>实际 {{ selectedDemandActual }}</span><span>缺口 {{ selectedDemandGap }}</span></div><div class="property-form" v-if="editableDemand">
            <label v-for="field in demandAdjustFields" :key="field">{{ demandLabels[field] }}<input type="number" min="0" placeholder="多种数值，留空不改" v-model.number="demandDraft[field]"></label>
            <small v-if="!demandAdjustFields.length">选择要调整的需求曲线后输入人数。</small>
          </div><small v-else>这是各具体岗位之和，请切换到单个岗位后修改。</small>
          <button class="primary-button full" :disabled="!editableDemand || !demandAdjustFields.length || demandSaving" @click="applyDemandDraft">应用需求修改</button></div><div v-else-if="selectedEmployee" class="detail-content">
          <div class="detail-heading"><h3>{{selectedEmployee.name}} · {{selectedEmployee.role}}</h3><button class="close-button" @click="clearSelection">×</button></div>
          <p>{{selectedEmployee.employment_type}} · {{selectedEmployee.skill_level}} · ¥{{selectedEmployee.hourly_rate}} / 小时</p>
          <p>本周 {{ employeeHours.find(e=>e.id===selectedEmployee.id)?.hours.toFixed(1) }} h · 目标 {{selectedEmployee.target_hours}} h</p>
          <p>最低 {{selectedEmployee.min_hours}} h · 最高 {{selectedEmployee.max_hours}} h</p>
          <p>季度目标 {{selectedEmployee.quarter_target_hours}} h</p>
          <div class="detail-actions"><button class="secondary-button" @click="openEmployeeEditor(selectedEmployee)">编辑员工</button>
          <button class="secondary-button" @click="addShift(selectedEmployee,selectedDate)">新增当日班次</button>
          <button class="text-button" v-for="c in constraints.filter(c=>c.employee_id===selectedEmployee.id)" :key="c.id" @click="selectConstraint(c)">{{c.date}} {{timeLabel(c.start_time)}}–{{timeLabel(c.end_time)}} · {{c.reason}}</button></div></div>
          <div v-else-if="showDateDetails" class="detail-content">
          <h3>{{selectedDate}}</h3><p>当日 {{daySummary.count}} 班 · {{daySummary.hours.toFixed(1)}} h · ¥{{daySummary.cost.toFixed(0)}}</p>
          <p>最低需求缺 {{demandGapCount(selectedDate)}} 人次</p>
          <p v-if="demandRoleFilter==='全部岗位'">当前显示具体岗位合计，请选择单个岗位调整。</p>
          </div><div v-else class="detail-content detail-empty"><span class="empty-icon">⌁</span><h3>选择班次或需求区间</h3><p>可通过属性面板完成精确编辑，冲突会显示在下方。</p></div><div class="conflict-panel"><div class="conflict-panel-head"><div><strong>冲突与缺口</strong><small>{{ conflictItems.length ? `${conflictItems.length} 项待处理` : '当前没有冲突' }}</small></div><select v-model="conflictFilter"><option value="all">全部</option><option value="禁排重叠">禁排重叠</option><option value="最低需求缺口">最低需求缺口</option><option value="最高工时超限">最高工时超限</option></select></div><button v-for="item in filteredConflicts" :key="item.key" class="conflict-row" @click="locateConflict(item)"><span class="status-pill red">{{ item.type }}</span><span><strong>{{ item.date }} · {{ item.employee }}</strong><small>{{ item.detail }}</small></span></button><p v-if="!filteredConflicts.length" class="empty-conflicts">没有需要处理的冲突。</p></div></aside></div></section>

        <section v-else-if="view === 'quarter'" class="page-section"><div class="page-heading"><div><p class="eyebrow">周期分析</p><h1>季度统计</h1><p class="subtle">统计范围为 {{ dateLabel(quarter.start_date) }} 至 {{ dateLabel(quarter.end_date) }}，周期 {{ quarter.length_weeks }} 周。</p></div><button class="secondary-button" @click="view = 'settings'">调整季度设置</button></div><div class="metric-grid"><div class="metric-card"><span>季度排班工时</span><strong>{{ quarterTotalHours.toFixed(1) }}h</strong><small>所有员工实际排班工时</small></div><div class="metric-card"><span>季度目标工时</span><strong>{{ quarterTargetHours.toFixed(1) }}h</strong><small>员工季度目标合计</small></div><div class="metric-card"><span>整体完成率</span><strong>{{ quarterAverageProgress.toFixed(1) }}%</strong><small>按季度目标计算</small></div><div class="metric-card"><span>预计人工成本</span><strong>¥{{ quarterTotalCost.toFixed(0) }}</strong><small>按当前时薪估算</small></div></div><div class="panel quarter-panel"><div class="panel-header"><div><h2>员工季度工时</h2><p>实际工时会随班次编辑实时更新，季度目标在员工资料中设置。</p></div></div><div class="quarter-list"><div v-for="employee in quarterStats" :key="employee.id" class="quarter-row"><div class="table-person"><span class="employee-badge" :style="{ background: roleBackgrounds[employee.role], color: roleColor(employee.role) }">{{ initials(employee.name) }}</span><span><strong>{{ employee.name }}</strong><small>{{ employee.role }}</small></span></div><div class="quarter-progress"><div class="quarter-progress-label"><span>{{ employee.hours.toFixed(1) }}h / {{ employee.target.toFixed(1) }}h</span><b>{{ employee.progress.toFixed(1) }}%</b></div><div class="quarter-progress-track"><i :style="{ width: `${employee.progress}%`, background: roleColor(employee.role) }"></i></div></div><strong class="quarter-cost">¥{{ employee.cost.toFixed(0) }}</strong></div></div></div></section>

        <section v-else-if="view === 'employees'" class="page-section"><div class="page-heading"><div><p class="eyebrow">人员资料</p><h1>员工管理</h1><p class="subtle">维护岗位、用工类型、时薪和本周工时目标。</p></div><button class="primary-button" @click="closeEmployeeEditor(); calculateTarget(); showEmployeeModal = true">＋ 添加员工</button></div><details v-if="archivedEmployees.length" class="panel archive-list">
          <summary>已移除员工 · {{archivedEmployees.length}}</summary>
          <p v-for="person in archivedEmployees" :key="person.id">{{person.name}} · {{person.role}} <button class="text-button" @click="restoreEmployee(person)">恢复员工</button></p>
          </details><div class="panel table-panel"><div class="table-toolbar"><label class="search-field"><span>⌕</span><input v-model="employeeSearch" placeholder="搜索员工姓名" aria-label="搜索员工姓名" /></label><span>{{ visibleEmployees.length }} / {{ employees.length }} 位员工</span></div><table><thead><tr><th>员工</th><th>岗位</th><th>用工类型</th><th>周目标</th><th>季度目标</th><th>本周排班</th><th>状态</th><th>操作</th></tr></thead><tbody><tr v-for="employee in visibleEmployees" :key="employee.id"><td><div class="table-person"><span class="employee-badge" :style="{ background: roleBackgrounds[employee.role], color: roleColor(employee.role) }">{{ initials(employee.name) }}</span><strong>{{ employee.name }}</strong></div></td><td><span class="role-tag" :style="{ color: roleColor(employee.role), background: roleBackgrounds[employee.role] }">{{ employee.role }}</span></td><td>{{ employee.employment_type }}</td><td>{{ employee.target_hours }}h / {{ employee.max_hours }}h</td><td>{{ employee.quarter_target_hours }}h</td><td><div class="hours-cell"><span>{{ employee.hours.toFixed(1) }}h</span><div><i :style="{ width: `${Math.min(100, employee.hours / Math.max(employee.target_hours, 1) * 100)}%`, background: roleColor(employee.role) }"></i></div></div></td><td><span class="status-pill green">可排班</span></td><td><div class="row-actions"><button class="row-action" @click="openEmployeeEditor(employee)">编辑</button><button class="row-action" @click="openEmployeeShifts(employee)">班次</button><button class="row-action danger-text" @click="deactivateEmployee(employee)">移除</button></div></td></tr></tbody></table></div></section>

                <section v-else-if="view === 'requirements'" class="page-section"><DemandImport :week-start="weekStart" @imported="load" />
          <WeekTemplates :week-start="weekStart" :hours="businessHours" :demands="demands" @refresh="load" /><div class="page-heading"><div><p class="eyebrow">人力需求</p><h1>岗位需求</h1><p class="subtle">选择一天和一段时间，拖动需求折线快速调整人数。</p></div></div><div class="weekday-switcher requirements-week-switcher"><button class="icon-button" @click="cycleDemandDay(-1)">‹</button><button v-for="day in days" :key="day" :class="{ selected: day === demandVisualDate }" @click="selectDemandDay(day)">{{ weekday(day) }}<small>{{ dateLabel(day) }}</small></button><button class="icon-button" @click="cycleDemandDay(1)">›</button></div><div class="panel demand-visual-panel"><div class="demand-visual-toolbar"><div><strong>日需求折线图</strong><small>横线和竖线组成 15 分钟阶梯，拖动选中区间上下调整需求</small></div><div class="demand-filters"><input :value="demandVisualDate" type="date" @change="jumpToDate($event.target.value)" /><select v-model="demandRoleFilter"><option v-for="role in demandRoles" :key="role">{{ role }}</option></select></div></div><div class="demand-role-switcher"><button v-for="role in demandRoles" :key="role" :class="{ selected: role === demandRoleFilter }" @click="demandRoleFilter = role">{{ role }}</button></div><DemandSeries :selected="demandAdjustFields" @toggle="curves.toggle" @clear="curves.clear" /><p v-if="demandRoleFilter==='全部岗位'" class="subtle">此处只汇总具体岗位的需求。选择单一岗位可修改，门店总量请看「所有伙伴」。</p>
          <p v-if="!demandChartPoints.length" class="subtle">当天没有该范围的需求，可通过周需求模板或需求导入添加。</p>
          <div class="demand-chart-wrap"><svg class="demand-chart" viewBox="0 0 1000 180" preserveAspectRatio="none"><line v-for="level in 6" :key="`h-${level}`" x1="0" :y1="demandPointY(level)" x2="1000" :y2="demandPointY(level)" class="demand-grid-line" /><line v-for="(label, index) in timelineLabels" :key="`v-${label}`" :x1="timelineX(label, 1000)" y1="0" :x2="timelineX(label, 1000)" y2="180" class="demand-grid-line vertical" /><rect v-if="demandSelection.start !== null" :x="demandSelectionRect().x" y="0" :width="demandSelectionRect().width" height="180" class="demand-selection" /><path :d="demandPath('minimum')" class="demand-line minimum" /><path :d="demandPath('maximum')" class="demand-line maximum" /><path :d="demandPath('target')" class="demand-line target" /><path :d="demandPath('actual', demandChartPointsWithActual)" class="demand-line actual" /><rect v-if="demandSelection.start !== null" :x="demandSelectionRect().x" y="0" :width="demandSelectionRect().width" height="180" class="demand-selection-strong" /><rect v-for="(point, index) in demandChartPoints" :key="point.id" :x="demandPointX(index)" :width="Math.max(1, demandPointEndX(index, demandChartPoints) - demandPointX(index))" height="180" class="demand-hit-area" :class="{ 'range-only': !demandAdjustFields.length }" @pointerdown="beginDemandPointer($event, point, index)" /></svg><div v-if="selectedDemandRangeLabel" class="demand-selection-summary">已选时段 {{ selectedDemandRangeLabel }} · {{ demandRoleFilter==='全部岗位' ? '汇总只读，请切换单个岗位调整' : demandAdjustFields.length ? '上下拖动调整选中的曲线' : '未选择曲线，仅可框选时段' }}</div><div class="demand-chart-labels"><span v-for="label in timelineLabels" :key="label">{{ label }}</span></div></div><div class="demand-chart-legend"><span><i class="legend-min"></i>最低人数</span><span><i class="legend-target"></i>目标人数</span><span><i class="legend-max"></i>最大人数</span><span><i class="legend-actual"></i>实际提供</span><em>先选择曲线，再上下拖动选区</em></div></div><div class="panel requirements-panel"><div class="requirement-day-head"><strong>{{ weekday(demandVisualDate) }} {{ dateLabel(demandVisualDate) }}</strong><span>{{ tableDemands.length }} 个 15 分钟时段</span></div><table><thead><tr><th>时间</th><th>岗位</th><th>最低</th><th>目标</th><th>最大</th></tr></thead><tbody><tr v-for="demand in tableDemands" :key="demand.id"><td>{{ demand.start_time }}–{{ demand.end_time }}</td><td><span class="role-tag" :style="{ color: roleColor(demand.role), background: roleBackgrounds[demand.role] }">{{ demand.role }}</span></td><td><input type="number" min="0" :disabled="demandRoleFilter==='全部岗位' || demandSaving" :value="demand.minimum" @change="updateDemand(demand, 'minimum', $event.target)" /></td><td><input type="number" min="0" :disabled="demandRoleFilter==='全部岗位' || demandSaving" :value="demand.target" @change="updateDemand(demand, 'target', $event.target)" /></td><td><input type="number" min="0" :disabled="demandRoleFilter==='全部岗位' || demandSaving" :value="demand.maximum" @change="updateDemand(demand, 'maximum', $event.target)" /></td></tr></tbody></table></div><div v-if="editableDemand && selectedDemandPoints.length" class="panel demand-selection-panel"><div class="panel-header"><div><h2>需求选区属性</h2><p>{{ demandSelection.date }} · {{ selectedDemandPoints[0].start_time }}–{{ selectedDemandPoints[selectedDemandPoints.length - 1].end_time }} · {{ demandSelection.role }}</p></div><span class="status-pill" :class="selectedDemandGap ? 'red' : 'green'">{{ selectedDemandGap ? `缺口 ${selectedDemandGap}` : '覆盖正常' }}</span></div><div class="selection-stats"><span>实际提供 {{ selectedDemandActual }} 人次</span><span>选中 {{ selectedDemandPoints.length }} 个15分钟点</span></div><div class="form-row demand-adjust-fields"><label v-for="field in demandAdjustFields" :key="field">{{ demandLabels[field] }}<input v-model.number="demandDraft[field]" placeholder="多种数值，留空不改" type="number" min="0" /></label><small>当前调整：{{ demandAdjustFields.map(field => demandLabels[field]).join('、') || '未选择曲线' }}</small></div><button class="primary-button" :disabled="!demandAdjustFields.length || demandSaving" @click="applyDemandDraft">应用选中曲线</button></div></section>

                <section v-else-if="view === 'templates'" class="page-section"><div class="page-heading"><div><p class="eyebrow">班次配置</p><h1>班次模板</h1><p class="subtle">维护生成班表时优先参考的岗位班次模板。</p></div></div><Templates :data="{ templates, employees, weekStart }" @refresh="load" /></section>

        <section v-else-if="view === 'settings'" class="page-section"><div class="page-heading"><div><p class="eyebrow">门店配置</p><h1>门店设置</h1><p class="subtle">设置本地工作区的名称、营业时段和季度统计范围。</p></div><button class="primary-button" @click="saveSettings">保存设置 <span>✓</span></button></div><div class="settings-grid"><div class="panel form-panel"><div class="panel-header"><div><h2>基础信息</h2><p>修改统一营业时间会同步到七天，之后可逐日调整。</p></div></div><label>门店名称<input v-model="settingsDraft.name" /></label><label>营业开始<input :value="settingsDraft.opening_time" type="time" step="900" @change="syncHours('opening_time',$event.target.value)" /></label><label>营业结束<input :value="settingsDraft.closing_time" type="time" step="900" @change="syncHours('closing_time',$event.target.value)" /></label><div class="form-row"><label>开店准备（分钟）<input v-model.number="settingsDraft.preparation_minutes" type="number" min="0" step="15" /></label><label>闭店收尾（分钟）<input v-model.number="settingsDraft.wrap_up_minutes" type="number" min="0" step="15" /></label><label>禁排缓冲（分钟）<input v-model.number="settingsDraft.buffer_minutes" type="number" min="0" step="15" /></label><label>开店双人覆盖（分钟）<input v-model.number="settingsDraft.opening_coverage_minutes" type="number" min="15" step="15" /></label><label>闭店双人覆盖（分钟）<input v-model.number="settingsDraft.closing_coverage_minutes" type="number" min="15" step="15" /></label></div><div class="setting-divider"></div><h3 class="form-section-title">每日营业时间</h3><p class="form-help">周五和周六可单独设置晚间延长营业时间。</p><div class="business-hours-list"><div v-for="hours in businessHoursDraft" :key="hours.weekday" class="business-hours-row"><strong>{{ ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][hours.weekday] }}</strong><label>开始<input v-model="hours.opening_time" type="time" /></label><label>结束<input v-model="hours.closing_time" type="time" /></label></div></div><h3 class="form-section-title">季度周期</h3><label>季度开始日期<input v-model="settingsDraft.quarter_start_date" type="date" /></label><label>季度周期长度（周）<input v-model.number="settingsDraft.quarter_length_weeks" type="number" min="1" max="52" step="1" /></label><p class="form-help">季度结束日期会根据开始日期和周期周数自动计算。</p></div><div class="panel form-panel"><div class="panel-header"><div><h2>工作区状态</h2><p>{{loadError?'读取失败，请重试。':'浏览器已连接本地排班服务。'}}</p></div></div><div class="setting-status"><div><span class="connection-dot"></span><strong>本地数据库</strong><small>数据保存在 data/schedule.sqlite</small></div><div><span class="connection-dot purple"></span><strong>本地保存</strong><small>班次表单需点击应用。拖动确认后自动保存。</small></div><div><span class="connection-dot gray"></span><strong>本地自动排班已接入</strong><small>生成会保留锁定班次，人员不足时显示需求缺口</small></div></div><div class="priority-editor"><div class="priority-editor-heading"><div><h3>排班优化顺序</h3><p>最低需求始终优先。可调整其余目标的顺序。</p></div><span class="priority-badge">{{ priorityOrder.length }} 项目标</span></div>
          <label class="priority-toggle"><input type="checkbox" v-model="settingsDraft.cost_optimization" :true-value="1" :false-value="0"><span>将成本纳入优化</span><small>关闭时仍会统计成本</small></label>
          <div class="priority-list" role="list"><div v-for="(key,i) in priorityOrder" :key="key" class="priority-row" role="listitem"><span class="priority-label"><b>{{i+1}}</b><span>{{priorityNames[key]}}{{key==='cost' && !settingsDraft.cost_optimization ? '（仅统计）' : ''}}</span></span>
          <div class="priority-actions"><button class="priority-action" :disabled="!i" :aria-label="`上移${priorityNames[key]}`" :title="!i ? '已在最前' : `上移${priorityNames[key]}`" @click="movePriority(i,-1)"><span aria-hidden="true">↑</span><span>上移</span></button>
          <button class="priority-action" :disabled="i===priorityOrder.length-1" :aria-label="`下移${priorityNames[key]}`" :title="i===priorityOrder.length-1 ? '已在最后' : `下移${priorityNames[key]}`" @click="movePriority(i,1)"><span aria-hidden="true">↓</span><span>下移</span></button></div></div></div>
          <p class="priority-save-hint">调整顺序后，点击右上角“保存设置”才会写入本地工作区。</p></div>
          <div class="shortcut-settings"><div class="panel-header"><div><h2>快捷键</h2><p>快捷键仅在输入框之外生效，可随时恢复默认值。</p></div><button class="text-button" @click="showShortcutSettings = !showShortcutSettings">{{ showShortcutSettings ? '收起' : '编辑' }}</button></div><div v-if="showShortcutSettings" class="shortcut-grid"><label>上一周<input v-model="shortcutDraft.previousWeek" maxlength="1" /></label><label>下一周<input v-model="shortcutDraft.nextWeek" maxlength="1" /></label><label>切换模式<input v-model="shortcutDraft.scheduleMode" maxlength="1" /></label><div class="shortcut-actions"><button class="secondary-button" @click="resetShortcuts">恢复默认</button><button class="primary-button" @click="saveShortcuts">保存快捷键</button></div></div><small>当前：{{ shortcutDraft.previousWeek }} / {{ shortcutDraft.nextWeek }} 切换周，{{ shortcutDraft.scheduleMode }} 切换排班与禁排模式，Ctrl/⌘+{{ shortcutDraft.save }} 保存属性。</small></div></div></div></section>
      </template>
    </main>

          <div v-if="showPreflight" class="modal-backdrop" @click.self="showPreflight = false"><div class="modal preflight-modal"><div class="modal-header"><div><span class="eyebrow">生成前检查</span><h2>确认生成本周班表</h2></div><button class="close-button" @click="showPreflight = false">×</button></div><div class="preflight-summary"><div v-for="check in (preflight?.checks || [])" :key="check.id" class="preflight-row"><span :class="['status-pill', check.status === 'error' ? 'red' : check.status === 'warning' ? 'amber' : 'green']">{{ check.status === 'error' ? '错误' : check.status === 'warning' ? '警告' : '通过' }}</span><strong>{{ check.label || check.name }}</strong><small>{{ check.detail || check.message || '' }}</small></div><div class="generation-priority"><strong>排班优化顺序</strong><span>最低需求 → {{prioritiesText}}</span></div><div v-if="preflight?.summary" class="preflight-final-summary"><span>{{preflight.weekStart}} 至 {{preflight.weekEnd}}</span><span>模板版本 {{preflight.summary.templateVersion}}</span><span>约束 {{ preflight.summary.constraints || 0 }}</span><span>锁定 {{ preflight.summary.locked || 0 }}</span><span>需求点 {{ preflight.summary.demands || 0 }}</span><span>可排员工 {{ preflight.summary.employees || 0 }}</span><span v-if="hasShiftDraftChanges" class="warning-text">有未保存班次修改</span></div></div><div class="modal-actions"><button class="secondary-button" @click="showPreflight = false">取消</button><button v-if="hasShiftDraftChanges" class="secondary-button" @click="applyShiftDraft">应用当前修改</button>
          <button class="secondary-button" :disabled="saving || preflight.status==='error'" v-if="hasShiftDraftChanges" @click="confirmGeneration(true)">放弃修改并生成</button><button class="primary-button" :disabled="preflight?.status === 'error' || hasShiftDraftChanges" @click="confirmGeneration()">确认生成</button></div></div></div>
      <div v-if="generating" class="generation-overlay"><div class="generation-card"><span class="eyebrow">整周自动排班</span><h2>{{ generationStage || '求解中…' }}</h2><p>当前周已只读，锁定班次和输入不会被修改。</p><div class="generation-progress"><i></i></div><small>已运行 {{ Math.round(generationElapsed / 1000) }} 秒</small><button class="secondary-button" @click="cancelGeneration">取消生成</button></div></div>
      <div v-if="generationResult && !generating" class="modal-backdrop" @click.self="generationResult = null"><div class="modal generation-result generation-result-wide"><div class="modal-header"><div><span class="eyebrow">生成结果</span><h2>{{ generationResult.committed ? '班表已生成' : '班表未提交' }}</h2><p class="subtle">{{ weekStart }} — {{ addDays(weekStart, 6) }} · 按员工与日期查看生成后的整周班表</p></div><button class="close-button" @click="generationResult = null">×</button></div><div v-if="generationResult.error || generationResult.message" class="error-banner">{{ generationResult.error || generationResult.message }}</div><template v-else><div class="result-grid"><div><span>最低需求缺口</span><strong>{{ (generationResult.gaps || []).reduce((sum, item) => sum + Number(item.gap || 0), 0) }}</strong></div><div><span>开闭店双人缺口</span><strong>{{ generationResult.summary?.doubleCoverageGapCount ?? 0 }}</strong></div><div><span>锁定班次</span><strong>{{ generationResult.summary?.locked ?? lockedCount }}</strong></div><div><span>总工时</span><strong>{{ Number(generationResult.summary?.hours ?? totalHours).toFixed(1) }}h</strong></div><div><span>预计成本</span><strong>¥{{ Number(generationResult.summary?.cost ?? totalCost).toFixed(0) }}</strong></div></div><p class="subtle">新增 {{generationResult.summary?.added}} 班 · 替换 {{generationResult.summary?.removed}} 班 · 采用模板 {{generationResult.diagnostics?.templateMatches ?? 0}} 班</p><div class="generation-week-preview"><div class="generation-week-caption"><strong>整周班表预览</strong><span>{{ generationPreviewShifts.length }} 个班次 · 点击班次可继续调整</span></div><div class="generation-week-scroll"><table class="generation-week-table"><thead><tr><th class="employee-column">员工 / 岗位</th><th v-for="day in days" :key="`result-day-${day}`">{{ weekday(day) }}<small>{{ dateLabel(day) }}</small></th></tr></thead><tbody><tr v-for="employee in employees" :key="`result-employee-${employee.id}`"><th class="employee-column"><strong>{{ employee.name }}</strong><small>{{ employee.role }}</small><em>{{ generationEmployeeSummary(employee.id) }}</em></th><td v-for="day in days" :key="`result-cell-${employee.id}-${day}`"><button v-for="shift in generationShiftsFor(employee.id, day)" :key="shift.id" class="generation-shift-chip" @click="generationResult = null; view = 'schedule'; viewMode = 'day'; selectedDate = day; selectShift(shift)"><strong>{{ timeLabel(shift.start_time) }}–{{ timeLabel(shift.end_time) }}</strong><em v-if="shift.break_start">休息 {{ timeLabel(shift.break_start) }}–{{ timeLabel(shift.break_end) }}</em></button><span v-if="!generationShiftsFor(employee.id, day).length" class="empty-shift-cell">—</span></td></tr></tbody></table></div></div><div class="generation-ai-row"><button class="secondary-button" :disabled="aiGapBusy" @click="analyzeGenerationGaps">{{ aiGapBusy ? 'AI 分析中…' : 'AI 分析缺口' }}</button><p v-if="aiGapAnalysis" class="generation-ai-analysis">{{ aiGapAnalysis }}</p></div><div v-if="generationResult.gaps?.length" class="generation-gaps"><strong>最低需求缺口</strong><div v-for="gap in generationResult.gaps.slice(0, 20)" :key="`${gap.date}-${gap.start_time}-${gap.role}`">{{ gap.date }} {{ gap.start_time }}–{{ gap.end_time }} · {{ gap.role || '全部岗位' }} 缺 {{ gap.gap }} 人</div><small v-if="generationResult.gaps.length > 20">还有 {{ generationResult.gaps.length - 20 }} 个缺口未展开</small></div><div v-if="generationResult.doubleCoverageGaps?.length" class="generation-gaps warning"><strong>开闭店双人值守缺口</strong><div v-for="gap in generationResult.doubleCoverageGaps.slice(0, 20)" :key="`${gap.date}-${gap.start_time}-${gap.role}`">{{ gap.date }} {{ gap.start_time.slice(11) }} · 实际 {{ gap.actual }} / 需要 2 人</div><small v-if="generationResult.doubleCoverageGaps.length > 20">还有 {{ generationResult.doubleCoverageGaps.length - 20 }} 个时段未展开</small></div><div v-if="generationResult.summary?.freeDays?.length" class="fairness-table"><strong>每人空余天数</strong><div v-for="row in generationResult.summary.freeDays" :key="`free-${row.employee_id}`"><span>{{ row.name }}</span><small :class="{ 'warning-text': Number(row.free_days) < 3 }">{{ row.free_days }} 天{{ Number(row.free_days) < 3 ? '（低于 3 天软目标）' : '' }}</small></div></div><div v-if="generationResult.summary?.fairness?.length" class="fairness-table"><strong>同职位公平分配</strong><div v-for="row in generationResult.summary.fairness" :key="row.employee_id"><span>{{ row.name }} · {{ row.role }}</span><small>早 {{ row.opening || 0 }} / 中 {{ row.middle || 0 }} / 晚 {{ row.closing || 0 }} · {{ Number(row.hours || 0).toFixed(1) }}h</small></div></div></template><div class="modal-actions"><button v-if="generationResult.committed" :disabled="saving" class="secondary-button" @click="restoreLocalSnapshot">恢复生成前班表</button><button class="primary-button" @click="generationResult = null">完成</button></div></div></div><div v-if="showEmployeeModal" class="modal-backdrop" @click.self="closeEmployeeEditor"><div class="modal"><div class="modal-header"><div><span class="eyebrow">人员资料</span><h2>{{ editingEmployeeId ? '编辑员工' : '添加员工' }}</h2></div><button class="close-button" @click="closeEmployeeEditor">×</button></div><label>姓名<input v-model="employeeDraft.name" placeholder="例如：王小明" autofocus /></label><div class="form-row"><label>岗位<select v-model="employeeDraft.role"><option v-for="role in roles" :key="role">{{ role }}</option></select></label><label>用工类型<select v-model="employeeDraft.employment_type"><option v-for="type in employmentTypes" :key="type">{{ type }}</option></select></label></div><div class="form-row"><label>时薪<input v-model.number="employeeDraft.hourly_rate" type="number" min="0" /></label><label>熟练度<select v-model="employeeDraft.skill_level"><option>初级</option><option>中级</option><option>高级</option></select></label></div><div class="form-row"><label>每周目标工时<input v-model.number="employeeDraft.target_hours" type="number" min="0" step="0.5" /></label><label>每周最高工时<input v-model.number="employeeDraft.max_hours" type="number" min="0" step="0.5" /></label></div><label>仅本周目标工时（留空沿用每周目标）<input type="number" min="0" step="0.5" v-model.number="employeeDraft.week_target_hours"></label><label>每周最低工时<input v-model.number="employeeDraft.min_hours" type="number" min="0" step="0.5" /></label><label>季度目标工时<input v-model.number="employeeDraft.quarter_target_hours" @input="employeeDraft.quarter_target_hours=$event.target.value; calculateTarget()" type="number" min="0" step="0.5" /></label><div class="modal-actions"><button class="secondary-button" @click="closeEmployeeEditor">取消</button><button class="primary-button" @click="saveEmployeeForm">保存员工</button></div></div></div>
    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>



