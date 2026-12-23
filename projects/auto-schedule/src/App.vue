<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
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
const showTemplateForm = ref(false);
const templateDraft = ref({ name: '', category: '固定时长', role_scope: '', employment_type_scope: '', start_time: '09:00', end_time: '17:00', duration_minutes: 480, break_minutes: 30, priority: 50, enabled: true });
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
const demandRoleFilter = ref('全部岗位');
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
async function load() { busy.value = true; try { const data = await api(`/api/bootstrap?week=${weekStart.value}`); store.value = data.settings; settingsDraft.value = { ...data.settings }; businessHoursDraft.value = (data.business_hours || []).slice().sort((a, b) => Number(a.weekday) - Number(b.weekday)); employees.value = data.employees; shifts.value = data.shifts; constraints.value = data.constraints || []; quarterShifts.value = data.quarterShifts || []; quarter.value = data.quarter || { start_date: data.settings.quarter_start_date, end_date: data.settings.quarter_start_date, length_weeks: data.settings.quarter_length_weeks }; demands.value = data.demands; templates.value = data.templates || []; demandVisualDate.value = demandVisualDate.value < weekStart.value || demandVisualDate.value > addDays(weekStart.value, 6) ? weekStart.value : demandVisualDate.value; } catch (error) { notify(error.message); } finally { busy.value = false; } }

const days = computed(() => Array.from({ length: 7 }, (_, index) => addDays(weekStart.value, index)));
const visibleDays = computed(() => viewMode.value === 'day' ? [selectedDate.value] : days.value);
const selectedShift = computed(() => shifts.value.find(item => item.id === selectedShiftId.value) || null);
const employeeHours = computed(() => employees.value.map(employee => ({ ...employee, hours: shifts.value.filter(shift => shift.employee_id === employee.id).reduce((total, shift) => total + shiftHours(shift), 0) })));
const visibleEmployees = computed(() => employeeHours.value.filter(employee => !employeeSearch.value.trim() || employee.name.toLowerCase().includes(employeeSearch.value.trim().toLowerCase())));
const totalHours = computed(() => employeeHours.value.reduce((total, employee) => total + employee.hours, 0));
const totalCost = computed(() => shifts.value.reduce((total, shift) => { const employee = employees.value.find(item => item.id === shift.employee_id); return total + (employee?.hourly_rate || 0) * shiftHours(shift); }, 0));
const lockedCount = computed(() => shifts.value.filter(item => item.locked).length);
const selectedEmployee = computed(() => employees.value.find(item => item.id === (selectedShift.value?.employee_id || selectedEmployeeId.value)) || null);
const selectedShiftConstraints = computed(() => selectedShift.value ? constraints.value.filter(item => item.employee_id === selectedShift.value.employee_id && item.date === selectedShift.value.date && item.start_time < selectedShift.value.end_time && item.end_time > selectedShift.value.start_time) : []);
const selectedDemandPoints = computed(() => { if (!demandSelection.value || demandSelection.value.start === null || demandSelection.value.end === null) return []; const points = demandPointsForFilter(demandSelection.value.date, demandSelection.value.role || demandRoleFilter.value); const low = Math.min(demandSelection.value.start, demandSelection.value.end); const high = Math.max(demandSelection.value.start, demandSelection.value.end); return points.slice(low, high + 1); });
const selectedDemandActual = computed(() => selectedDemandPoints.value.reduce((sum, point) => sum + demandActual(point), 0));
const selectedDemandGap = computed(() => selectedDemandPoints.value.reduce((sum, point) => sum + Math.max(0, Number(point.minimum || 0) - demandActual(point)), 0));
const conflictItems = computed(() => { const items = []; for (const shift of shifts.value) { const employee = employees.value.find(item => item.id === shift.employee_id); for (const constraint of constraints.value.filter(item => item.employee_id === shift.employee_id && item.date === shift.date)) { const window = constraintWindow(constraint); if (timeValue(shift.start_time) < window.end && timeValue(shift.end_time) > window.start) items.push({ key: `constraint-${shift.id}-${constraint.id}`, type: '禁排重叠', date: shift.date, employee: employee?.name || shift.employee_id, detail: `${timeLabel(constraint.start_time)}–${timeLabel(constraint.end_time)}，含缓冲 ${minutesToTime(window.start)}–${minutesToTime(window.end)}`, shiftId: shift.id }); } } for (const point of demands.value) { const actual = demandActual(point); if (actual < Number(point.minimum || 0)) items.push({ key: `gap-${point.id}`, type: '最低需求缺口', date: point.date, employee: point.role, detail: `${point.start_time}–${point.end_time} 缺 ${Number(point.minimum) - actual} 人`, demandId: point.id }); } for (const employee of employeeHours.value) { if (employee.hours > Number(employee.max_hours || 0)) items.push({ key: `hours-${employee.id}`, type: '最高工时超限', date: selectedDate.value, employee: employee.name, detail: `${employee.hours.toFixed(1)}h / ${employee.max_hours}h` }); } return items; });
const filteredConflicts = computed(() => conflictFilter.value === 'all' ? conflictItems.value : conflictItems.value.filter(item => item.type === conflictFilter.value));
const hasShiftDraftChanges = computed(() => Boolean(selectedShift.value && shiftDraft.value && JSON.stringify(makeShiftDraft(selectedShift.value)) !== JSON.stringify(shiftDraft.value)));
const generationPreviewShifts = computed(() => { const source = Array.isArray(generationResult.value?.shifts) && generationResult.value.shifts.length ? generationResult.value.shifts : shifts.value; return source.filter(item => item.date >= weekStart.value && item.date <= addDays(weekStart.value, 6)); });
function generationShiftsFor(employeeId, date) { return generationPreviewShifts.value.filter(item => item.employee_id === employeeId && item.date === date).sort((a, b) => String(a.start_time).localeCompare(String(b.start_time))); }
function generationEmployeeSummary(employeeId) { const rows = generationPreviewShifts.value.filter(item => item.employee_id === employeeId); const counts = { opening: 0, middle: 0, closing: 0 }; rows.forEach(shift => { const start = clockMinutes(timeLabel(shift.start_time)); if (start < 9 * 60) counts.opening += 1; else if (start >= 13 * 60) counts.closing += 1; else counts.middle += 1; }); return `${rows.length} 班 · ${rows.reduce((sum, shift) => sum + shiftHours(shift), 0).toFixed(1)}h · 早 ${counts.opening} / 中 ${counts.middle} / 晚 ${counts.closing}`; }
async function analyzeGenerationGaps() { if (!generationResult.value) return; aiGapBusy.value = true; try { const gaps = generationResult.value.gaps || []; const doubleCoverageGaps = generationResult.value.doubleCoverageGaps || []; const summary = generationResult.value.summary || {}; const response = await api('/api/ai/explain', { method: 'POST', body: JSON.stringify({ diagnostics: { minimumGaps: gaps.reduce((sum, item) => sum + Number(item.gap || 0), 0), gaps, doubleCoverageGaps, freeDays: summary.freeDays || [], hours: summary.hours || totalHours.value, cost: summary.cost || totalCost.value, fairness: summary.fairness || [] } }) }); aiGapAnalysis.value = response.explanation || '暂无分析'; } catch (error) { aiGapAnalysis.value = `分析失败：${error.message}`; } finally { aiGapBusy.value = false; } }

