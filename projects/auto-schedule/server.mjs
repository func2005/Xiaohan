import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createDemandImport } from './demand-import.mjs';
import { createWeekTemplates } from './week-templates.mjs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { generationService } from './generation.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(process.env.DB_PATH || path.join(dataDir, 'schedule.sqlite'));
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS store_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL, week_start TEXT NOT NULL,
    opening_time TEXT NOT NULL, closing_time TEXT NOT NULL, preparation_minutes INTEGER NOT NULL DEFAULT 60,
    wrap_up_minutes INTEGER NOT NULL DEFAULT 30, quarter_start_date TEXT, quarter_length_weeks INTEGER NOT NULL DEFAULT 13,
    buffer_minutes INTEGER NOT NULL DEFAULT 30
  );
  CREATE TABLE IF NOT EXISTS store_hours (
    weekday INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
    opening_time TEXT NOT NULL,
    closing_time TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS employees (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, employment_type TEXT NOT NULL,
    hourly_rate REAL NOT NULL DEFAULT 0, target_hours REAL NOT NULL DEFAULT 32, min_hours REAL NOT NULL DEFAULT 0, max_hours REAL NOT NULL DEFAULT 40,
    skill_level TEXT NOT NULL DEFAULT '中级', quarter_target_hours REAL NOT NULL DEFAULT 416, active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS shifts (
    id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    date TEXT NOT NULL, role TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
    break_start TEXT, break_end TEXT, locked INTEGER NOT NULL DEFAULT 0, manager_adjusted INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS schedule_constraints (
    id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '不可上班'
  );
  CREATE TABLE IF NOT EXISTS demands (
    id TEXT PRIMARY KEY, date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
    role TEXT NOT NULL, minimum INTEGER NOT NULL DEFAULT 0, target INTEGER NOT NULL DEFAULT 0, maximum INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS shift_templates (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT '固定时长',
    role_scope TEXT NOT NULL DEFAULT '', employment_type_scope TEXT NOT NULL DEFAULT '',
    start_time TEXT, end_time TEXT, duration_minutes INTEGER, break_minutes INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY, value TEXT NOT NULL
  );
`);

function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some(item => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
ensureColumn('store_settings', 'quarter_start_date', 'TEXT');
ensureColumn('store_settings', 'quarter_length_weeks', 'INTEGER NOT NULL DEFAULT 13');
ensureColumn('store_settings', 'buffer_minutes', 'INTEGER NOT NULL DEFAULT 30');
ensureColumn('store_settings', 'cost_optimization', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('store_settings', 'priority_order', "TEXT NOT NULL DEFAULT '[\"templates\",\"fairness\",\"target\",\"excess\",\"cost\",\"hours\"]'");
ensureColumn('store_settings', 'opening_coverage_minutes', 'INTEGER NOT NULL DEFAULT 15');
ensureColumn('store_settings', 'closing_coverage_minutes', 'INTEGER NOT NULL DEFAULT 30');
ensureColumn('employees', 'min_hours', 'REAL NOT NULL DEFAULT 0');
ensureColumn('employees', 'quarter_target_hours', 'REAL NOT NULL DEFAULT 416');
ensureColumn('shift_templates', 'break_start', 'TEXT');
ensureColumn('shift_templates', 'break_end', 'TEXT');

const roles = ['店经理', '值班', '普通伙伴', '灵工'];
const demandScopes = ['全部岗位', ...roles];
const employmentTypes = ['全职', '兼职', '学生兼职', '灵工'];
function pad(value) { return String(value).padStart(2, '0'); }
function isoDate(date) { return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; }
function localTime(date) { return `${isoDate(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`; }
function mondayOf(date) {
  const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = result.getDay();
  result.setDate(result.getDate() - (day === 0 ? 6 : day - 1));
  return result;
}
function addDays(date, amount) { const result = new Date(date); result.setDate(result.getDate() + amount); return result; }
function validClock(value) { return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value); }
function clockMinutes(value) { const match = String(value || '').match(/(?:T)?(\d{2}):(\d{2})$/); return match ? Number(match[1]) * 60 + Number(match[2]) : NaN; }
function dateOnly(value) { return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value; }
function dateTimeParts(value, expectedDate = null) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const date = value.slice(0, 10); const time = value.slice(11);
  return dateOnly(date) && (!expectedDate || date === expectedDate) ? { date, time, minutes: clockMinutes(time) } : null;
}
function fail(message, status = 400) { const error = new Error(message); error.status = status; throw error; }
function validateTemplate(candidate) {
  if (!candidate.name?.trim()) fail('模板名称不能为空');
  if (!candidate.category?.trim()) fail('模板类别不能为空');
  if (candidate.role_scope && !roles.includes(candidate.role_scope)) fail('模板适用岗位无效');
  if (candidate.employment_type_scope && !employmentTypes.includes(candidate.employment_type_scope)) fail('模板适用用工类型无效');
  const start = candidate.start_time || null; const end = candidate.end_time || null;
  if ((start && !end) || (!start && end)) fail('模板起止时间必须同时填写');
  if (start && (!validClock(start) || !validClock(end) || clockMinutes(start) >= clockMinutes(end) || clockMinutes(start) % 15 || clockMinutes(end) % 15)) fail('模板起止时间必须按 15 分钟对齐且顺序有效');
  const duration = candidate.duration_minutes == null || candidate.duration_minutes === '' ? (start && end ? clockMinutes(end) - clockMinutes(start) : null) : Number(candidate.duration_minutes);
  if (!start && (!Number.isInteger(duration) || duration < 15 || duration % 15)) fail('模板固定时长必须为正的 15 分钟倍数');
  if (start && duration != null && (!Number.isInteger(duration) || duration !== clockMinutes(end) - clockMinutes(start))) fail('模板时长与起止时间不一致');
  const breakStart = candidate.break_start || null; const breakEnd = candidate.break_end || null;
  if ((breakStart && !breakEnd) || (!breakStart && breakEnd)) fail('模板休息起止时间必须同时填写');
  if (breakStart && (!start || !validClock(breakStart) || !validClock(breakEnd) || clockMinutes(breakStart) < clockMinutes(start) + 30 || clockMinutes(breakEnd) > clockMinutes(end) - 30 || clockMinutes(breakEnd) <= clockMinutes(breakStart) || clockMinutes(breakStart) % 15 || clockMinutes(breakEnd) % 15)) fail('模板休息时段必须按 15 分钟对齐，并在工作时段中保留前后 30 分钟');
  const breakMinutes = breakStart ? clockMinutes(breakEnd) - clockMinutes(breakStart) : Number(candidate.break_minutes || 0);
  if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes % 15 || (breakMinutes && breakMinutes+60 > (duration ?? clockMinutes(end)-clockMinutes(start)))) fail('模板休息时长无效');
  const priority = Number(candidate.priority || 0);
  if (!Number.isInteger(priority)) fail('模板优先级必须为整数');
  return { ...candidate, name: candidate.name.trim(), category: candidate.category.trim(), role_scope: candidate.role_scope || '', employment_type_scope: candidate.employment_type_scope || '', start_time: start, end_time: end, break_start: breakStart, break_end: breakEnd, duration_minutes: duration, break_minutes: breakMinutes, priority, enabled: candidate.enabled === false || Number(candidate.enabled) === 0 ? 0 : 1 };
}
function businessHours(date) {
  const parsed = new Date(`${date}T00:00:00`);
  const weekday = parsed.getDay();
  const row = db.prepare('SELECT opening_time, closing_time FROM store_hours WHERE weekday = ?').get(weekday);
  const settings = db.prepare('SELECT opening_time, closing_time FROM store_settings WHERE id = 1').get();
  return row || settings;
}
function bufferedConstraintWindows(employeeId, date, ignoreId = null) {
  const buffer=db.prepare('SELECT buffer_minutes FROM store_settings').get().buffer_minutes;
  return db.prepare('SELECT id, start_time, end_time FROM schedule_constraints WHERE employee_id = ? AND date = ? AND (? IS NULL OR id <> ?)')
    .all(employeeId, date, ignoreId, ignoreId).map(item => ({
      start: Math.max(0, clockMinutes(item.start_time) - buffer),
      end: Math.min(24 * 60, clockMinutes(item.end_time) + buffer),
    }));
}
function validateShift(candidate, ignoreId = null) {
  if (!candidate.employee_id || !db.prepare('SELECT id FROM employees WHERE id = ? AND active = 1').get(candidate.employee_id)) fail('员工不存在或已停用', 404);
  if (!roles.includes(candidate.role)) fail('班次岗位无效');
  if (!dateOnly(candidate.date)) fail('班次日期格式必须为 YYYY-MM-DD');
  const start = dateTimeParts(candidate.start_time, candidate.date); const end = dateTimeParts(candidate.end_time, candidate.date);
  if (!start || !end) fail('班次起止时间必须属于同一天并使用 YYYY-MM-DDTHH:mm');
  if (start.minutes % 15 || end.minutes % 15 || end.minutes <= start.minutes) fail('班次必须按 15 分钟对齐且至少 15 分钟');
  const hours = businessHours(candidate.date); const open = clockMinutes(hours.opening_time); const close = clockMinutes(hours.closing_time);
  if (start.minutes < open || end.minutes > close) fail(`班次必须在营业时间 ${hours.opening_time}–${hours.closing_time} 内`);
  let breakStart = null; let breakEnd = null;
  if (candidate.break_start != null || candidate.break_end != null) {
    const breakStartPart = dateTimeParts(candidate.break_start, candidate.date); const breakEndPart = dateTimeParts(candidate.break_end, candidate.date);
    if (!breakStartPart || !breakEndPart || breakStartPart.minutes % 15 || breakEndPart.minutes % 15 || breakEndPart.minutes <= breakStartPart.minutes) fail('休息时段必须按 15 分钟对齐');
    breakStart = breakStartPart.minutes; breakEnd = breakEndPart.minutes;
    if (breakStart < start.minutes + 30 || breakEnd > end.minutes - 30 || breakEnd - breakStart < 15) fail('休息前后必须各保留至少 30 分钟');
  }
  for (const item of bufferedConstraintWindows(candidate.employee_id, candidate.date)) {
    if (start.minutes < item.end && end.minutes > item.start) fail('班次与不可排班时段（含门店缓冲）重叠');
  }
  const overlaps = db.prepare('SELECT id, start_time, end_time FROM shifts WHERE employee_id = ? AND date = ? AND (? IS NULL OR id <> ?)')
    .all(candidate.employee_id, candidate.date, ignoreId, ignoreId);
  if (overlaps.some(item => start.minutes < clockMinutes(item.end_time) && end.minutes > clockMinutes(item.start_time))) fail(`同一员工同一天不能有重叠班次（${candidate.employee_id} ${candidate.date}）`);
  if (overlaps.length) fail(`同一员工每天最多一段班次（${candidate.employee_id} ${candidate.date}）`);
  const worked = new Set(db.prepare("SELECT date FROM shifts WHERE employee_id=? AND date BETWEEN date(?, '-6 days') AND date(?, '+6 days') AND (? IS NULL OR id<>?)").all(candidate.employee_id,candidate.date,candidate.date,ignoreId,ignoreId).map(s=>s.date));
  let consecutive=0;
  for(let i=-6;i<=6;i++) {
    const date = new Date(Date.parse(candidate.date)+i*86400000).toISOString().slice(0,10);
    consecutive = date===candidate.date || worked.has(date) ? consecutive+1 : 0;
    if(consecutive>6) fail('每人最多连续上班六天');
  }
  return { ...candidate, break_start: breakStart == null ? null : `${candidate.date}T${String(Math.floor(breakStart / 60)).padStart(2, '0')}:${String(breakStart % 60).padStart(2, '0')}`, break_end: breakEnd == null ? null : `${candidate.date}T${String(Math.floor(breakEnd / 60)).padStart(2, '0')}:${String(breakEnd % 60).padStart(2, '0')}` };
}
function weekDates(week) { return Array.from({length: 7}, (_, index) => isoDate(addDays(new Date(`${week}T00:00:00`), index))); }
function shiftConflicts(week) {
  const dates = weekDates(week); const end = dates[6];
  const rows = db.prepare('SELECT * FROM shifts WHERE date BETWEEN ? AND ? ORDER BY date, employee_id, start_time').all(week, end);
  const result = [];
  const employees = new Map(db.prepare('SELECT id,name,role,max_hours FROM employees').all().map(row => [row.id, row]));
  for (const row of rows) {
    try { validateShift(row, row.id); } catch (error) { result.push({ type: 'shift', severity: 'error', shift_id: row.id, date: row.date, employee_id: row.employee_id, message: error.message }); }
  }
  for (let i = 1; i < rows.length; i += 1) {
    const previous = rows[i - 1]; const current = rows[i];
    if (previous.employee_id === current.employee_id && previous.date === current.date && clockMinutes(previous.end_time) > clockMinutes(current.start_time)) {
      result.push({ type: 'overlap', severity: 'error', date: current.date, employee_id: current.employee_id, message: '同一员工存在重叠班次' });
    }
  }
  const demandRows = db.prepare('SELECT * FROM demands WHERE date BETWEEN ? AND ?').all(week, end);
  for (const demand of demandRows) {
    const actual = rows.filter(shift => shift.date === demand.date && (demand.role === '全部岗位' || shift.role === demand.role) && shift.start_time < `${demand.date}T${demand.end_time}` && shift.end_time > `${demand.date}T${demand.start_time}` && !(shift.break_start && shift.break_end && shift.break_start < `${demand.date}T${demand.end_time}` && shift.break_end > `${demand.date}T${demand.start_time}`)).length;
    if (actual < demand.minimum) result.push({ type: 'demand', severity: 'warning', date: demand.date, start_time: demand.start_time, end_time: demand.end_time, role: demand.role, gap: demand.minimum - actual, message: `最低需求缺口 ${demand.minimum - actual}` });
  }
  for (const employee of employees.values()) {
    const hours = rows.filter(shift => shift.employee_id === employee.id).reduce((total, shift) => total + clockMinutes(shift.end_time) - clockMinutes(shift.start_time) - (shift.break_start ? clockMinutes(shift.break_end) - clockMinutes(shift.break_start) : 0), 0) / 60;
    if (hours > Number(employee.max_hours || Infinity)) result.push({ type: 'hours', severity: 'warning', employee_id: employee.id, message: `${employee.name} 超过每周最高工时` });
  }
  return result;
}
function validateDemand(candidate) {
  if (!dateOnly(candidate.date)) fail('需求日期格式必须为 YYYY-MM-DD');
  if (!validClock(candidate.start_time) || !validClock(candidate.end_time)) fail('需求时间必须使用 HH:mm');
  const start = clockMinutes(candidate.start_time); const end = clockMinutes(candidate.end_time);
  if (start % 15 || end % 15 || end !== start + 15) fail('需求必须是连续的 15 分钟时段');
  if (!demandScopes.includes(candidate.role)) fail('需求范围无效');
  const values = ['minimum', 'target', 'maximum'].map(key => candidate[key]);
  if (values.some(value => !Number.isSafeInteger(value) || value < 0 || value>100000) || values[0] > values[1] || values[1] > values[2]) fail('需求人数必须为非负整数，且最低 ≤ 目标 ≤ 最大');
  const hours = businessHours(candidate.date); if (start < clockMinutes(hours.opening_time) || end > clockMinutes(hours.closing_time)) fail('需求必须落在营业时间内');
}
function seed() {
  const settings = db.prepare('SELECT COUNT(*) AS count FROM store_settings WHERE id = 1').get().count;
  if (settings === 0) {
    const week = isoDate(mondayOf(new Date()));
    db.prepare('INSERT INTO store_settings (id, name, week_start, opening_time, closing_time, preparation_minutes, wrap_up_minutes, quarter_start_date, quarter_length_weeks) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('示例门店', week, '07:00', '22:00', 60, 30, week, 13);
  }
  db.prepare('UPDATE store_settings SET priority_order=? WHERE id=1 AND priority_order=?').run('["templates","fairness","target","excess","cost","hours"]', '["target","excess","cost","hours"]');
  const hoursCount = db.prepare('SELECT COUNT(*) AS count FROM store_hours').get().count;
  if (hoursCount === 0) {
    const insertHours = db.prepare('INSERT INTO store_hours (weekday, opening_time, closing_time) VALUES (?, ?, ?)');
    for (let weekday = 0; weekday < 7; weekday += 1) insertHours.run(weekday, '07:00', weekday === 5 || weekday === 6 ? '22:30' : '22:00');
  }
  const count = db.prepare('SELECT COUNT(*) AS count FROM employees').get().count;
  if (count > 0) return;
  const employees = [
    ['emp-01', '员工01', '店经理', '全职', 32, 40, 40, '高级'],
    ['emp-02', '员工02', '值班', '全职', 28, 40, 40, '高级'],
    ['emp-03', '员工03', '值班', '全职', 28, 40, 40, '高级'],
    ['emp-04', '员工04', '普通伙伴', '兼职', 20, 24, 32, '中级'],
    ['emp-05', '员工05', '普通伙伴', '全职', 22, 32, 40, '中级'],
    ['emp-06', '员工06', '普通伙伴', '全职', 22, 32, 40, '中级'],
    ['emp-07', '员工07', '普通伙伴', '兼职', 20, 24, 32, '初级'],
    ['emp-08', '员工08', '普通伙伴', '兼职', 20, 24, 32, '中级'],
    ['emp-09', '员工09', '普通伙伴', '兼职', 20, 24, 32, '中级'],
    ['emp-10', '员工10', '普通伙伴', '兼职', 20, 24, 32, '中级'],
    ['emp-11', '员工11', '灵工', '灵工', 25, 0, 16, '中级']
  ];
  const insertEmployee = db.prepare('INSERT INTO employees (id, name, role, employment_type, hourly_rate, target_hours, max_hours, skill_level, quarter_target_hours) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const employee of employees) insertEmployee.run(...employee, employee[5] * 13);
  const week = mondayOf(new Date());
  const insertShift = db.prepare('INSERT INTO shifts (id, employee_id, date, role, start_time, end_time, break_start, break_end, locked, manager_adjusted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const shiftRows = [
    ['shift-1', 'emp-01', 0, '店经理', '07:00', '15:00', null, null, 1, 1],
    ['shift-2', 'emp-02', 0, '值班', '07:00', '15:00', '11:00', '11:30', 0, 0],
    ['shift-3', 'emp-05', 0, '普通伙伴', '10:00', '18:00', null, null, 0, 0],
    ['shift-4', 'emp-06', 1, '普通伙伴', '09:00', '17:00', '13:00', '13:30', 0, 0],
    ['shift-5', 'emp-07', 1, '普通伙伴', '16:00', '20:00', null, null, 0, 0],
    ['shift-6', 'emp-08', 2, '灵工', '11:00', '13:00', null, null, 0, 0],
    ['shift-7', 'emp-02', 3, '值班', '14:00', '22:00', '18:00', '18:30', 0, 0],
    ['shift-8', 'emp-05', 4, '普通伙伴', '07:30', '15:30', '11:30', '12:00', 0, 0],
    ['shift-9', 'emp-06', 5, '普通伙伴', '12:00', '20:00', '16:00', '16:30', 0, 0]
  ];
  for (const [id, employee, day, role, start, end, breakStart, breakEnd, locked, adjusted] of shiftRows) {
    const date = isoDate(addDays(week, day));
    insertShift.run(id, employee, date, role, `${date}T${start}`, `${date}T${end}`, breakStart ? `${date}T${breakStart}` : null, breakEnd ? `${date}T${breakEnd}` : null, locked, adjusted);
  }
  const insertDemand = db.prepare('INSERT INTO demands (id, date, start_time, end_time, role, minimum, target, maximum) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  let demandId = 1;
  for (let day = 0; day < 7; day += 1) {
    const date = isoDate(addDays(week, day));
    const close = clockMinutes(businessHours(date).closing_time);
    for (let minute = 7 * 60; minute < close; minute += 15) {
      const startHour = Math.floor(minute / 60);
      const minimum = minute >= 10 * 60 && minute < 16 * 60 ? 2 : 1;
      const target = minimum + 1;
      const maximum = target + 1;
      insertDemand.run(`demand-${demandId++}`, date, `${pad(startHour)}:${pad(minute % 60)}`, `${pad(Math.floor((minute + 15) / 60))}:${pad((minute + 15) % 60)}`, '全部岗位', minimum, target, maximum);
    }
  }
  db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run('demand-granularity', '15m');
}
transaction(seed);

const currentSettings = db.prepare('SELECT * FROM store_settings WHERE id = 1').get();
db.prepare('UPDATE store_settings SET quarter_start_date = COALESCE(quarter_start_date, week_start), quarter_length_weeks = COALESCE(quarter_length_weeks, 13) WHERE id = 1').run();
db.prepare('UPDATE employees SET quarter_target_hours = target_hours * ? WHERE quarter_target_hours IS NULL ').run(Number(currentSettings?.quarter_length_weeks || 13));

// Preserve legacy totals, dates and role scopes while splitting coarse rows.
transaction(()=>{
  const old = db.prepare('SELECT * FROM demands').all();
  const split = db.prepare('UPDATE demands SET end_time=? WHERE id=?');
  const add = db.prepare('INSERT INTO demands (id,date,start_time,end_time,role,minimum,target,maximum) VALUES (?,?,?,?,?,?,?,?)');
  const clock = n => pad(Math.floor(n/60))+':'+pad(n%60);
  for(const row of old) {
    const a=clockMinutes(row.start_time), b=clockMinutes(row.end_time);
    if(b-a<=15 || a%15 || b%15 || !validClock(row.start_time)) continue;
    split.run(clock(a+15),row.id);
    for(let t=a+15;t<b;t+=15) add.run(crypto.randomUUID(),row.date,clock(t),clock(t+15),row.role,row.minimum,row.target,row.maximum);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS demand_key ON demands(date,start_time,role)');
});
const weekly = createWeekTemplates({db,transaction,fail,checkWeek,businessHours,validateDemand,roles});

function ensureShiftTemplates() {
  if (Number(db.prepare('SELECT COUNT(*) AS count FROM shift_templates').get().count) > 0) return;
  const now = new Date().toISOString();
  const insert = db.prepare('INSERT INTO shift_templates (id, name, category, role_scope, employment_type_scope, start_time, end_time, duration_minutes, break_minutes, priority, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)');
  const defaults = [
    ['template-opening', '开铺班', '开铺班', '', '', '07:00', '15:00', 480, 30, 100],
    ['template-midday', '中班', '固定时长', '普通伙伴', '', '09:00', '17:00', 480, 30, 60],
    ['template-closing', '打烊班', '打烊班', '', '', '14:00', '22:00', 480, 30, 90],
    ['template-peak', '高峰班', '高峰班', '', '', '10:00', '14:00', 240, 0, 80],
  ];
  for (const row of defaults) insert.run(...row, now, now);
}
ensureShiftTemplates();

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function body(request) {
  return new Promise((resolve, reject) => {
    let content = '';
    request.setEncoding('utf8');
    request.on('data', chunk => {
      if(content.length>2000000) return;
      content += chunk;
      if(content.length>2000000) reject(Object.assign(new Error('请求过大'),{status:413}));
    });
    request.on('end', () => { try {
      if(new URL(request.url,'http://localhost').pathname!=='/api/generate/cancel') assertWritable();
      resolve(content ? JSON.parse(content) : {});
    } catch (error) { reject(error.status?error:Object.assign(new Error('请求格式错误'),{status:400})); } });
    request.on('error', reject);
  });
}
function idFrom(pathname) { return decodeURIComponent(pathname.split('/').pop()); }
function bootstrap(week) {
  checkWeek(week);
  const settings = db.prepare('SELECT * FROM store_settings WHERE id = 1').get();
  const employees = db.prepare('SELECT * FROM employees WHERE active = 1 ORDER BY name').all();
  const shifts = db.prepare('SELECT * FROM shifts WHERE date >= ? AND date <= ? ORDER BY start_time').all(week, isoDate(addDays(new Date(`${week}T00:00:00`), 6)));
  const demands = db.prepare('SELECT * FROM demands WHERE date >= ? AND date <= ? ORDER BY date, start_time').all(week, isoDate(addDays(new Date(`${week}T00:00:00`), 6)));
  const constraints = db.prepare('SELECT * FROM schedule_constraints WHERE date >= ? AND date <= ? ORDER BY date, start_time').all(week, isoDate(addDays(new Date(`${week}T00:00:00`), 6)));
  const quarterStart = settings.quarter_start_date || settings.week_start;
  const quarterEnd = isoDate(addDays(new Date(`${quarterStart}T00:00:00`), Number(settings.quarter_length_weeks || 13) * 7 - 1));
  const quarterShifts = db.prepare('SELECT * FROM shifts WHERE date >= ? AND date <= ? ORDER BY date, start_time').all(quarterStart, quarterEnd);
  const business_hours = db.prepare('SELECT weekday, opening_time, closing_time FROM store_hours ORDER BY weekday').all();
  const templates = db.prepare('SELECT * FROM shift_templates ORDER BY priority DESC, name').all();
  return { settings, business_hours, employees, shifts, constraints, demands, quarterShifts, templates, quarter: { start_date: quarterStart, end_date: quarterEnd, length_weeks: Number(settings.quarter_length_weeks || 13) }, roles, generated: false };
}
function preflight(week) {
  checkWeek(week);
  const weekEnd = isoDate(addDays(new Date(`${week}T00:00:00`), 6));
  const settings = db.prepare('SELECT * FROM store_settings WHERE id = 1').get();
  const employees = db.prepare('SELECT COUNT(*) AS count FROM employees WHERE active = 1').get().count;
  const demands = db.prepare('SELECT COUNT(*) AS count FROM demands WHERE date >= ? AND date <= ?').get(week, weekEnd).count;
  const templates = db.prepare('SELECT COUNT(*) AS count FROM shift_templates WHERE enabled = 1').get().count;
  const locked = db.prepare('SELECT COUNT(*) AS count FROM shifts WHERE date >= ? AND date <= ? AND locked = 1').get(week, weekEnd).count;
  const checks = [
    { id: 'store', label: '门店营业时间', status: settings ? 'ok' : 'error', detail: settings ? '每日营业时间已配置' : '缺少门店设置' },
    { id: 'employees', label: '可排员工', status: employees > 0 ? 'ok' : 'error', detail: `${employees} 名员工` },
    { id: 'demands', label: '本周需求', status: demands > 0 ? 'ok' : 'error', detail: `${demands} 个 15 分钟需求点` },
    { id: 'templates', label: '班次模板', status: templates > 0 ? 'ok' : 'warning', detail: templates > 0 ? `${templates} 个启用模板` : '未启用模板，使用内置候选' },
    { id: 'locked', label: '锁定班次', status: 'ok', detail: `${locked} 个锁定班次将保留` },
  ];
  const shifts = db.prepare('SELECT * FROM shifts WHERE date BETWEEN ? AND ?').all(week,weekEnd);
  const leaders=db.prepare("SELECT count(*) AS n FROM employees WHERE active=1 AND role IN ('店经理','值班')").get().n;
  if(leaders<3 && employees) Object.assign(checks[1],{status:'warning',detail:employees+' 名员工，管理岗不足三人，全天在店可能无法满足'});
  const excessive=db.prepare('SELECT count(*) AS n FROM demands WHERE date BETWEEN ? AND ? AND minimum>?').get(week,weekEnd,employees).n;
  if(excessive && employees) Object.assign(checks[2],{status:'warning',detail:excessive+' 个需求点最低人数超过员工总数'});
  for(const row of shifts.filter(s=>s.locked)) {
    try { validateShift(row,row.id); }
    catch(e) {Object.assign(checks[4],{status:'error',detail:row.date+' 锁定班次冲突，请先解锁处理。'+e.message});break;}
  }
  const status = checks.some(item => item.status === 'error') ? 'error' : checks.some(item => item.status === 'warning') ? 'warning' : 'ready';
  const templateVersion = db.prepare('SELECT COALESCE(MAX(updated_at), \'none\') AS version FROM shift_templates WHERE enabled = 1').get().version;
  const constraints = db.prepare('SELECT COUNT(*) AS count FROM schedule_constraints WHERE date >= ? AND date <= ?').get(week, weekEnd).count;
  const conflicts = shiftConflicts(week);
  const lockedConflictCount = conflicts.filter(item => item.severity === 'error' && item.shift_id && shifts.some(shift => shift.id === item.shift_id && shift.locked)).length;
  if (lockedConflictCount) Object.assign(checks[4], { status: 'error', detail: `${lockedConflictCount} 个锁定班次存在硬约束冲突，请先处理` });
  const finalStatus = checks.some(item => item.status === 'error') ? 'error' : checks.some(item => item.status === 'warning') ? 'warning' : 'ready';
  return { weekStart: week, weekEnd, status: finalStatus, checks, conflicts, summary: { employees, demands, templates, locked, constraints, templateVersion, shifts:shifts.length } };
}
const mimeTypes = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveFile(request, response, pathname) {
  const requested = pathname === '/' ? '/index.html' : pathname;
  const file = path.join(root, 'dist', requested);
  if (!file.startsWith(path.join(root, 'dist'))) return json(response, 403, { message: 'Forbidden' });
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    const fallback = path.join(root, 'dist', 'index.html');
    if (fs.existsSync(fallback)) {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(fs.readFileSync(fallback)); return;
    }
    return json(response, 404, { message: '请先运行 npm run build' });
  }
  response.writeHead(200, { 'Content-Type': mimeTypes[path.extname(file)] || 'application/octet-stream' }); response.end(fs.readFileSync(file));
}
function transaction(callback) {
  db.exec('BEGIN IMMEDIATE');
  try { const value = callback(); db.exec('COMMIT'); return value; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function checkWeek(week) {
  if (!dateOnly(week)) fail('排班周起始日格式必须为 YYYY-MM-DD');
  const day = new Date(`${week}T00:00:00`).getDay();
  if (day !== 1) fail('排班周必须从周一开始');
  return week;
}
const scheduler = generationService({ db, root, fail, transaction, validateShift, bootstrap, checkWeek, preflight });
function assertWritable() {
  if (scheduler.status().running) fail('排班生成中，暂时只读',409);
}
const demandImport = createDemandImport({db, validateDemand, roles, assertWritable});
const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    const hostName = String(request.headers.host || '').split(':')[0].toLowerCase();
    const originHost = request.headers.origin ? new URL(request.headers.origin).hostname.toLowerCase() : hostName;
    if (!/^(localhost|127\.0\.0\.1)$/.test(hostName) || originHost !== hostName) fail('仅支持本机同源访问',403);
    if (request.method !== 'GET' && pathname !== '/api/generate/cancel') assertWritable();
    if (pathname.startsWith('/api/import/') || pathname.startsWith('/api/ai/')) return json(response,200,await demandImport(pathname,request));
    if (pathname === '/api/week-templates') {
      if (request.method === 'GET') return json(response,200,weekly.list());
      if (request.method === 'POST') return json(response,200,weekly.save(await body(request)));
    }
    if (pathname === '/api/week-templates/apply' && request.method === 'POST') return json(response, 200, weekly.apply(await body(request)));
    if (pathname === '/api/bootstrap' && request.method === 'GET') { const week=url.searchParams.get('week') || isoDate(mondayOf(new Date())); weekly.ensure(week); return json(response, 200, bootstrap(week)); }
    if (pathname === '/api/preflight' && request.method === 'GET') {
      const week = url.searchParams.get('week') || isoDate(mondayOf(new Date()));
      if (!dateOnly(week)) fail('检查周起始日格式必须为 YYYY-MM-DD');
      return json(response, 200, preflight(week));
    }
    if (pathname === '/api/conflicts' && request.method === 'GET') {
      const week = url.searchParams.get('week') || isoDate(mondayOf(new Date()));
      return json(response, 200, { weekStart: checkWeek(week), conflicts: shiftConflicts(week) });
    }
    if (pathname === '/api/settings' && request.method === 'PATCH') {
      const data = await body(request);
      if (!dateOnly(data.quarter_start_date) || clockMinutes(data.opening_time)%15 || clockMinutes(data.closing_time)%15 || !data.name || !validClock(data.opening_time) || !validClock(data.closing_time) || clockMinutes(data.opening_time) >= clockMinutes(data.closing_time)) fail('门店营业时间无效');
      const quarterLength = Number(data.quarter_length_weeks || 13);
      if (!Number.isInteger(quarterLength) || quarterLength < 1 || quarterLength > 52) fail('季度周期必须为 1–52 周');
      const preparation = Number(data.preparation_minutes || 0); const wrapUp = Number(data.wrap_up_minutes || 0);
      const openingCoverage = Number(data.opening_coverage_minutes ?? 15); const closingCoverage = Number(data.closing_coverage_minutes ?? 30);
      if (![openingCoverage, closingCoverage].every(value => Number.isInteger(value) && value >= 15 && value % 15 === 0)) fail('开闭店双人覆盖时长必须为不小于 15 分钟的 15 分钟倍数');
      const costOptimization = data.cost_optimization === true || Number(data.cost_optimization) === 1 ? 1 : 0;
      const priorityOrder = Array.isArray(data.priority_order) ? data.priority_order : (() => { try { return JSON.parse(data.priority_order || '[]'); } catch { return []; } })();
      if (![preparation, wrapUp].every(value => Number.isInteger(value) && value >= 0 && value % 15 === 0)) fail('开店准备和闭店收尾必须为 15 分钟倍数');
      db.exec('BEGIN');
      try {
        const bufferMinutes = Number(data.buffer_minutes ?? data.unavailable_buffer_minutes ?? 30);
        if (!Number.isInteger(bufferMinutes) || bufferMinutes < 0 || bufferMinutes % 15) fail('禁排缓冲必须为非负 15 分钟倍数');
        db.prepare('UPDATE store_settings SET name = ?, opening_time = ?, closing_time = ?, preparation_minutes = ?, wrap_up_minutes = ?, quarter_start_date = ?, quarter_length_weeks = ?, buffer_minutes = ?, opening_coverage_minutes = ?, closing_coverage_minutes = ?, cost_optimization = ?, priority_order = ? WHERE id = 1').run(data.name, data.opening_time, data.closing_time, preparation, wrapUp, data.quarter_start_date, quarterLength, bufferMinutes, openingCoverage, closingCoverage, costOptimization, JSON.stringify(priorityOrder));
        if (Array.isArray(data.business_hours)) {
          const saveHours = db.prepare('INSERT INTO store_hours (weekday, opening_time, closing_time) VALUES (?, ?, ?) ON CONFLICT(weekday) DO UPDATE SET opening_time = excluded.opening_time, closing_time = excluded.closing_time');
          for (const item of data.business_hours) {
            if (clockMinutes(item.opening_time)%15 || clockMinutes(item.closing_time)%15 || !Number.isInteger(Number(item.weekday)) || Number(item.weekday) < 0 || Number(item.weekday) > 6 || !validClock(item.opening_time) || !validClock(item.closing_time) || clockMinutes(item.opening_time) >= clockMinutes(item.closing_time)) fail('每日营业时间无效');
            saveHours.run(Number(item.weekday), item.opening_time, item.closing_time);
          }
        }
        db.prepare('UPDATE employees SET quarter_target_hours = CASE WHEN quarter_target_hours IS NULL OR quarter_target_hours = 0 THEN target_hours * ? ELSE quarter_target_hours END').run(quarterLength);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return json(response, 200, db.prepare('SELECT * FROM store_settings WHERE id = 1').get());
    }
    if (pathname === '/api/employees' && request.method === 'POST') {
      const data = await body(request); const id = `emp-${Date.now()}`;
      if (!data.name?.trim() || !roles.includes(data.role)) fail('员工姓名和岗位不能为空');
      if (Number(data.hourly_rate || 0) < 0 || Number(data.target_hours || 0) < 0 || Number(data.max_hours || 0) < Number(data.target_hours || 0)) fail('员工工时或时薪设置无效');
      const minimumHours = Number(data.min_hours || 0);
      if (minimumHours < 0 || minimumHours > Number(data.target_hours || 0)) fail('员工最低工时设置无效');
      db.prepare('INSERT INTO employees (id, name, role, employment_type, hourly_rate, target_hours, min_hours, max_hours, skill_level, quarter_target_hours) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, data.name, data.role, data.employment_type || '兼职', Number(data.hourly_rate || 0), Number(data.target_hours || 0), minimumHours, Number(data.max_hours || 40), data.skill_level || '中级', Number(data.quarter_target_hours || Number(data.target_hours || 0) * 13));
      return json(response, 201, db.prepare('SELECT * FROM employees WHERE id = ?').get(id));
    }
    if (pathname.startsWith('/api/employees/') && request.method === 'DELETE') {
      const id = idFrom(pathname);
      if (!db.prepare('SELECT id FROM employees WHERE id=?').get(id)) return json(response,404,{message:'员工不存在'});
      db.prepare('UPDATE employees SET active=0 WHERE id=?').run(id);
      return json(response,200,{ok:true});
    }
    if (pathname.startsWith('/api/employees/') && request.method === 'PATCH') {
      const data = await body(request); const id = idFrom(pathname); const current = db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
      if (!current) return json(response, 404, { message: '员工不存在' });
      const next = { ...current, ...data };
      if (!next.name?.trim() || !roles.includes(next.role)) fail('员工姓名和岗位不能为空');
      if (Number(next.hourly_rate) < 0 || Number(next.target_hours) < 0 || Number(next.min_hours || 0) < 0 || Number(next.min_hours || 0) > Number(next.target_hours) || Number(next.max_hours) < Number(next.target_hours)) fail('员工工时或时薪设置无效');
      db.prepare('UPDATE employees SET name = ?, role = ?, employment_type = ?, hourly_rate = ?, target_hours = ?, min_hours = ?, max_hours = ?, skill_level = ?, quarter_target_hours = ? WHERE id = ?').run(next.name, next.role, next.employment_type, Number(next.hourly_rate), Number(next.target_hours), Number(next.min_hours || 0), Number(next.max_hours), next.skill_level, Number(next.quarter_target_hours || 0), id);
      return json(response, 200, db.prepare('SELECT * FROM employees WHERE id = ?').get(id));
    }
    if (pathname === '/api/shifts' && request.method === 'POST') {
      const data = await body(request); const id = `shift-${Date.now()}`;
      const candidate = validateShift({ ...data, break_start: data.break_start || null, break_end: data.break_end || null });
      db.prepare('INSERT INTO shifts (id, employee_id, date, role, start_time, end_time, break_start, break_end, locked, manager_adjusted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1)').run(id, candidate.employee_id, candidate.date, candidate.role, candidate.start_time, candidate.end_time, candidate.break_start, candidate.break_end);
      return json(response, 201, db.prepare('SELECT * FROM shifts WHERE id = ?').get(id));
    }
    if (pathname.startsWith('/api/shifts/') && request.method === 'PATCH') {
      const data = await body(request); const id = idFrom(pathname); const current = db.prepare('SELECT * FROM shifts WHERE id = ?').get(id);
      if (!current) return json(response, 404, { message: '班次不存在' });
      const changedFields = Object.keys(data).filter(key => !['locked', 'manager_adjusted'].includes(key));
      // Locked means "keep this assignment during generation". Managers may still edit it.
      if('locked' in data && ![0,1,true,false].includes(data.locked)) fail('锁定标记无效');
      if(!changedFields.length) {
        db.prepare('UPDATE shifts SET locked=? WHERE id=?').run(Number(data.locked??current.locked),id);
        return json(response,200,db.prepare('SELECT * FROM shifts WHERE id=?').get(id));
      }
      const next = { ...current, ...data, locked:1, manager_adjusted:1 };
      const candidate = validateShift({ ...next, break_start: next.break_start || null, break_end: next.break_end || null }, id);
      db.prepare('UPDATE shifts SET employee_id = ?, date = ?, role = ?, start_time = ?, end_time = ?, break_start = ?, break_end = ?, locked = ?, manager_adjusted = ? WHERE id = ?').run(candidate.employee_id, candidate.date, candidate.role, candidate.start_time, candidate.end_time, candidate.break_start, candidate.break_end, next.locked ? 1 : 0, next.manager_adjusted === false ? 0 : 1, id);
      return json(response, 200, db.prepare('SELECT * FROM shifts WHERE id = ?').get(id));
    }
    if (pathname.startsWith('/api/shifts/') && request.method === 'DELETE') {
      const id = idFrom(pathname); const shift = db.prepare('SELECT locked FROM shifts WHERE id = ?').get(id);
      if (!shift) return json(response, 404, { message: '班次不存在' });
      db.prepare('DELETE FROM shifts WHERE id = ?').run(id); return json(response, 200, { ok: true });
    }
    if (pathname === '/api/constraints' && request.method === 'POST') {
      const data = await body(request); const id = `constraint-${Date.now()}`;
      if (!db.prepare('SELECT id FROM employees WHERE id = ? AND active = 1').get(data.employee_id)) fail('员工不存在或已停用', 404);
      if (!dateOnly(data.date)) fail('不可排班日期格式必须为 YYYY-MM-DD');
      const start = dateTimeParts(data.start_time, data.date); const end = dateTimeParts(data.end_time, data.date);
      if (!start || !end || start.minutes % 15 || end.minutes % 15 || end.minutes <= start.minutes) fail('不可排班时段必须按 15 分钟对齐且至少 15 分钟');
      db.prepare('INSERT INTO schedule_constraints (id, employee_id, date, start_time, end_time, reason) VALUES (?, ?, ?, ?, ?, ?)').run(id, data.employee_id, data.date, data.start_time, data.end_time, data.reason || '不可上班');
      return json(response, 201, db.prepare('SELECT * FROM schedule_constraints WHERE id = ?').get(id));
    }
    if (pathname === '/api/constraints/days' && request.method === 'POST') {
      const data = await body(request);
      if (!Array.isArray(data.dates) || !data.employee_id) fail('整日禁排需要员工和日期列表');
      transaction(() => {
        for (const date of data.dates) {
          if (!dateOnly(date)) fail('整日禁排日期无效');
          const existing = db.prepare("SELECT id FROM schedule_constraints WHERE employee_id=? AND date=? AND reason='整日禁排'").get(data.employee_id,date);
          if (data.disabled && !existing) {
            const hours=businessHours(date); db.prepare('INSERT INTO schedule_constraints(id,employee_id,date,start_time,end_time,reason) VALUES(?,?,?,?,?,?)').run(`constraint-${Date.now()}-${Math.random()}`,data.employee_id,date,`${date}T${hours.opening_time}`,`${date}T${hours.closing_time}`,'整日禁排');
          } else if (!data.disabled && existing) db.prepare('DELETE FROM schedule_constraints WHERE id=?').run(existing.id);
        }
      });
      return json(response,200,{ok:true});
    }
    if (pathname.startsWith('/api/constraints/') && request.method === 'PATCH') {
      const data = await body(request); const id = idFrom(pathname); const current = db.prepare('SELECT * FROM schedule_constraints WHERE id = ?').get(id);
      if (!current) return json(response, 404, { message: '约束时段不存在' }); const next = { ...current, ...data };
      const start = dateTimeParts(next.start_time, next.date); const end = dateTimeParts(next.end_time, next.date);
      if (!dateOnly(next.date) || !start || !end || start.minutes % 15 || end.minutes % 15 || end.minutes <= start.minutes) fail('不可排班时段必须按 15 分钟对齐且至少 15 分钟');
      if(!db.prepare('SELECT id FROM employees WHERE id=? AND active=1').get(next.employee_id)) fail('员工无效');
      db.prepare('UPDATE schedule_constraints SET employee_id = ?, date = ?, start_time = ?, end_time = ?, reason = ? WHERE id = ?').run(next.employee_id, next.date, next.start_time, next.end_time, next.reason || '不可上班', id);
      return json(response, 200, db.prepare('SELECT * FROM schedule_constraints WHERE id = ?').get(id));
    }
    if (pathname.startsWith('/api/constraints/') && request.method === 'DELETE') { db.prepare('DELETE FROM schedule_constraints WHERE id = ?').run(idFrom(pathname)); return json(response, 200, { ok: true }); }
    if (pathname.startsWith('/api/demands/') && request.method === 'PATCH') {
      const data = await body(request); const id = idFrom(pathname); const current = db.prepare('SELECT * FROM demands WHERE id = ?').get(id);
      if (!current) return json(response, 404, { message: '需求不存在' }); const next = { ...current, ...data };
      validateDemand(next);
      db.prepare('UPDATE demands SET minimum = ?, target = ?, maximum = ? WHERE id = ?').run(Number(next.minimum), Number(next.target), Number(next.maximum), id);
      return json(response, 200, db.prepare('SELECT * FROM demands WHERE id = ?').get(id));
    }
    if (pathname === '/api/demands/batch' && request.method === 'POST') {
      const data = await body(request); if (!Array.isArray(data.items)) fail('需求批量修改格式无效');
      transaction(() => { for (const item of data.items) { const current=db.prepare('SELECT * FROM demands WHERE id=?').get(item.id); if(!current) fail('需求不存在'); const next={...current,...item}; validateDemand(next); db.prepare('UPDATE demands SET minimum=?,target=?,maximum=? WHERE id=?').run(Number(next.minimum),Number(next.target),Number(next.maximum),item.id); } });
      return json(response,200,{items:data.items.map(item=>db.prepare('SELECT * FROM demands WHERE id=?').get(item.id))});
    }
    if (pathname === '/api/shifts/swap' && request.method === 'POST') {
      const data=await body(request); const first=db.prepare('SELECT * FROM shifts WHERE id=?').get(data.firstId); const second=db.prepare('SELECT * FROM shifts WHERE id=?').get(data.secondId); if(!first||!second) fail('换班班次不存在'); if(first.date!==second.date) fail('换班必须在同一天');
      transaction(()=>{ db.prepare('DELETE FROM shifts WHERE id IN (?,?)').run(first.id,second.id); const a=validateShift({...first,employee_id:second.employee_id,role:second.role}); const b=validateShift({...second,employee_id:first.employee_id,role:first.role}); const insert=db.prepare('INSERT INTO shifts(id,employee_id,date,role,start_time,end_time,break_start,break_end,locked,manager_adjusted) VALUES(?,?,?,?,?,?,?,?,1,1)'); insert.run(first.id,a.employee_id,a.date,a.role,a.start_time,a.end_time,a.break_start,a.break_end); insert.run(second.id,b.employee_id,b.date,b.role,b.start_time,b.end_time,b.break_start,b.break_end); });
      return json(response,200,{shifts:[db.prepare('SELECT * FROM shifts WHERE id=?').get(first.id),db.prepare('SELECT * FROM shifts WHERE id=?').get(second.id)]});
    }
    if (pathname === '/api/templates' && request.method === 'GET') return json(response, 200, db.prepare('SELECT * FROM shift_templates ORDER BY priority DESC, name').all());
    if (pathname === '/api/templates' && request.method === 'POST') {
      const data = await body(request);
      const candidate = validateTemplate({ ...data, role_scope: data.role_scope ?? data.role ?? '', employment_type_scope: data.employment_type_scope ?? data.employment_type ?? '' });
      const id = `template-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; const now = new Date().toISOString();
      db.prepare('INSERT INTO shift_templates (id, name, category, role_scope, employment_type_scope, start_time, end_time, duration_minutes, break_minutes, break_start, break_end, priority, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, candidate.name, candidate.category, candidate.role_scope, candidate.employment_type_scope, candidate.start_time, candidate.end_time, candidate.duration_minutes, candidate.break_minutes, candidate.break_start, candidate.break_end, candidate.priority, candidate.enabled, now, now);
      return json(response, 201, db.prepare('SELECT * FROM shift_templates WHERE id = ?').get(id));
    }
    if (pathname.startsWith('/api/templates/') && request.method === 'PATCH') {
      const data = await body(request); const id = idFrom(pathname); const current = db.prepare('SELECT * FROM shift_templates WHERE id = ?').get(id);
      if (!current) return json(response, 404, { message: '班次模板不存在' });
      const next = validateTemplate({ ...current, ...data, role_scope: data.role_scope ?? data.role ?? current.role_scope, employment_type_scope: data.employment_type_scope ?? data.employment_type ?? current.employment_type_scope });
      db.prepare('UPDATE shift_templates SET name = ?, category = ?, role_scope = ?, employment_type_scope = ?, start_time = ?, end_time = ?, duration_minutes = ?, break_minutes = ?, break_start = ?, break_end = ?, priority = ?, enabled = ?, updated_at = ? WHERE id = ?')
        .run(next.name, next.category, next.role_scope, next.employment_type_scope, next.start_time, next.end_time, next.duration_minutes, next.break_minutes, next.break_start, next.break_end, next.priority, next.enabled, new Date().toISOString(), id);
      return json(response, 200, db.prepare('SELECT * FROM shift_templates WHERE id = ?').get(id));
    }
    if (pathname.startsWith('/api/templates/') && request.method === 'DELETE') {
      const id = idFrom(pathname); const current = db.prepare('SELECT id FROM shift_templates WHERE id = ?').get(id);
      if (!current) return json(response, 404, { message: '班次模板不存在' });
      db.prepare('UPDATE shift_templates SET enabled = 0, updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
      return json(response, 200, db.prepare('SELECT * FROM shift_templates WHERE id = ?').get(id));
    }
    if (pathname === '/api/templates/apply' && request.method === 'POST') {
      const data = await body(request); const template = db.prepare('SELECT * FROM shift_templates WHERE id = ? AND enabled = 1').get(data.template_id);
      if (!template) fail('班次模板不存在或已停用');
      if (!Array.isArray(data.items) || !data.items.length) fail('请选择员工和日期');
      const created = transaction(() => data.items.map(item => {
        const employee = db.prepare('SELECT * FROM employees WHERE id = ? AND active = 1').get(item.employee_id);
        if (!employee) fail('员工不存在或已停用', 404);
        if (!dateOnly(item.date)) fail('应用日期无效');
        const start = template.start_time ? template.start_time : null;
        const end = template.end_time ? template.end_time : null;
        if (!start || !end) fail('固定时长模板应用暂需明确起止时间');
        const breakStart = template.break_start ? clockMinutes(template.break_start) : (Number(template.break_minutes || 0) ? clockMinutes(start) + 60 : null);
        const breakEnd = template.break_end ? clockMinutes(template.break_end) : (breakStart == null ? null : breakStart + Number(template.break_minutes));
        const candidate = validateShift({ employee_id: employee.id, role: template.role_scope || employee.role, date: item.date, start_time: `${item.date}T${start}`, end_time: `${item.date}T${end}`, break_start: breakStart == null ? null : `${item.date}T${String(Math.floor(breakStart / 60)).padStart(2, '0')}:${String(breakStart % 60).padStart(2, '0')}`, break_end: breakEnd == null ? null : `${item.date}T${String(Math.floor(breakEnd / 60)).padStart(2, '0')}:${String(breakEnd % 60).padStart(2, '0')}` });
        const id = `shift-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        db.prepare('INSERT INTO shifts(id,employee_id,date,role,start_time,end_time,break_start,break_end,locked,manager_adjusted) VALUES(?,?,?,?,?,?,?,?,1,1)').run(id, candidate.employee_id, candidate.date, candidate.role, candidate.start_time, candidate.end_time, candidate.break_start, candidate.break_end);
        return db.prepare('SELECT * FROM shifts WHERE id = ?').get(id);
      }));
      return json(response, 201, { shifts: created });
    }
    if (pathname === '/api/generate' && request.method === 'POST') return json(response,200,await scheduler.generate(await body(request)));
    if (pathname === '/api/generate/status' && request.method === 'GET') return json(response,200,scheduler.status(url.searchParams.get('week')));
    if (pathname === '/api/generate/cancel' && request.method === 'POST') return json(response,200,scheduler.cancel(await body(request)));
    if (pathname === '/api/generate/restore' && request.method === 'POST') return json(response,200,scheduler.restore(await body(request)));
    if (pathname.startsWith('/api/')) return json(response, 404, { message: '接口不存在' });
    return serveFile(request, response, pathname);
  } catch (error) { return json(response, Number(error.status || 500), { message: error.status ? error.message : '操作失败，请检查本机运行环境及输入数据' }); }
});
const port = Number(process.env.PORT || 4173);
server.listen(port, '127.0.0.1', () => console.log(`排班工作台运行于 http://127.0.0.1:${port}`));