const quarterStats = computed(() => employees.value.map(employee => { const employeeShifts = quarterShifts.value.filter(shift => shift.employee_id === employee.id); const hours = employeeShifts.reduce((total, shift) => total + shiftHours(shift), 0); const target = Number(employee.quarter_target_hours || employee.target_hours * quarter.value.length_weeks); return { ...employee, hours, target, progress: target > 0 ? Math.min(100, hours / target * 100) : 0, cost: hours * Number(employee.hourly_rate || 0) }; }));
const quarterTotalHours = computed(() => quarterStats.value.reduce((total, employee) => total + employee.hours, 0));
const quarterTargetHours = computed(() => quarterStats.value.reduce((total, employee) => total + employee.target, 0));
const quarterTotalCost = computed(() => quarterStats.value.reduce((total, employee) => total + employee.cost, 0));
const quarterAverageProgress = computed(() => quarterTargetHours.value > 0 ? quarterTotalHours.value / quarterTargetHours.value * 100 : 0);
const timelineStartMinutes = computed(() => clockMinutes(store.value.opening_time) || 420);
// The solver and API enforce the weekday-specific close. Keep the workbench
// axis wide enough to show the Friday/Saturday 22:30 boundary as well.
const timelineEndMinutes = computed(() => Math.max(timelineStartMinutes.value + 15, clockMinutes(store.value.closing_time) || 1380, 22 * 60 + 30));
const timelineSpan = computed(() => timelineEndMinutes.value - timelineStartMinutes.value);
const timelineLabels = computed(() => { const labels = []; for (let minute = timelineStartMinutes.value; minute <= timelineEndMinutes.value; minute += 60) labels.push(minutesToTime(minute)); if (labels[labels.length - 1] !== minutesToTime(timelineEndMinutes.value)) labels.push(minutesToTime(timelineEndMinutes.value)); return labels; });
const demandRoles = computed(() => ['所有伙伴', '全部岗位', ...roles.filter(role => demands.value.some(item => item.role === role))]);
function isAllPartnerDemandFilter(filter) { return filter === '所有伙伴' || filter === '全部岗位'; }
function demandPointsForFilter(date, filter) {
  const all = demands.value.filter(item => item.date === date);
  if (isAllPartnerDemandFilter(filter)) return all.filter(item => ['all', '所有伙伴', '全部岗位'].includes(item.role));
  return all.filter(item => item.role === filter);
}
const demandVisualRows = computed(() => { const rows = isAllPartnerDemandFilter(demandRoleFilter.value) ? ['所有伙伴'] : [demandRoleFilter.value]; return rows.map(role => ({ role, points: demandPointsForFilter(demandVisualDate.value, role) })); });
const demandChartPoints = computed(() => demandVisualRows.value[0]?.points || []);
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
    return businessHoursDraft.value.find(item => Number(item.weekday) === weekdayIndex)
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
function constraintWindow(item) { return { start: Math.max(timelineStartMinutes.value, timeValue(item.start_time) - 30), end: Math.min(timelineEndMinutes.value, timeValue(item.end_time) + 30) }; }
function overlapsConstraint(employeeId, date, startTime, endTime, ignoreId = null) { const start = timeValue(startTime); const end = timeValue(endTime); return constraints.value.some(item => item.id !== ignoreId && item.employee_id === employeeId && item.date === date && (() => { const window = constraintWindow(item); return start < window.end && end > window.start; })()); }
function constraintStyle(item, index = 0) { const window = constraintWindow(item); return { left: `${((window.start - timelineStartMinutes.value) / timelineSpan.value) * 100}%`, width: `${Math.max(1, (window.end - window.start) / timelineSpan.value * 100)}%`, top: `${10 + index * 64}px` }; }
function employeeRowHeight(employeeId) { const maxCount = Math.max(1, ...visibleDays.value.map(day => shiftsFor(employeeId, day).length)); return Math.max(84, maxCount * 68 + 16); }
function demandFor(date) { return demands.value.filter(item => item.date === date); }
function demandActual(point) { const start = `${point.date}T${point.start_time}`; const end = `${point.date}T${point.end_time}`; const aggregate = isAllPartnerDemandFilter(point.role) || ['all', '所有伙伴', '全部岗位'].includes(point.role); return shifts.value.filter(shift => shift.date === point.date && (aggregate || shift.role === point.role) && shift.start_time < end && shift.end_time > start && !(shift.break_start && shift.break_end && shift.break_start < end && shift.break_end > start)).length; }
function shiftStyle(shift, index = 0) { if (!shift) return { display: 'none' }; const start = Math.max(timelineStartMinutes.value, timeValue(shift.start_time)); const end = Math.max(start + 15, timeValue(shift.end_time)); if (viewMode.value === 'week') return { left: '4%', width: '92%', top: `${10 + index * 64}px`, '--shift-color': roleColor(shift.role), '--shift-background': roleBackgrounds[shift.role] || '#f1f5f9' }; return { left: `${((start - timelineStartMinutes.value) / timelineSpan.value) * 100}%`, width: `${Math.min(100, ((end - start) / timelineSpan.value) * 100)}%`, top: `${10 + index * 64}px`, '--shift-color': roleColor(shift.role), '--shift-background': roleBackgrounds[shift.role] || '#f1f5f9' }; }
function demandBarStyle(point) { return { left: `${((clockMinutes(point.start_time) - timelineStartMinutes.value) / timelineSpan.value) * 100}%`, width: `${(15 / timelineSpan.value) * 100}%`, height: `${Math.max(12, point.target * 18)}%`, background: roleColor(point.role) }; }
function timelineX(time, width = 1000) { const minute = clockMinutes(time); return Math.max(0, Math.min(width, ((minute - timelineStartMinutes.value) / Math.max(1, timelineSpan.value)) * width)); }
function demandPointX(index, width = 1000, points = demandChartPoints.value) { const point = points[index]; return point ? timelineX(point.start_time, width) : 0; }
function demandPointXFor(index, points, width = 1000) { return demandPointX(index, width, points); }
function demandPointEndX(index, points, width = 1000) { const point = points[index]; if (!point) return 0; return points[index + 1] ? timelineX(points[index + 1].start_time, width) : timelineX(point.end_time, width); }
function demandRangeRect(start, end, points = demandChartPoints.value, width = 1000) { const left = demandPointX(start, width, points); const right = demandPointEndX(end, points, width); return { x: left, width: Math.max(1, right - left) }; }
function dayDemandSelectionStyle(day) { const points = demandPointsForFilter(day, demandRoleFilter.value); if (demandSelection.value.date !== day || demandSelection.value.start === null || !points.length) return { display: 'none' }; const low = Math.min(demandSelection.value.start, demandSelection.value.end); const high = Math.max(demandSelection.value.start, demandSelection.value.end); const range = demandRangeRect(low, high, points); return { left: `${range.x / 1000 * 100}%`, width: `${range.width / 1000 * 100}%` }; }
function demandPointY(value, height = 180) { return height - (Number(value || 0) / demandChartMax.value) * (height - 20) - 10; }
function demandPath(field, points = demandChartPoints.value, width = 1000, height = 180) { if (!points.length) return ''; const max = Math.max(5, ...points.map(item => Number(item.maximum || 0))); const y = value => height - (Number(value || 0) / max) * (height - 20) - 10; let path = `M ${timelineX(points[0].start_time, width)} ${y(points[0][field])}`; for (let index = 0; index < points.length; index += 1) { path += ` H ${demandPointEndX(index, points, width)}`; if (index < points.length - 1) path += ` V ${y(points[index + 1][field])}`; } return path; }
function demandSelectionRect(width = 1000) { if (demandSelection.value.start === null || demandSelection.value.end === null || !demandChartPoints.value.length) return { x: 0, width: 0 }; const start = Math.min(demandSelection.value.start, demandSelection.value.end); const end = Math.max(demandSelection.value.start, demandSelection.value.end); return demandRangeRect(start, end, demandChartPoints.value, width); }
function demandSelectionStyle() { const range = demandSelectionRect(); return range.width ? { left: `${range.x / 1000 * 100}%`, width: `${range.width / 1000 * 100}%` } : {}; }
function renderedShift(shift) { return dragState.value?.shift.id === shift.id ? dragState.value.preview : shift; }
function displayShiftTime(shift) { return `${timeLabel(shift.start_time)}–${timeLabel(shift.end_time)}`; }
function lockGlyph(shift) { return shift.locked ? '🔒' : '🔓'; }
function makeShiftDraft(shift) { return { id: shift.id, employee_id: shift.employee_id, role: shift.role, date: shift.date, start_time: timeLabel(shift.start_time), end_time: timeLabel(shift.end_time), break_start: timeLabel(shift.break_start), break_end: timeLabel(shift.break_end), locked: Boolean(shift.locked) }; }
function selectShift(shift) { selectedShiftId.value = shift.id; selectedEmployeeId.value = shift.employee_id; shiftDraft.value = makeShiftDraft(shift); }
function clearShiftDraft() { shiftDraft.value = selectedShift.value ? makeShiftDraft(selectedShift.value) : null; }
function selectEmployee(employee) { selectedEmployeeId.value = employee.id; selectedShiftId.value = null; }
function shiftBreakStyle(shift) { if (!shift?.break_start || !shift?.break_end) return { display: 'none' }; const start = timeValue(shift.start_time); const breakStart = timeValue(shift.break_start); const breakEnd = timeValue(shift.break_end); const duration = Math.max(15, timeValue(shift.end_time) - start); return { left: `${Math.max(0, (breakStart - start) / duration * 100)}%`, width: `${Math.max(2, (breakEnd - breakStart) / duration * 100)}%` }; }
function selectDay(date) { selectedDate.value = date; if (viewMode.value === 'week') viewMode.value = 'day'; }
async function applyShiftDraft() {
  const draft = shiftDraft.value;
  if (!draft || !selectedShift.value) return;
  const body = { employee_id: draft.employee_id, role: draft.role, date: draft.date, start_time: `${draft.date}T${draft.start_time}`, end_time: `${draft.date}T${draft.end_time}`, break_start: draft.break_start ? `${draft.date}T${draft.break_start}` : null, break_end: draft.break_end ? `${draft.date}T${draft.break_end}` : null, manager_adjusted: true, locked: true };
  try { const saved = await api(`/api/shifts/${draft.id}`, { method: 'PATCH', body: JSON.stringify(body) }); replaceShift(saved); shiftDraft.value = makeShiftDraft(saved); notify('班次属性已保存并锁定'); } catch (error) { clearShiftDraft(); notify(`保存失败：${error.message}`); }
}
async function deactivateEmployee(employee) {
  if (!window.confirm(`从排班名单移除 ${employee.name}？历史记录会保留。`)) return;
  try { await api(`/api/employees/${employee.id}`, { method: 'DELETE' }); await load(); if (selectedEmployeeId.value === employee.id) selectedEmployeeId.value = null; notify(`${employee.name} 已从排班名单移除`); } catch (error) { notify(`移除失败：${error.message}`); }
}
async function applyDemandDraft() {
  if (!demandDraft.value || !selectedDemandPoints.value.length) return;
  const fields = demandAdjustFields.value.slice();
  if (!fields.length) return notify('请至少选择一条需求曲线');
  if (fields.some(field => !Number.isInteger(Number(demandDraft.value[field])) || Number(demandDraft.value[field]) < 0)) return notify('需求人数必须是非负整数');
  const previous = selectedDemandPoints.value.map(point => ({ ...point }));
  const items = selectedDemandPoints.value.map(point => ({ id: point.id, ...fields.reduce((result, field) => ({ ...result, [field]: Number(demandDraft.value[field]) }), {}) }));
  const nextValues = selectedDemandPoints.value.map(point => ({ ...point, ...fields.reduce((result, field) => ({ ...result, [field]: Number(demandDraft.value[field]) }), {}) }));
  if (nextValues.some(point => Number(point.minimum) > Number(point.target) || Number(point.target) > Number(point.maximum))) return notify('调整后必须满足最低 ≤ 目标 ≤ 最大');
  selectedDemandPoints.value.forEach(point => fields.forEach(field => { point[field] = Number(demandDraft.value[field]); }));
  try { await api('/api/demands/batch', { method: 'POST', body: JSON.stringify({ items }) }); notify(`已保存选中曲线：${fields.map(field => demandLabels[field]).join('、')}`); } catch (error) { previous.forEach(item => { const targetPoint = demands.value.find(point => point.id === item.id); if (targetPoint) Object.assign(targetPoint, item); }); notify(`保存失败：${error.message}`); }
}
async function locateConflict(item) {
  const date = item.date || selectedDate.value;
  const nextWeek = monday(parseDate(date));
  view.value = 'schedule';
  viewMode.value = 'day';
  selectedDate.value = date;
  demandVisualDate.value = date;
  demandSelection.value = { date, role: item.role || demandRoleFilter.value, start: null, end: null };
  demandDraft.value = null;
  const needsLoad = weekStart.value !== nextWeek;
  weekStart.value = nextWeek;
  if (needsLoad) await load();
  const shift = item.shiftId ? shifts.value.find(entry => entry.id === item.shiftId) : null;
  if (shift) selectShift(shift);
}
function saveShortcuts() { localStorage.setItem('auto-schedule-shortcuts', JSON.stringify(shortcutDraft.value)); notify('快捷键设置已保存'); }
function resetShortcuts() { shortcutDraft.value = { ...shortcutDefaults }; saveShortcuts(); }
function handleKeydown(event) {
  if (chartVisible.value && !busy.value && !generating.value && !showPreflight.value && !generationResult.value && curves.press(event)) {
    event.preventDefault();
    return;
  }
  if (event.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return; const key = event.key; if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === shortcutDraft.value.save.toLowerCase()) { event.preventDefault(); if (selectedShift.value && shiftDraft.value) applyShiftDraft(); else notify('当前没有待保存的属性'); return; } if (key === shortcutDraft.value.previousWeek) return cycleWeek(-1); if (key === shortcutDraft.value.nextWeek) return cycleWeek(1); if (key.toLowerCase() === shortcutDraft.value.scheduleMode.toLowerCase()) { constraintMode.value = !constraintMode.value; notify(constraintMode.value ? '已切换到禁排模式' : '已切换到排班模式'); } }
function cycleWeek(amount) { weekStart.value = addDays(weekStart.value, amount * 7); selectedDate.value = weekStart.value; load(); }
function replaceShift(updated) { const index = shifts.value.findIndex(item => item.id === updated.id); if (index >= 0) shifts.value[index] = updated; const quarterIndex = quarterShifts.value.findIndex(item => item.id === updated.id); if (quarterIndex >= 0) quarterShifts.value[quarterIndex] = updated; }
function jumpToDate(value = selectedDate.value) { selectedDate.value = value; demandVisualDate.value = value; weekStart.value = monday(parseDate(value)); load(); }
function selectDemandDay(date) { demandVisualDate.value = date; demandSelection.value = { date, role: demandRoleFilter.value, start: null, end: null }; demandDraft.value = null; }
function loadDemandDraft() { const point = selectedDemandPoints.value[0]; if (point) demandDraft.value = { minimum: Number(point.minimum), target: Number(point.target), maximum: Number(point.maximum) }; }
function cycleDemandDay(amount) { jumpToDate(addDays(demandVisualDate.value, amount)); }
function demandHasGap(point) { return conflictItems.value.some(item => item.type === '最低需求缺口' && item.date === point.date && item.employee === point.role && String(item.detail || '').startsWith(`${point.start_time}–`)); }
function demandGapCount(date) { return demandFor(date).reduce((sum, point) => sum + Math.max(0, Number(point.minimum || 0) - demandActual(point)), 0); }

function beginCreatePointer(event, employee, date) {
  if (generating.value) return notify('生成期间当前周只读');
  if (event.button !== 0 || event.target.closest('.shift-card')) return;
  if (constraintMode.value) return beginConstraintCreatePointer(event, employee, date);
  const cell = event.currentTarget.closest('.day-cell');
  if (!cell) return;
  const rect = cell.getBoundingClientRect();
  const start = snap(timelineStartMinutes.value + ((event.clientX - rect.left) / rect.width) * timelineSpan.value);
  createDragState.value = { employee, date, startX: event.clientX, cellWidth: rect.width, startMinutes: start, currentMinutes: start };
  createPreview.value = { employeeId: employee.id, date, start, end: start };
  window.addEventListener('pointermove', moveCreatePointer);
  window.addEventListener('pointerup', endCreatePointer, { once: true });
}
function beginConstraintCreatePointer(event, employee, date) { if (generating.value) return notify('生成期间当前周只读'); const cell = event.currentTarget.closest('.day-cell'); if (!cell) return; const rect = cell.getBoundingClientRect(); const start = snap(timelineStartMinutes.value + ((event.clientX - rect.left) / rect.width) * timelineSpan.value); createDragState.value = { employee, date, startX: event.clientX, cellWidth: rect.width, startMinutes: start, currentMinutes: start, type: 'constraint' }; createPreview.value = { employeeId: employee.id, date, start, end: start, type: 'constraint' }; window.addEventListener('pointermove', moveCreatePointer); window.addEventListener('pointerup', endCreatePointer, { once: true }); }
  async function reloadConstraints() {
    const data = await api(`/api/bootstrap?week=${weekStart.value}`);
    constraints.value = data.constraints || [];
  }
  async function toggleEmployeeAvailability(employee) {
  if (generating.value) return notify('生成期间当前周只读');
  const dateList = viewMode.value === 'week' ? days.value : [selectedDate.value];
  const shouldDisable = dateList.some(date => !employeeDisabled(employee.id, date));
    const scrollTop = window.scrollY;
  try {
    await api('/api/constraints/days', { method: 'POST', body: JSON.stringify({ employee_id: employee.id, dates: dateList, disabled: shouldDisable }) });
      await reloadConstraints();
      requestAnimationFrame(() => window.scrollTo({ top: scrollTop, left: 0, behavior: 'auto' }));
      notify(shouldDisable ? '已禁排选中日期' : '已恢复选中日期排班');
  } catch (error) { notify(error.message); await load(); }
}function beginWeekShiftDrag(event, shift) { if (viewMode.value !== 'week') return; weekDragShift.value = shift; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', shift.id); }
function setWeekDropTarget(employee, date) { if (viewMode.value !== 'week' || !weekDragShift.value || weekDragShift.value.employee_id === employee.id || weekDragShift.value.date !== date) { weekDropTarget.value = null; return; } weekDropTarget.value = { employeeId: employee.id, date }; }
function clearWeekDropTarget() { weekDropTarget.value = null; }
async function dropWeekShift(employee, date) {
  const source = weekDragShift.value;
  weekDragShift.value = null;
  weekDropTarget.value = null;
  if (!source || source.date !== date || source.employee_id === employee.id) { notify('周视图只能拖到同一天的其他员工'); return; }
  const targetShift = shifts.value.find(item => item.employee_id === employee.id && item.date === date && item.start_time < source.end_time && item.end_time > source.start_time);
  try {
    if (overlapsConstraint(employee.id, date, source.start_time, source.end_time)) return notify('目标员工在该时间段不可排班');
    if (targetShift) {
      const swapped = await api('/api/shifts/swap', { method: 'POST', body: JSON.stringify({ firstId: source.id, secondId: targetShift.id }) });
      (swapped.shifts || []).forEach(replaceShift);
      notify('已交换同一天的班次');
    } else {
      const moved = await api(`/api/shifts/${source.id}`, { method: 'PATCH', body: JSON.stringify({ employee_id: employee.id, role: employee.role, manager_adjusted: true, locked: true }) });
      replaceShift(moved); notify(`已将班次换给 ${employee.name}`);
    }
  } catch (error) { notify(error.message); await load(); }
}
function moveCreatePointer(event) { if (!createDragState.value) return; const state = createDragState.value; const current = snap(state.startMinutes + ((event.clientX - state.startX) / state.cellWidth) * timelineSpan.value); state.currentMinutes = Math.max(timelineStartMinutes.value, Math.min(timelineEndMinutes.value, current)); createPreview.value = { employeeId: state.employee.id, date: state.date, start: Math.min(state.startMinutes, state.currentMinutes), end: Math.max(state.startMinutes, state.currentMinutes) }; }
async function endCreatePointer() { window.removeEventListener('pointermove', moveCreatePointer); if (!createDragState.value) return; const state = createDragState.value; const preview = createPreview.value; createDragState.value = null; createPreview.value = null; if (!preview || preview.end - preview.start < 15) return; const startTime = joinDateTime(state.date, preview.start); const endTime = joinDateTime(state.date, preview.end); if (state.type === 'constraint') { try { const created = await api('/api/constraints', { method: 'POST', body: JSON.stringify({ employee_id: state.employee.id, date: state.date, start_time: startTime, end_time: endTime }) }); constraints.value.push(created); notify('已创建不可排班时段'); } catch (error) { notify(error.message); } return; } if (overlapsConstraint(state.employee.id, state.date, startTime, endTime)) return notify('该时间段及前后 30 分钟被约束为不可排班'); try { const created = await api('/api/shifts', { method: 'POST', body: JSON.stringify({ employee_id: state.employee.id, role: state.employee.role, date: state.date, start_time: startTime, end_time: endTime }) }); shifts.value.push(created); quarterShifts.value.push(created); selectShift(created); notify('已拖动新增班次'); } catch (error) { notify(error.message); } }

function beginDemandPointer(event, point, index) {
  if (event.button !== 0 || demandSaving.value || generating.value || demandDragState.value) return;
  const rect = event.currentTarget.closest('svg').getBoundingClientRect();
  const { date, role, start, end } = demandSelection.value;
  const inside = date === point.date && role === point.role && start !== null &&
    index >= Math.min(start, end) && index <= Math.max(start, end);
  const adjust = inside && demandAdjustFields.value.length > 0;
  if (!adjust) demandSelection.value = { date: point.date, role: point.role, start: index, end: index };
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

function beginPointer(event, shift, mode = 'move') {
  if (generating.value) return notify('生成期间当前周只读');
  if (event.button !== 0) return;
  if (constraintMode.value) { notify('约束模式已开启，请先关闭后调整班次'); return; }

  const cell = event.currentTarget.closest('.day-cell');
  if (!cell) return;
  selectShift(shift);
  dragState.value = { mode, shift, startX: event.clientX, cellWidth: cell.getBoundingClientRect().width, startMinutes: timeValue(shift.start_time), endMinutes: timeValue(shift.end_time), preview: { ...shift } };
  window.addEventListener('pointermove', movePointer);
  window.addEventListener('pointerup', endPointer, { once: true });
}
function beginConstraintPointer(event, item, mode = 'move') { if (generating.value) return notify('生成期间当前周只读'); if (event.button !== 0) return; event.stopPropagation(); const cell = event.currentTarget.closest('.day-cell'); if (!cell) return; breakDragState.value = { mode, constraint: item, startX: event.clientX, cellWidth: cell.getBoundingClientRect().width, startMinutes: timeValue(item.start_time), endMinutes: timeValue(item.end_time), preview: { ...item } }; window.addEventListener('pointermove', moveConstraintPointer); window.addEventListener('pointerup', endConstraintPointer, { once: true }); }
function moveConstraintPointer(event) { const state = breakDragState.value; if (!state?.constraint) return; const delta = snap((event.clientX - state.startX) / state.cellWidth * timelineSpan.value); let start = state.startMinutes; let end = state.endMinutes; if (state.mode === 'resize-start') start = Math.min(end - 15, Math.max(timelineStartMinutes.value, state.startMinutes + delta)); else if (state.mode === 'resize-end') end = Math.max(start + 15, Math.min(timelineEndMinutes.value, state.endMinutes + delta)); else { const duration = state.endMinutes - state.startMinutes; start = Math.max(timelineStartMinutes.value, Math.min(timelineEndMinutes.value - duration, state.startMinutes + delta)); end = start + duration; } state.preview = { ...state.constraint, start_time: joinDateTime(state.constraint.date, start), end_time: joinDateTime(state.constraint.date, end) }; const index = constraints.value.findIndex(item => item.id === state.constraint.id); if (index >= 0) constraints.value[index] = state.preview; }
async function endConstraintPointer() { window.removeEventListener('pointermove', moveConstraintPointer); const state = breakDragState.value; breakDragState.value = null; if (!state?.constraint) return; try { const saved = await api(`/api/constraints/${state.constraint.id}`, { method: 'PATCH', body: JSON.stringify({ start_time: state.preview.start_time, end_time: state.preview.end_time }) }); const index = constraints.value.findIndex(item => item.id === saved.id); if (index >= 0) constraints.value[index] = saved; notify('不可排班时段已调整'); } catch (error) { const index = constraints.value.findIndex(item => item.id === state.constraint.id); if (index >= 0) constraints.value[index] = state.constraint; notify(error.message); } }
function addBreak(shift) { const start = timeValue(shift.start_time); const end = timeValue(shift.end_time); if (end - start < 90) return notify('班次至少需要在休息前后各保留 30 分钟'); const breakStart = start + 60; const breakEnd = breakStart + 30; if (end - breakEnd < 30) return notify('休息时间必须距离班次结束至少 30 分钟'); const updated = { ...shift, break_start: joinDateTime(shift.date, breakStart), break_end: joinDateTime(shift.date, breakEnd) }; replaceShift(updated); api(`/api/shifts/${shift.id}`, { method: 'PATCH', body: JSON.stringify({ break_start: updated.break_start, break_end: updated.break_end }) }).then(replaceShift).then(() => notify('已添加 30 分钟休息')).catch(error => { replaceShift(shift); notify(error.message); }); }
async function removeBreak(shift) { const updated = { ...shift, break_start: null, break_end: null }; replaceShift(updated); try { const saved = await api(`/api/shifts/${shift.id}`, { method: 'PATCH', body: JSON.stringify({ break_start: null, break_end: null }) }); replaceShift(saved); notify('休息时段已移除'); } catch (error) { replaceShift(shift); notify(error.message); } }
function beginBreakPointer(event, shift, mode = 'move') { if (event.button !== 0) return; event.stopPropagation(); const cell = event.currentTarget.closest('.day-cell'); if (!cell || !shift.break_start || !shift.break_end) return; breakDragState.value = { mode, shift, startX: event.clientX, cellWidth: cell.getBoundingClientRect().width, shiftStart: timeValue(shift.start_time), shiftEnd: timeValue(shift.end_time), breakStart: timeValue(shift.break_start), breakEnd: timeValue(shift.break_end), preview: { ...shift } }; window.addEventListener('pointermove', moveBreakPointer); window.addEventListener('pointerup', endBreakPointer, { once: true }); }
function moveBreakPointer(event) { const state = breakDragState.value; if (!state) return; const delta = snap((event.clientX - state.startX) / state.cellWidth * timelineSpan.value); let start = state.breakStart; let end = state.breakEnd; if (state.mode === 'resize-start') start = Math.min(end - 15, Math.max(state.shiftStart + 30, state.breakStart + delta)); else if (state.mode === 'resize-end') end = Math.max(start + 15, Math.min(state.shiftEnd - 30, state.breakEnd + delta)); else { const duration = state.breakEnd - state.breakStart; start = Math.max(state.shiftStart + 30, Math.min(state.shiftEnd - duration - 30, state.breakStart + delta)); end = start + duration; } state.preview = { ...state.shift, break_start: joinDateTime(state.shift.date, start), break_end: joinDateTime(state.shift.date, end) }; replaceShift(state.preview); }
async function endBreakPointer() { window.removeEventListener('pointermove', moveBreakPointer); const state = breakDragState.value; breakDragState.value = null; if (!state) return; const preview = state.preview; try { const saved = await api(`/api/shifts/${state.shift.id}`, { method: 'PATCH', body: JSON.stringify({ break_start: preview.break_start, break_end: preview.break_end }) }); replaceShift(saved); notify('休息时段已调整'); } catch (error) { replaceShift(state.shift); notify(error.message); } }
function movePointer(event) {
  if (!dragState.value) return;
  const state = dragState.value;
  const delta = snap((event.clientX - state.startX) / state.cellWidth * timelineSpan.value);
  let start = state.startMinutes;
  let end = state.endMinutes;
  if (state.mode === 'resize') end = Math.max(start + 15, snap(state.endMinutes + delta));
  else if (state.mode === 'resize-start') start = Math.min(end - 15, snap(state.startMinutes + delta));
  else { start = snap(state.startMinutes + delta); end = start + (state.endMinutes - state.startMinutes); }
  start = Math.max(timelineStartMinutes.value, Math.min(timelineEndMinutes.value, start));
  end = Math.min(timelineEndMinutes.value, Math.max(timelineStartMinutes.value, end));
  state.preview = { ...state.shift, start_time: joinDateTime(state.shift.date, start), end_time: joinDateTime(state.shift.date, end) };
}
async function endPointer() {
  window.removeEventListener('pointermove', movePointer);
  if (!dragState.value) return;
  const state = dragState.value;
  const preview = state.preview;
  dragState.value = null;
  if (!preview) return;
  if (overlapsConstraint(state.shift.employee_id, state.shift.date, preview.start_time, preview.end_time, null)) { notify('班次不能进入不可排班时段及其前后 30 分钟'); return; }
  replaceShift(preview);
  if (preview.start_time === state.shift.start_time && preview.end_time === state.shift.end_time) return;
  try { const updated = await api(`/api/shifts/${state.shift.id}`, { method: 'PATCH', body: JSON.stringify({ start_time: preview.start_time, end_time: preview.end_time, manager_adjusted: true, locked: true }) }); replaceShift(updated); notify('班次已调整并锁定'); } catch (error) { replaceShift(state.shift); notify(error.message); }
}
async function toggleLock(shift) { try { const updated = await api(`/api/shifts/${shift.id}`, { method: 'PATCH', body: JSON.stringify({ locked: !shift.locked }) }); replaceShift(updated); notify(updated.locked ? '班次已锁定' : '已解除锁定'); } catch (error) { notify(error.message); } }
async function deleteShift(shift) { if (!window.confirm(`删除 ${displayShiftTime(shift)} 班次？`)) return; try { await api(`/api/shifts/${shift.id}`, { method: 'DELETE' }); } catch (error) { notify(`删除失败：${error.message}`); return; } shifts.value = shifts.value.filter(item => item.id !== shift.id); quarterShifts.value = quarterShifts.value.filter(item => item.id !== shift.id); selectedShiftId.value = null; notify('班次已删除'); }
async function addShift(rowEmployee = null, rowDate = null) { if (constraintMode.value) return notify('禁排模式下请在员工日期格中拖动创建不可排班时段'); const employee = rowEmployee || employees.value.find(item => item.id === selectedEmployeeId.value) || selectedEmployee.value || employees.value[0]; if (!employee) return notify('请先选择员工'); const date = rowDate || selectedDate.value; const startTime = `${date}T09:00`; const endTime = `${date}T17:00`; if (overlapsConstraint(employee.id, date, startTime, endTime)) return notify('该时间段及前后 30 分钟被约束为不可排班'); const created = await api('/api/shifts', { method: 'POST', body: JSON.stringify({ employee_id: employee.id, role: employee.role, date, start_time: startTime, end_time: endTime }) }); shifts.value.push(created); quarterShifts.value.push(created); selectShift(created); notify(`已为 ${employee.name} 新增班次`); }
function openEmployeeEditor(employee) { editingEmployeeId.value = employee.id; employeeDraft.value = { ...employee }; showEmployeeModal.value = true; }
function closeEmployeeEditor() { showEmployeeModal.value = false; editingEmployeeId.value = null; employeeDraft.value = { name: '', role: '普通伙伴', employment_type: '兼职', hourly_rate: 22, target_hours: 32, max_hours: 40, quarter_target_hours: 416, min_hours: 0, skill_level: '中级' }; }
async function saveEmployeeForm() { if (!employeeDraft.value.name.trim()) return notify('请填写员工姓名'); if (editingEmployeeId.value) { const updated = await api(`/api/employees/${editingEmployeeId.value}`, { method: 'PATCH', body: JSON.stringify(employeeDraft.value) }); const index = employees.value.findIndex(item => item.id === updated.id); if (index >= 0) employees.value[index] = updated; closeEmployeeEditor(); notify('员工资料已更新'); return; } const created = await api('/api/employees', { method: 'POST', body: JSON.stringify(employeeDraft.value) }); employees.value.push(created); closeEmployeeEditor(); notify('员工已添加'); }
async function updateDemand(demand, field, value) { const updated = await api(`/api/demands/${demand.id}`, { method: 'PATCH', body: JSON.stringify({ [field]: Number(value) }) }); const index = demands.value.findIndex(item => item.id === updated.id); if (index >= 0) demands.value[index] = updated; }
async function saveSettings() {
  if (businessHoursDraft.value.some(item => !item.opening_time || !item.closing_time || item.opening_time >= item.closing_time)) return notify('每日营业时间必须有效，且开始时间早于结束时间');
  if (!Number.isInteger(Number(settingsDraft.value.buffer_minutes ?? 30)) || Number(settingsDraft.value.buffer_minutes ?? 30) < 0 || Number(settingsDraft.value.buffer_minutes ?? 30) % 15) return notify('禁排缓冲必须为非负15分钟倍数');
  store.value = await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ ...settingsDraft.value, business_hours: businessHoursDraft.value }) });
  await load();
  notify('门店设置已保存');
}
function resetTemplateDraft() { templateDraft.value = { name: '', category: '固定时长', role_scope: '', employment_type_scope: '', start_time: '09:00', end_time: '17:00', duration_minutes: 480, break_minutes: 30, priority: 50, enabled: true }; }
async function saveTemplateForm() {
  try {
    const start = clockMinutes(templateDraft.value.start_time); const end = clockMinutes(templateDraft.value.end_time);
    if (end <= start) return notify('模板结束时间必须晚于开始时间');
    const payload = { ...templateDraft.value, duration_minutes: end - start };
    const created = await api('/api/templates', { method: 'POST', body: JSON.stringify(payload) });
    templates.value.push(created); templates.value.sort((a, b) => Number(b.priority) - Number(a.priority) || String(a.name).localeCompare(String(b.name)));
    showTemplateForm.value = false; resetTemplateDraft(); notify('班次模板已保存');
  } catch (error) { notify(error.message); }
}
async function toggleTemplate(template) {
  try {
    const updated = await api(`/api/templates/${template.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !template.enabled }) });
    const index = templates.value.findIndex(item => item.id === updated.id); if (index >= 0) templates.value[index] = updated;
    notify(updated.enabled ? '模板已启用' : '模板已停用');
  } catch (error) { notify(error.message); }
}
async function openGenerationCheck() {
  if (generating.value) return;
  try {
    preflight.value = await api(`/api/preflight?week=${weekStart.value}`);
    showPreflight.value = true;
  } catch (error) { notify(`生成前检查失败：${error.message}`); }
}
function startGenerationPoller() {
  clearInterval(generationPoller);
  generationPoller = setInterval(async () => {
    try { const status = await api(`/api/generate/status?week=${weekStart.value}`); generationStage.value = status.stage || '求解中'; generationElapsed.value = Number(status.elapsedMs || generationElapsed.value); generationRunId.value = status.runId || generationRunId.value; } catch { /* status endpoint is optional during legacy runs */ }
  }, 700);
}
async function cancelGeneration() {
  try { await api('/api/generate/cancel', { method: 'POST', body: JSON.stringify({ weekStart: weekStart.value, runId: generationRunId.value }) }); notify('已请求取消，正在恢复原班表'); } catch (error) { notify(`取消失败：${error.message}`); }
}
async function restoreGeneration() {
  try { await api('/api/generate/restore', { method: 'POST', body: JSON.stringify({ weekStart: weekStart.value, runId: generationRunId.value }) }); await load(); generationResult.value = null; notify('已恢复生成前班表'); } catch (error) { notify(`恢复失败：${error.message}`); }
}
async function confirmGeneration() {
  if (generating.value) return;
  const snapshot = JSON.stringify(shifts.value);
  generationResult.value = null; generating.value = true; showPreflight.value = false; generationStage.value = '正在保存输入快照'; generationElapsed.value = 0; startGenerationPoller();
  try {
    const result = await api('/api/generate', { method: 'POST', body: JSON.stringify({ weekStart: weekStart.value }) });
    generationRunId.value = result.runId || generationRunId.value;
    generationResult.value = { ...result, beforeSnapshot: snapshot };
    if (result.committed) {
      shifts.value = (result.shifts || []).filter(item => item.date >= weekStart.value && item.date <= addDays(weekStart.value, 6));
      quarterShifts.value = quarterShifts.value.filter(item => item.date < weekStart.value || item.date > addDays(weekStart.value, 6)).concat(shifts.value);
      selectedShiftId.value = null;
      const gapCount = (result.gaps || []).reduce((sum, item) => sum + Number(item.gap || 0), 0);
      notify(gapCount ? `已生成班表，最低需求仍缺 ${gapCount} 人次` : '已生成整周班表');
    } else notify(result.status === 'cancelled' ? '生成已取消，原班表保持不变' : (result.message || '生成未提交，原班表保持不变'));
  } catch (error) { generationResult.value = { error: error.message, beforeSnapshot: snapshot }; notify(error.message); }
  finally { generating.value = false; generationStage.value = ''; clearInterval(generationPoller); }
}
async function generateSchedule() { await openGenerationCheck(); }
async function restoreLocalSnapshot() { try { await api('/api/generate/restore', { method: 'POST', body: JSON.stringify({ weekStart: weekStart.value, runId: generationResult.value?.runId || generationRunId.value }) }); await load(); generationResult.value = null; notify('已恢复生成前班表'); } catch { try { const before = generationResult.value?.beforeSnapshot; if (before) { shifts.value = JSON.parse(before); generationResult.value = null; notify('已恢复本地快照，数据库恢复接口暂不可用'); } } catch { notify('恢复快照失败，请重新加载'); } } }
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
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('keyup', curves.release);
  window.addEventListener('blur', resetDemandInteraction);
  document.addEventListener('visibilitychange', onVisibilityChange);
});
onUnmounted(() => {
  clearInterval(generationPoller);
  resetDemandInteraction();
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
        <button :class="['nav-item', { active: view === 'dashboard' }]" @click="view = 'dashboard'"><span>⌂</span>总览</button>
        <button :class="['nav-item', { active: view === 'schedule' }]" @click="view = 'schedule'"><span>▦</span>周排班</button>
        <button :class="['nav-item', { active: view === 'employees' }]" @click="view = 'employees'"><span>♙</span>员工管理</button>
        <button :class="['nav-item', { active: view === 'requirements' }]" @click="view = 'requirements'"><span>⌁</span>岗位需求</button>
        <button :class="['nav-item', { active: view === 'templates' }]" @click="view = 'templates'"><span>◫</span>班次模板</button>
        <button :class="['nav-item', { active: view === 'quarter' }]" @click="view = 'quarter'"><span>▥</span>季度统计</button>
      </nav>
      <div class="sidebar-label">设置</div>
      <nav class="nav-list"><button :class="['nav-item', { active: view === 'settings' }]" @click="view = 'settings'"><span>⚙</span>门店设置</button></nav>
      <div class="sidebar-bottom"><div class="connection-dot"></div><div><strong>本地工作区</strong><span>数据库已连接</span></div></div>
    </aside>

    <main class="main-content">
      <header class="topbar"><div class="breadcrumbs"><span>{{ store.name }}</span><i>/</i><strong>{{ view === 'schedule' ? '周排班' : view === 'employees' ? '员工管理' : view === 'requirements' ? '岗位需求' : view === 'settings' ? '门店设置' : view === 'quarter' ? '季度统计' : '总览' }}</strong></div><div class="topbar-actions"><span class="save-state">● 自动保存</span><button class="avatar">店</button></div></header>
      <div v-if="busy" class="loading"><div class="spinner"></div>正在载入本地数据</div>
      <template v-else>
        <section v-if="view === 'dashboard'" class="page-section"><div class="page-heading"><div><p class="eyebrow">门店概览</p><h1>今天的排班准备得怎么样？</h1><p class="subtle">查看本周班表、人员工时和仍需关注的需求。</p></div><button class="primary-button" @click="view = 'schedule'">查看周排班 <span>→</span></button></div><div class="metric-grid"><div class="metric-card"><span>本周班次</span><strong>{{ shifts.length }}</strong><small>已锁定 {{ lockedCount }} 个</small></div><div class="metric-card"><span>排班工时</span><strong>{{ totalHours.toFixed(1) }}h</strong><small>覆盖 {{ employees.length }} 位员工</small></div><div class="metric-card"><span>预计人工成本</span><strong>¥{{ totalCost.toFixed(0) }}</strong><small>按当前时薪估算</small></div><div class="metric-card warning"><span>需求关注</span><strong>{{ demands.length }}</strong><small>等待算法生成建议</small></div></div><div class="dashboard-grid"><div class="panel"><div class="panel-header"><div><h2>本周排班</h2><p>快速查看员工班次分布</p></div><button class="text-button" @click="view = 'schedule'">打开排班 →</button></div><div class="mini-roster"><div v-for="employee in employeeHours.slice(0, 5)" :key="employee.id" class="mini-roster-row"><div class="employee-badge" :style="{ background: roleBackgrounds[employee.role], color: roleColor(employee.role) }">{{ initials(employee.name) }}</div><div class="mini-roster-info"><strong>{{ employee.name }}</strong><span>{{ employee.role }}</span></div><div class="mini-roster-bar"><div :style="{ width: `${Math.min(100, employee.hours / Math.max(employee.target_hours, 1) * 100)}%`, background: roleColor(employee.role) }"></div></div><b>{{ employee.hours.toFixed(1) }}h</b></div></div></div><div class="panel"><div class="panel-header"><div><h2>排班提醒</h2><p>需要经理确认的事项</p></div></div><div class="notice-list"><div class="notice"><span class="notice-icon amber">!</span><div><strong>自动排班尚未运行</strong><p>当前界面用于人工编辑和体验流程。</p></div></div><div class="notice"><span class="notice-icon blue">↗</span><div><strong>已保留 {{ lockedCount }} 个班次</strong><p>重新生成时将保留经理锁定的班次。</p></div></div></div></div></div></section>

        <section v-else-if="view === 'schedule'" class="page-section schedule-page"><div class="page-heading schedule-heading"><div><p class="eyebrow">排班工作区</p><h1>周排班</h1><p class="subtle">拖动班次卡片调整时间，所有修改按 15 分钟吸附。</p></div><div class="heading-actions"></div></div><div class="metric-grid compact"><div class="metric-card"><span>排班工时</span><strong>{{ totalHours.toFixed(1) }}h</strong><small>目标工时的人工编辑结果</small></div><div class="metric-card"><span>员工人数</span><strong>{{ employees.length }}</strong><small>本周已安排 {{ new Set(shifts.map(item => item.employee_id)).size }} 人</small></div><div class="metric-card"><span>锁定班次</span><strong>{{ lockedCount }}</strong><small>重新生成时保留</small></div><div class="metric-card"><span>预计人工成本</span><strong>¥{{ totalCost.toFixed(0) }}</strong><small>按当前时薪和已排班工时计算</small></div></div><div class="schedule-toolbar"><div class="week-controls"><button class="icon-button" @click="cycleWeek(-1)">‹</button><button class="date-button" @click="weekStart = monday(new Date()); selectedDate = weekStart; load()">本周</button><button class="icon-button" @click="cycleWeek(1)">›</button><strong>{{ dateLabel(weekStart) }} — {{ dateLabel(days[6]) }}</strong><label v-if="viewMode === 'day'" class="date-jump">跳转到 <input v-model="selectedDate" type="date" @change="jumpToDate(selectedDate)" /></label></div><div class="view-switch"><button :class="{ selected: viewMode === 'week' }" @click="viewMode = 'week'">周视图</button><button :class="{ selected: viewMode === 'day' }" @click="viewMode = 'day'">日视图</button></div></div><div class="weekday-switcher"><button v-for="day in days" :key="day" :class="{ selected: day === selectedDate }" @click="selectDay(day)">{{ weekday(day) }}<small>{{ dateLabel(day) }}</small></button></div><div class="schedule-layout"><div class="schedule-card"><div class="schedule-scroll"><div :class="['schedule-grid', { 'day-mode': viewMode === 'day' }]" :style="{ '--visible-days': visibleDays.length }"><div class="grid-corner">员工 / 班次</div><button v-for="day in visibleDays" :key="day" class="day-header" :class="{ selected: day === selectedDate, 'has-axis': viewMode === 'day' }" @click="selectDay(day)"><template v-if="viewMode === 'week'"><span>{{ weekday(day) }}</span><strong>{{ dateLabel(day) }}</strong><small>{{ demandFor(day).length ? `需求 ${demandFor(day)[0].target}–${demandFor(day)[0].maximum}${demandGapCount(day) ? ` · 缺 ${demandGapCount(day)}` : ''}` : '暂无需求' }}</small></template><div v-if="viewMode === 'day'" class="timeline-axis"><span v-for="(label, index) in timelineLabels" :key="label" :class="{ 'axis-near-end': timelineEndMinutes % 60 !== 0 && index === timelineLabels.length - 2, 'axis-end': index === timelineLabels.length - 1 }" :style="{ left: `${timelineX(label, 100)}%` }">{{ label }}</span></div></button><template v-if="viewMode === 'day'"><div class="grid-corner demand-corner"><strong>岗位需求</strong><select v-model="demandRoleFilter" @click.stop><option value="所有伙伴">所有伙伴</option><option value="全部岗位">全部岗位</option><option v-for="role in demandRoles.filter(role => role !== '所有伙伴' && role !== '全部岗位')" :key="role">{{ role }}</option></select><DemandSeries compact :selected="demandAdjustFields" @toggle="curves.toggle" @clear="curves.clear" /></div><div v-for="day in visibleDays" :key="`demand-${day}`" :class="['day-demand-cell', { 'has-gap': demandGapCount(day) > 0 }]"><svg viewBox="0 0 1000 90" preserveAspectRatio="none"><rect v-for="gapPoint in demandPointsForFilter(day, demandRoleFilter)" :key="`gap-${gapPoint.id}`" :x="demandPointXFor(demandPointsForFilter(day, demandRoleFilter).indexOf(gapPoint), demandPointsForFilter(day, demandRoleFilter))" :width="Math.max(1, demandPointEndX(demandPointsForFilter(day, demandRoleFilter).indexOf(gapPoint), demandPointsForFilter(day, demandRoleFilter)) - demandPointXFor(demandPointsForFilter(day, demandRoleFilter).indexOf(gapPoint), demandPointsForFilter(day, demandRoleFilter)))" height="90" :class="['demand-gap-region', { 'active': demandHasGap(gapPoint) }]" /><path :d="demandPath('minimum', demandPointsForFilter(day, demandRoleFilter), 1000, 90)" fill="none" stroke="#98a1b0" stroke-width="2" stroke-linejoin="miter" /><path :d="demandPath('maximum', demandPointsForFilter(day, demandRoleFilter), 1000, 90)" fill="none" stroke="#e0a24d" stroke-width="2" stroke-linejoin="miter" /><path :d="demandPath('target', demandPointsForFilter(day, demandRoleFilter), 1000, 90)" fill="none" stroke="#6159dc" stroke-width="3" stroke-linejoin="miter" /><path :d="demandPath('actual', demandPointsForFilter(day, demandRoleFilter).map(point => ({ ...point, actual: demandActual(point) })), 1000, 90)" fill="none" stroke="#10a875" stroke-width="2" stroke-dasharray="5 3" stroke-linejoin="miter" /><rect v-for="(point, pointIndex) in demandPointsForFilter(day, demandRoleFilter)" :key="point.id" :x="demandPointXFor(pointIndex, demandPointsForFilter(day, demandRoleFilter))" :width="Math.max(1, demandPointEndX(pointIndex, demandPointsForFilter(day, demandRoleFilter)) - demandPointXFor(pointIndex, demandPointsForFilter(day, demandRoleFilter)))" height="90" class="demand-hit-area" :class="{ 'range-only': !demandAdjustFields.length }" @pointerdown="beginDemandPointer($event, point, pointIndex)" /></svg><div class="day-demand-selection" :style="dayDemandSelectionStyle(day)"><strong>{{ selectedDemandRangeLabel }}</strong></div></div></template><template v-for="employee in employees" :key="employee.id"><div class="employee-row-label" :class="{ selected: employee.id === selectedEmployeeId }" :style="{ height: `${employeeRowHeight(employee.id)}px` }" @click="selectEmployee(employee)"><button class="employee-toggle" :class="{ disabled: viewMode === 'week' ? days.every(day => employeeDisabled(employee.id, day)) : employeeDisabled(employee.id, selectedDate) }" :title="viewMode === 'week' ? '切换整周排班' : '切换当天排班'" @click.stop="toggleEmployeeAvailability(employee)"><i></i></button><span class="employee-badge" :style="{ background: roleBackgrounds[employee.role], color: roleColor(employee.role) }">{{ initials(employee.name) }}</span><span><strong>{{ employee.name }}</strong><small>{{ employee.role }} · {{ (employeeHours.find(item => item.id === employee.id)?.hours || 0).toFixed(1) }}h</small></span></div><div v-for="day in visibleDays" :key="`${employee.id}-${day}`" class="day-cell" :class="{ 'drop-target': weekDropTarget && weekDropTarget.employeeId === employee.id && weekDropTarget.date === day }" :style="{ height: `${employeeRowHeight(employee.id)}px` }" @dblclick="viewMode === 'day' && addShift(employee, day)" @dragover.prevent @dragenter.prevent="setWeekDropTarget(employee, day)" @dragleave="clearWeekDropTarget" @drop.prevent="dropWeekShift(employee, day)" @pointerdown="viewMode === 'day' && beginCreatePointer($event, employee, day)"><div class="hour-lines"><i v-for="line in 6" :key="line" :style="{ left: `${line * 16.66}%` }"></i></div><div v-if="viewMode === 'day'" v-for="(constraint, constraintIndex) in constraintsFor(employee.id, day)" :key="constraint.id" class="constraint-card" :style="constraintStyle(constraint, constraintIndex)" @pointerdown.stop="beginConstraintPointer($event, constraint)"><button class="constraint-handle start" @pointerdown.stop="beginConstraintPointer($event, constraint, 'resize-start')"></button><span>不可排班</span><button class="constraint-handle end" @pointerdown.stop="beginConstraintPointer($event, constraint, 'resize-end')"></button></div><div v-if="createPreview && createPreview.employeeId === employee.id && createPreview.date === day" :class="[createPreview.type === 'constraint' ? 'constraint-card preview-constraint' : 'shift-card preview-shift']" :style="createPreview.type === 'constraint' ? constraintStyle({ start_time: joinDateTime(day, createPreview.start), end_time: joinDateTime(day, createPreview.end) }) : shiftStyle({ role: employee.role, start_time: joinDateTime(day, createPreview.start), end_time: joinDateTime(day, createPreview.end) })"><div class="shift-color"></div></div><div v-for="(shift, shiftIndex) in shiftsFor(employee.id, day)" :key="shift.id" class="shift-card" :class="{ selected: shift.id === selectedShiftId, locked: shift.locked, 'week-dragging': weekDragShift && weekDragShift.id === shift.id }" :style="shiftStyle(renderedShift(shift), shiftIndex)" :draggable="viewMode === 'week'" @click.stop="selectShift(shift)" @dragstart="beginWeekShiftDrag($event, shift)" @dragend="weekDragShift = null; weekDropTarget = null" @pointerdown.stop="viewMode === 'day' && beginPointer($event, shift)"><button v-if="viewMode === 'day'" class="resize-start-handle" title="调整开始时间" @pointerdown.stop="beginPointer($event, shift, 'resize-start')"></button><div class="shift-color"></div><div class="shift-content"><strong>{{ timeLabel(renderedShift(shift).start_time) }}–{{ timeLabel(renderedShift(shift).end_time) }}</strong><span>{{ shift.role }} <em>{{ lockGlyph(shift) }}</em></span></div><div v-if="viewMode === 'day' && renderedShift(shift) && renderedShift(shift).break_start" class="break-bar" :style="shiftBreakStyle(renderedShift(shift))" @pointerdown.stop="beginBreakPointer($event, shift)"><button class="break-handle start" @pointerdown.stop="beginBreakPointer($event, shift, 'resize-start')"></button><span>休息</span><button class="break-handle end" @pointerdown.stop="beginBreakPointer($event, shift, 'resize-end')"></button></div><button v-if="viewMode === 'day'" class="resize-handle" title="调整结束时间" @pointerdown.stop="beginPointer($event, shift, 'resize')"></button></div></div></template></div></div></div><aside class="detail-panel"><div class="detail-panel-toolbar"><label class="constraint-toggle"><span>编辑模式</span><button :class="{ enabled: constraintMode }" @click="constraintMode = !constraintMode"><i></i>{{ constraintMode ? '禁排' : '排班' }}</button></label><div class="detail-toolbar-actions"><button class="primary-button" :disabled="generating" @click="openGenerationCheck">{{ generating ? '生成中…' : '生成班表' }}</button></div></div><div v-if="selectedShift" class="detail-content"><div class="detail-heading"><div><span class="detail-kicker">班次属性</span><h3>{{ selectedShift.role }}</h3><p>{{ selectedEmployee?.name }}</p></div><button class="close-button" @click="selectedShiftId = null; shiftDraft = null">×</button></div><div class="property-form" v-if="shiftDraft"><label>员工<select v-model="shiftDraft.employee_id"><option v-for="employee in employees" :key="employee.id" :value="employee.id">{{ employee.name }}</option></select></label><label>岗位<select v-model="shiftDraft.role"><option v-for="role in roles" :key="role">{{ role }}</option></select></label><label>日期<input v-model="shiftDraft.date" type="date" /></label><div class="detail-time-group"><span>工作时间</span><div class="detail-time-pair"><input v-model="shiftDraft.start_time" type="time" step="900" aria-label="工作开始时间" /><b>—</b><input v-model="shiftDraft.end_time" type="time" step="900" aria-label="工作结束时间" /></div></div><div class="detail-time-group"><span>休息时间</span><div class="detail-time-pair"><input v-model="shiftDraft.break_start" type="time" step="900" placeholder="无" aria-label="休息开始时间" /><b>—</b><input v-model="shiftDraft.break_end" type="time" step="900" placeholder="无" aria-label="休息结束时间" /></div></div><div class="detail-edit-note">保存后按服务端规则校验，手动调整会自动锁定班次。</div><button class="primary-button full" @click="applyShiftDraft">应用班次修改</button></div><div v-if="selectedShiftConstraints.length" class="detail-block conflict-block"><label>禁排冲突</label><div v-for="item in selectedShiftConstraints" :key="item.id"><strong>{{ timeLabel(item.start_time) }}–{{ timeLabel(item.end_time) }}</strong><small>含缓冲窗口 {{ minutesToTime(Math.max(timelineStartMinutes, timeValue(item.start_time) - Number(store.buffer_minutes || 30))) }}–{{ minutesToTime(Math.min(timelineEndMinutes, timeValue(item.end_time) + Number(store.buffer_minutes || 30))) }} · {{ item.reason }}</small></div></div><div class="detail-block"><label>状态</label><span :class="['status-pill', selectedShift.locked ? 'green' : 'gray']">{{ selectedShift.locked ? '已锁定 · 生成时保留' : '可重排' }}</span></div><div class="detail-actions"><button class="secondary-button full" @click="selectedShift.break_start ? removeBreak(selectedShift) : addBreak(selectedShift)">{{ selectedShift.break_start ? '移除休息' : '＋ 添加休息' }}</button><button class="secondary-button full" @click="toggleLock(selectedShift)">{{ selectedShift.locked ? '解除锁定' : '锁定班次' }}</button><button class="danger-button full" @click="deleteShift(selectedShift)">删除班次</button></div></div><div v-else-if="selectedDemandPoints.length" class="detail-content"><div class="detail-heading"><div><span class="detail-kicker">需求选区</span><h3>{{ demandSelection.role }}</h3><p>{{ selectedDemandPoints[0].start_time }}–{{ selectedDemandPoints[selectedDemandPoints.length - 1].end_time }}</p></div></div><div class="selection-stats"><span>实际 {{ selectedDemandActual }}</span><span>缺口 {{ selectedDemandGap }}</span></div><button class="primary-button full" :disabled="!demandAdjustFields.length || demandSaving" @click="applyDemandDraft">应用需求修改</button></div><div v-else class="detail-content detail-empty"><span class="empty-icon">⌁</span><h3>选择班次或需求区间</h3><p>可通过属性面板完成精确编辑，冲突会显示在下方。</p></div><div class="conflict-panel"><div class="conflict-panel-head"><div><strong>冲突与缺口</strong><small>{{ conflictItems.length ? `${conflictItems.length} 项待处理` : '当前没有冲突' }}</small></div><select v-model="conflictFilter"><option value="all">全部</option><option value="禁排重叠">禁排重叠</option><option value="最低需求缺口">最低需求缺口</option><option value="最高工时超限">最高工时超限</option></select></div><button v-for="item in filteredConflicts.slice(0, 12)" :key="item.key" class="conflict-row" @click="locateConflict(item)"><span class="status-pill red">{{ item.type }}</span><span><strong>{{ item.date }} · {{ item.employee }}</strong><small>{{ item.detail }}</small></span></button><p v-if="!filteredConflicts.length" class="empty-conflicts">没有需要处理的冲突。</p></div></aside></div></section>

        <section v-else-if="view === 'quarter'" class="page-section"><div class="page-heading"><div><p class="eyebrow">周期分析</p><h1>季度统计</h1><p class="subtle">统计范围为 {{ dateLabel(quarter.start_date) }} 至 {{ dateLabel(quarter.end_date) }}，周期 {{ quarter.length_weeks }} 周。</p></div><button class="secondary-button" @click="view = 'settings'">调整季度设置</button></div><div class="metric-grid"><div class="metric-card"><span>季度排班工时</span><strong>{{ quarterTotalHours.toFixed(1) }}h</strong><small>所有员工实际排班工时</small></div><div class="metric-card"><span>季度目标工时</span><strong>{{ quarterTargetHours.toFixed(1) }}h</strong><small>员工季度目标合计</small></div><div class="metric-card"><span>整体完成率</span><strong>{{ quarterAverageProgress.toFixed(1) }}%</strong><small>按季度目标计算</small></div><div class="metric-card"><span>预计人工成本</span><strong>¥{{ quarterTotalCost.toFixed(0) }}</strong><small>按当前时薪估算</small></div></div><div class="panel quarter-panel"><div class="panel-header"><div><h2>员工季度工时</h2><p>实际工时会随班次编辑实时更新，季度目标在员工资料中设置。</p></div></div><div class="quarter-list"><div v-for="employee in quarterStats" :key="employee.id" class="quarter-row"><div class="table-person"><span class="employee-badge" :style="{ background: roleBackgrounds[employee.role], color: roleColor(employee.role) }">{{ initials(employee.name) }}</span><span><strong>{{ employee.name }}</strong><small>{{ employee.role }}</small></span></div><div class="quarter-progress"><div class="quarter-progress-label"><span>{{ employee.hours.toFixed(1) }}h / {{ employee.target.toFixed(1) }}h</span><b>{{ employee.progress.toFixed(1) }}%</b></div><div class="quarter-progress-track"><i :style="{ width: `${employee.progress}%`, background: roleColor(employee.role) }"></i></div></div><strong class="quarter-cost">¥{{ employee.cost.toFixed(0) }}</strong></div></div></div></section>

        <section v-else-if="view === 'employees'" class="page-section"><div class="page-heading"><div><p class="eyebrow">人员资料</p><h1>员工管理</h1><p class="subtle">维护岗位、用工类型、时薪和本周工时目标。</p></div><button class="primary-button" @click="editingEmployeeId = null; showEmployeeModal = true">＋ 添加员工</button></div><div class="panel table-panel"><div class="table-toolbar"><label class="search-field"><span>⌕</span><input v-model="employeeSearch" placeholder="搜索员工姓名" aria-label="搜索员工姓名" /></label><span>{{ visibleEmployees.length }} / {{ employees.length }} 位员工</span></div><table><thead><tr><th>员工</th><th>岗位</th><th>用工类型</th><th>周目标</th><th>季度目标</th><th>本周排班</th><th>状态</th><th>操作</th></tr></thead><tbody><tr v-for="employee in visibleEmployees" :key="employee.id"><td><div class="table-person"><span class="employee-badge" :style="{ background: roleBackgrounds[employee.role], color: roleColor(employee.role) }">{{ initials(employee.name) }}</span><strong>{{ employee.name }}</strong></div></td><td><span class="role-tag" :style="{ color: roleColor(employee.role), background: roleBackgrounds[employee.role] }">{{ employee.role }}</span></td><td>{{ employee.employment_type }}</td><td>{{ employee.target_hours }}h / {{ employee.max_hours }}h</td><td>{{ employee.quarter_target_hours }}h</td><td><div class="hours-cell"><span>{{ employee.hours.toFixed(1) }}h</span><div><i :style="{ width: `${Math.min(100, employee.hours / Math.max(employee.target_hours, 1) * 100)}%`, background: roleColor(employee.role) }"></i></div></div></td><td><span class="status-pill green">可排班</span></td><td><div class="row-actions"><button class="row-action" @click="openEmployeeEditor(employee)">编辑</button><button class="row-action" @click="selectedShiftId = shifts.find(item => item.employee_id === employee.id)?.id || null; view = 'schedule'">班次</button><button class="row-action danger-text" @click="deactivateEmployee(employee)">移除</button></div></td></tr></tbody></table></div></section>

                <section v-else-if="view === 'requirements'" class="page-section"><DemandImport :week-start="weekStart" @imported="load" /><div class="page-heading"><div><p class="eyebrow">人力需求</p><h1>岗位需求</h1><p class="subtle">选择一天和一段时间，拖动需求折线快速调整人数。</p></div></div><div class="weekday-switcher requirements-week-switcher"><button class="icon-button" @click="cycleDemandDay(-1)">‹</button><button v-for="day in days" :key="day" :class="{ selected: day === demandVisualDate }" @click="selectDemandDay(day)">{{ weekday(day) }}<small>{{ dateLabel(day) }}</small></button><button class="icon-button" @click="cycleDemandDay(1)">›</button></div><div class="panel demand-visual-panel"><div class="demand-visual-toolbar"><div><strong>日需求折线图</strong><small>横线和竖线组成 15 分钟阶梯，拖动选中区间上下调整需求</small></div><div class="demand-filters"><input v-model="demandVisualDate" type="date" @change="jumpToDate(demandVisualDate)" /><select v-model="demandRoleFilter"><option v-for="role in demandRoles" :key="role">{{ role }}</option></select></div></div><div class="demand-role-switcher"><button v-for="role in demandRoles" :key="role" :class="{ selected: role === demandRoleFilter }" @click="demandRoleFilter = role">{{ role }}</button></div><DemandSeries :selected="demandAdjustFields" @toggle="curves.toggle" @clear="curves.clear" /><div class="demand-chart-wrap"><svg class="demand-chart" viewBox="0 0 1000 180" preserveAspectRatio="none"><line v-for="level in 6" :key="`h-${level}`" x1="0" :y1="demandPointY(level)" x2="1000" :y2="demandPointY(level)" class="demand-grid-line" /><line v-for="(label, index) in timelineLabels" :key="`v-${label}`" :x1="timelineX(label, 1000)" y1="0" :x2="timelineX(label, 1000)" y2="180" class="demand-grid-line vertical" /><rect v-if="demandSelection.start !== null" :x="demandSelectionRect().x" y="0" :width="demandSelectionRect().width" height="180" class="demand-selection" /><path :d="demandPath('minimum')" class="demand-line minimum" /><path :d="demandPath('maximum')" class="demand-line maximum" /><path :d="demandPath('target')" class="demand-line target" /><path :d="demandPath('actual', demandChartPointsWithActual)" class="demand-line actual" /><rect v-if="demandSelection.start !== null" :x="demandSelectionRect().x" y="0" :width="demandSelectionRect().width" height="180" class="demand-selection-strong" /><rect v-for="(point, index) in demandChartPoints" :key="point.id" :x="demandPointX(index)" :width="Math.max(1, demandPointEndX(index, demandChartPoints) - demandPointX(index))" height="180" class="demand-hit-area" :class="{ 'range-only': !demandAdjustFields.length }" @pointerdown="beginDemandPointer($event, point, index)" /></svg><div v-if="selectedDemandRangeLabel" class="demand-selection-summary">已选时段 {{ selectedDemandRangeLabel }} · {{ demandAdjustFields.length ? '上下拖动调整选中的曲线' : '未选择曲线，仅可框选时段' }}</div><div class="demand-chart-labels"><span v-for="label in timelineLabels" :key="label">{{ label }}</span></div></div><div class="demand-chart-legend"><span><i class="legend-min"></i>最低人数</span><span><i class="legend-target"></i>目标人数</span><span><i class="legend-max"></i>最大人数</span><span><i class="legend-actual"></i>实际提供</span><em>先选择曲线，再上下拖动选区</em></div></div><div class="panel requirements-panel"><div class="requirement-day-head"><strong>{{ weekday(demandVisualDate) }} {{ dateLabel(demandVisualDate) }}</strong><span>{{ demandFor(demandVisualDate).length }} 个 15 分钟时段</span></div><table><thead><tr><th>时间</th><th>岗位</th><th>最低</th><th>目标</th><th>最大</th></tr></thead><tbody><tr v-for="demand in demandFor(demandVisualDate)" :key="demand.id"><td>{{ demand.start_time }}–{{ demand.end_time }}</td><td><span class="role-tag" :style="{ color: roleColor(demand.role), background: roleBackgrounds[demand.role] }">{{ demand.role }}</span></td><td><input type="number" min="0" :value="demand.minimum" @change="updateDemand(demand, 'minimum', $event.target.value)" /></td><td><input type="number" min="0" :value="demand.target" @change="updateDemand(demand, 'target', $event.target.value)" /></td><td><input type="number" min="0" :value="demand.maximum" @change="updateDemand(demand, 'maximum', $event.target.value)" /></td></tr></tbody></table></div><div v-if="selectedDemandPoints.length" class="panel demand-selection-panel"><div class="panel-header"><div><h2>需求选区属性</h2><p>{{ demandSelection.date }} · {{ selectedDemandPoints[0].start_time }}–{{ selectedDemandPoints[selectedDemandPoints.length - 1].end_time }} · {{ demandSelection.role }}</p></div><span class="status-pill" :class="selectedDemandGap ? 'red' : 'green'">{{ selectedDemandGap ? `缺口 ${selectedDemandGap}` : '覆盖正常' }}</span></div><div class="selection-stats"><span>实际提供 {{ selectedDemandActual }} 人次</span><span>选中 {{ selectedDemandPoints.length }} 个15分钟点</span></div><div class="form-row demand-adjust-fields"><label v-for="field in demandAdjustFields" :key="field">{{ demandLabels[field] }}<input v-model.number="demandDraft[field]" type="number" min="0" /></label><small>当前调整：{{ demandAdjustFields.map(field => demandLabels[field]).join('、') || '未选择曲线' }}</small></div><button class="primary-button" :disabled="!demandAdjustFields.length || demandSaving" @click="applyDemandDraft">应用选中曲线</button></div></section>

                <section v-else-if="view === 'templates'" class="page-section"><div class="page-heading"><div><p class="eyebrow">班次配置</p><h1>班次模板</h1><p class="subtle">维护生成班表时优先参考的岗位班次模板。</p></div></div><Templates :data="{ templates }" @refresh="load" /></section>

        <section v-else-if="view === 'settings'" class="page-section"><div class="page-heading"><div><p class="eyebrow">门店配置</p><h1>门店设置</h1><p class="subtle">设置本地工作区的名称、营业时段和季度统计范围。</p></div><button class="primary-button" @click="saveSettings">保存设置 <span>✓</span></button></div><div class="settings-grid"><div class="panel form-panel"><div class="panel-header"><div><h2>基础信息</h2><p>这些信息会显示在班表标题和导出文件中。</p></div></div><label>门店名称<input v-model="settingsDraft.name" /></label><label>营业开始<input v-model="settingsDraft.opening_time" type="time" /></label><label>营业结束<input v-model="settingsDraft.closing_time" type="time" /></label><div class="form-row"><label>开店准备（分钟）<input v-model.number="settingsDraft.preparation_minutes" type="number" min="0" step="15" /></label><label>闭店收尾（分钟）<input v-model.number="settingsDraft.wrap_up_minutes" type="number" min="0" step="15" /></label><label>禁排缓冲（分钟）<input v-model.number="settingsDraft.buffer_minutes" type="number" min="0" step="15" /></label><label>开店双人覆盖（分钟）<input v-model.number="settingsDraft.opening_coverage_minutes" type="number" min="15" step="15" /></label><label>闭店双人覆盖（分钟）<input v-model.number="settingsDraft.closing_coverage_minutes" type="number" min="15" step="15" /></label></div><div class="setting-divider"></div><h3 class="form-section-title">每日营业时间</h3><p class="form-help">周五和周六可单独设置晚间延长营业时间。</p><div class="business-hours-list"><div v-for="hours in businessHoursDraft" :key="hours.weekday" class="business-hours-row"><strong>{{ ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][hours.weekday] }}</strong><label>开始<input v-model="hours.opening_time" type="time" /></label><label>结束<input v-model="hours.closing_time" type="time" /></label></div></div><h3 class="form-section-title">季度周期</h3><label>季度开始日期<input v-model="settingsDraft.quarter_start_date" type="date" /></label><label>季度周期长度（周）<input v-model.number="settingsDraft.quarter_length_weeks" type="number" min="1" max="52" step="1" /></label><p class="form-help">季度结束日期会根据开始日期和周期周数自动计算。</p></div><div class="panel form-panel"><div class="panel-header"><div><h2>工作区状态</h2><p>浏览器已连接本地排班服务。</p></div></div><div class="setting-status"><div><span class="connection-dot"></span><strong>本地数据库</strong><small>数据保存在 data/schedule.sqlite</small></div><div><span class="connection-dot purple"></span><strong>自动保存已开启</strong><small>员工、班次和需求修改会立即写入数据库</small></div><div><span class="connection-dot gray"></span><strong>本地自动排班已接入</strong><small>生成会保留锁定班次，人员不足时显示需求缺口</small></div></div><div class="shortcut-settings"><div class="panel-header"><div><h2>快捷键</h2><p>快捷键仅在输入框之外生效，可随时恢复默认值。</p></div><button class="text-button" @click="showShortcutSettings = !showShortcutSettings">{{ showShortcutSettings ? '收起' : '编辑' }}</button></div><div v-if="showShortcutSettings" class="shortcut-grid"><label>上一周<input v-model="shortcutDraft.previousWeek" maxlength="1" /></label><label>下一周<input v-model="shortcutDraft.nextWeek" maxlength="1" /></label><label>切换模式<input v-model="shortcutDraft.scheduleMode" maxlength="1" /></label><div class="shortcut-actions"><button class="secondary-button" @click="resetShortcuts">恢复默认</button><button class="primary-button" @click="saveShortcuts">保存快捷键</button></div></div><small>当前：{{ shortcutDraft.previousWeek }} / {{ shortcutDraft.nextWeek }} 切换周，{{ shortcutDraft.scheduleMode }} 切换排班与禁排模式，Ctrl/⌘+{{ shortcutDraft.save }} 保存属性。</small></div></div></div></section>
      </template>
    </main>

          <div v-if="showPreflight" class="modal-backdrop" @click.self="showPreflight = false"><div class="modal preflight-modal"><div class="modal-header"><div><span class="eyebrow">生成前检查</span><h2>确认生成本周班表</h2></div><button class="close-button" @click="showPreflight = false">×</button></div><div class="preflight-summary"><div v-for="check in (preflight?.checks || [])" :key="check.key || check.name" class="preflight-row"><span :class="['status-pill', check.status === 'error' ? 'red' : check.status === 'warning' ? 'amber' : 'green']">{{ check.status === 'error' ? '错误' : check.status === 'warning' ? '警告' : '通过' }}</span><strong>{{ check.label || check.name }}</strong><small>{{ check.detail || check.message || '' }}</small></div><div class="generation-priority"><strong>排班优化顺序</strong><span>模板优先 → 岗位类别均衡 → 目标需求上限 → 超额最小化 → 成本 → 总工时</span></div><div v-if="preflight?.summary" class="preflight-final-summary"><span>约束 {{ preflight.summary.constraints || 0 }}</span><span>锁定 {{ preflight.summary.locked || 0 }}</span><span>需求点 {{ preflight.summary.demands || 0 }}</span><span>可排员工 {{ preflight.summary.employees || 0 }}</span><span v-if="hasShiftDraftChanges" class="warning-text">有未保存班次修改</span></div></div><div class="modal-actions"><button class="secondary-button" @click="showPreflight = false">取消</button><button v-if="hasShiftDraftChanges" class="secondary-button" @click="applyShiftDraft">应用当前修改</button><button class="primary-button" :disabled="preflight?.status === 'error' || hasShiftDraftChanges" @click="confirmGeneration">确认生成</button></div></div></div>
      <div v-if="generating" class="generation-overlay"><div class="generation-card"><span class="eyebrow">整周自动排班</span><h2>{{ generationStage || '求解中…' }}</h2><p>当前周已只读，锁定班次和输入不会被修改。</p><div class="generation-progress"><i></i></div><small>已运行 {{ Math.round(generationElapsed / 1000) }} 秒</small><button class="secondary-button" @click="cancelGeneration">取消生成</button></div></div>
      <div v-if="generationResult && !generating" class="modal-backdrop" @click.self="generationResult = null"><div class="modal generation-result generation-result-wide"><div class="modal-header"><div><span class="eyebrow">生成结果</span><h2>{{ generationResult.committed ? '班表已生成' : '班表未提交' }}</h2><p class="subtle">{{ weekStart }} — {{ addDays(weekStart, 6) }} · 按员工与日期查看生成后的整周班表</p></div><button class="close-button" @click="generationResult = null">×</button></div><div v-if="generationResult.error || generationResult.message" class="error-banner">{{ generationResult.error || generationResult.message }}</div><template v-else><div class="result-grid"><div><span>最低需求缺口</span><strong>{{ (generationResult.gaps || []).reduce((sum, item) => sum + Number(item.gap || 0), 0) }}</strong></div><div><span>开闭店双人缺口</span><strong>{{ generationResult.summary?.doubleCoverageGapCount ?? 0 }}</strong></div><div><span>锁定班次</span><strong>{{ generationResult.summary?.locked ?? lockedCount }}</strong></div><div><span>总工时</span><strong>{{ Number(generationResult.summary?.hours ?? totalHours).toFixed(1) }}h</strong></div><div><span>预计成本</span><strong>¥{{ Number(generationResult.summary?.cost ?? totalCost).toFixed(0) }}</strong></div></div><div class="generation-week-preview"><div class="generation-week-caption"><strong>整周班表预览</strong><span>{{ generationPreviewShifts.length }} 个班次 · 点击班次可继续调整</span></div><div class="generation-week-scroll"><table class="generation-week-table"><thead><tr><th class="employee-column">员工 / 岗位</th><th v-for="day in days" :key="`result-day-${day}`">{{ weekday(day) }}<small>{{ dateLabel(day) }}</small></th></tr></thead><tbody><tr v-for="employee in employees" :key="`result-employee-${employee.id}`"><th class="employee-column"><strong>{{ employee.name }}</strong><small>{{ employee.role }}</small><em>{{ generationEmployeeSummary(employee.id) }}</em></th><td v-for="day in days" :key="`result-cell-${employee.id}-${day}`"><button v-for="shift in generationShiftsFor(employee.id, day)" :key="shift.id" class="generation-shift-chip" @click="generationResult = null; view = 'schedule'; viewMode = 'day'; selectedDate = day; selectShift(shift)"><strong>{{ timeLabel(shift.start_time) }}–{{ timeLabel(shift.end_time) }}</strong><em v-if="shift.break_start">休息 {{ timeLabel(shift.break_start) }}–{{ timeLabel(shift.break_end) }}</em></button><span v-if="!generationShiftsFor(employee.id, day).length" class="empty-shift-cell">—</span></td></tr></tbody></table></div></div><div class="generation-ai-row"><button class="secondary-button" :disabled="aiGapBusy" @click="analyzeGenerationGaps">{{ aiGapBusy ? 'AI 分析中…' : 'AI 分析缺口' }}</button><p v-if="aiGapAnalysis" class="generation-ai-analysis">{{ aiGapAnalysis }}</p></div><div v-if="generationResult.gaps?.length" class="generation-gaps"><strong>最低需求缺口</strong><div v-for="gap in generationResult.gaps.slice(0, 20)" :key="`${gap.date}-${gap.start_time}-${gap.role}`">{{ gap.date }} {{ gap.start_time }}–{{ gap.end_time }} · {{ gap.role || '全部岗位' }} 缺 {{ gap.gap }} 人</div><small v-if="generationResult.gaps.length > 20">还有 {{ generationResult.gaps.length - 20 }} 个缺口未展开</small></div><div v-if="generationResult.doubleCoverageGaps?.length" class="generation-gaps warning"><strong>开闭店双人值守缺口</strong><div v-for="gap in generationResult.doubleCoverageGaps.slice(0, 20)" :key="`${gap.date}-${gap.start_time}-${gap.role}`">{{ gap.date }} {{ gap.start_time.slice(11) }} · 实际 {{ gap.actual }} / 需要 2 人</div><small v-if="generationResult.doubleCoverageGaps.length > 20">还有 {{ generationResult.doubleCoverageGaps.length - 20 }} 个时段未展开</small></div><div v-if="generationResult.summary?.freeDays?.length" class="fairness-table"><strong>每人空余天数</strong><div v-for="row in generationResult.summary.freeDays" :key="`free-${row.employee_id}`"><span>{{ row.name }}</span><small :class="{ 'warning-text': Number(row.free_days) < 3 }">{{ row.free_days }} 天{{ Number(row.free_days) < 3 ? '（低于 3 天软目标）' : '' }}</small></div></div><div v-if="generationResult.summary?.fairness?.length" class="fairness-table"><strong>同职位公平分配</strong><div v-for="row in generationResult.summary.fairness" :key="row.employee_id"><span>{{ row.name }} · {{ row.role }}</span><small>早 {{ row.opening || 0 }} / 中 {{ row.middle || 0 }} / 晚 {{ row.closing || 0 }} · {{ Number(row.hours || 0).toFixed(1) }}h</small></div></div></template><div class="modal-actions"><button class="secondary-button" @click="restoreLocalSnapshot">恢复生成前班表</button><button class="primary-button" @click="generationResult = null">完成</button></div></div></div><div v-if="showEmployeeModal" class="modal-backdrop" @click.self="closeEmployeeEditor"><div class="modal"><div class="modal-header"><div><span class="eyebrow">人员资料</span><h2>{{ editingEmployeeId ? '编辑员工' : '添加员工' }}</h2></div><button class="close-button" @click="closeEmployeeEditor">×</button></div><label>姓名<input v-model="employeeDraft.name" placeholder="例如：王小明" autofocus /></label><div class="form-row"><label>岗位<select v-model="employeeDraft.role"><option v-for="role in roles" :key="role">{{ role }}</option></select></label><label>用工类型<select v-model="employeeDraft.employment_type"><option v-for="type in employmentTypes" :key="type">{{ type }}</option></select></label></div><div class="form-row"><label>时薪<input v-model.number="employeeDraft.hourly_rate" type="number" min="0" /></label><label>熟练度<select v-model="employeeDraft.skill_level"><option>初级</option><option>中级</option><option>高级</option></select></label></div><div class="form-row"><label>每周目标工时<input v-model.number="employeeDraft.target_hours" type="number" min="0" step="0.5" /></label><label>每周最高工时<input v-model.number="employeeDraft.max_hours" type="number" min="0" step="0.5" /></label></div><label>每周最低工时<input v-model.number="employeeDraft.min_hours" type="number" min="0" step="0.5" /></label><label>季度目标工时<input v-model.number="employeeDraft.quarter_target_hours" type="number" min="0" step="0.5" /></label><div class="modal-actions"><button class="secondary-button" @click="closeEmployeeEditor">取消</button><button class="primary-button" @click="saveEmployeeForm">保存员工</button></div></div></div>
    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>
