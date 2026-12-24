/** Demand import and optional AI integration for the local schedule workbench.
 *
 * This module deliberately keeps all validation and writes server-side.  The Vue
 * component only submits an exchange document and renders the returned preview.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROLE_NAMES = ['店经理', '值班', '普通伙伴', '灵工'];
const DEMAND_ALL = '全部岗位';
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 5000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const DEFAULT_IMAGE_RETENTION_DAYS = 0;
const IMAGE_DIRECTORY = 'demand-import-images';

const DEMAND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'weekStart', 'rows', 'uncertainties'],
  properties: {
    version: { type: 'integer', const: 1 },
    weekStart: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    rows: { type: 'array', items: { type: 'object' } },
    uncertainties: { type: 'array', items: { type: 'object' } },
  },
};

function error(message, status = 400, details = undefined) {
  const e = new Error(message);
  e.status = status;
  if (details !== undefined) e.details = details;
  return e;
}
function parseClock(value) {
  if (!CLOCK.test(String(value || ''))) return NaN;
  const [h, m] = String(value).split(':').map(Number);
  return h * 60 + m;
}
function dateValue(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? d : null;
}
function isoWeekday(value) {
  const day = dateValue(value)?.getUTCDay();
  return day === 0 ? 7 : day;
}
function addDays(date, amount) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
}
function monday(value) {
  const date = dateValue(value);
  if (!date) return null;
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() - day + 1);
  return date.toISOString().slice(0, 10);
}
function rowKey(date, start, role) { return `${date}|${start}|${role}`; }
function safeJson(value) { return JSON.stringify(value, (_, item) => typeof item === 'string' && item.length > 10000 ? `${item.slice(0, 10000)}…` : item); }
function normaliseScope(scope = {}, strict = false) {
  if (strict && scope.dates !== undefined && !Array.isArray(scope.dates)) throw error('导入日期范围必须是日期数组');
  const rawDates = Array.isArray(scope.dates) ? scope.dates.map(String) : [];
  const invalidDate = rawDates.some(date => !DATE.test(date) || !dateValue(date));
  const startValue = scope.start ? String(scope.start) : '';
  const endValue = scope.end ? String(scope.end) : '';
  if (strict && invalidDate) throw error('导入范围包含无效日期');
  if ((strict && startValue && !CLOCK.test(startValue)) || (strict && endValue && !CLOCK.test(endValue))) throw error('导入范围时间必须使用 HH:mm');
  if ((strict && startValue && parseClock(startValue) % 15) || (strict && endValue && parseClock(endValue) % 15)) throw error('导入范围时间必须按 15 分钟对齐');
  if (strict && startValue && endValue && parseClock(startValue) >= parseClock(endValue)) throw error('导入范围开始时间必须早于结束时间');
  const rawRole = scope.role ? String(scope.role) : '';
  const role = ['all', '所有伙伴'].includes(rawRole) ? DEMAND_ALL : rawRole;
  if (strict && role && role !== DEMAND_ALL && role !== '所有伙伴' && !ROLE_NAMES.includes(role)) throw error('导入范围岗位无效');
  const dates = [...new Set(rawDates.filter(date => DATE.test(date) && dateValue(date)))].sort();
  const start = startValue && CLOCK.test(startValue) ? startValue : '';
  const end = endValue && CLOCK.test(endValue) ? endValue : '';
  return { dates, start, end, role };
}
function sanitiseModelSummary(value) {
  if (Array.isArray(value)) return value.slice(0, 50).map(item => sanitiseModelSummary(item));
  if (!value || typeof value !== 'object') return typeof value === 'string' && value.length > 500 ? `${value.slice(0, 500)}…` : value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (/key|token|secret|password|cookie|authorization/i.test(key)) continue;
    result[key] = sanitiseModelSummary(item);
  }
  return result;
}
function imageDataBytes(value) {
  const raw = String(value || '');
  const encoded = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
  return Buffer.byteLength(encoded.replace(/\s/g, ''), 'base64');
}
function imageMime(value) {
  const match = String(value || '').match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
  return match?.[1]?.toLowerCase() || 'image/png';
}
function imageExtension(value) {
  return ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[imageMime(value)] || 'bin');
}
function validImageData(value) { return /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(String(value || '')); }
function imageRetentionConfig(row) {
  return {
    enabled: Boolean(row?.image_retention_enabled),
    days: Number.isInteger(Number(row?.image_retention_days)) ? Math.max(0, Number(row.image_retention_days)) : DEFAULT_IMAGE_RETENTION_DAYS,
  };
}
function sourceIsImage(source) { return String(source || '').toLowerCase() === 'image'; }
function sha(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function readBody(request) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    request.on('data', chunk => { size += Buffer.byteLength(chunk); if (size > MAX_REQUEST_BYTES) reject(error('请求体过大', 413)); else data += chunk; });
    request.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(error('请求 JSON 格式错误')); } });
    request.on('error', reject);
  });
}
function sendJson(response, status, payload) {
  const value = JSON.stringify(payload);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(value) });
  response.end(value);
}

function normalisePayload(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error('需求导入必须是 JSON 对象');
  return value;
}

export function validateDemandDocument(input, options = {}) {
  const payload = normalisePayload(input);
  const failures = [];
  const warnings = [];
  if (payload.version !== 1) failures.push({ field: 'version', reason: '只支持需求交换格式 v1' });
  const weekStart = payload.weekStart;
  if (!dateValue(weekStart) || monday(weekStart) !== weekStart) failures.push({ field: 'weekStart', reason: 'weekStart 必须是周一日期' });
  if (options.weekStart !== undefined && options.weekStart !== weekStart) failures.push({ field: 'weekStart', reason: '导入文件与当前目标周不一致' });
  const rows = Array.isArray(payload.rows) && payload.rows.length <= MAX_ROWS ? payload.rows : [];
  if (!rows.length) failures.push({ field: 'rows', reason: `请提供 1 至 ${MAX_ROWS} 条需求记录` });
  const scope = options.scope || {};
  const allowedDates = Array.isArray(scope.dates) && scope.dates.length ? new Set(scope.dates) : null;
  if (scope.dates?.some(date => monday(date) !== weekStart)) failures.push({ field: 'dates', reason: '日期范围超出目标周' });
  const startLimit = scope.start ? parseClock(scope.start) : null;
  const endLimit = scope.end ? parseClock(scope.end) : null;
  const roleLimit = ['all', '所有伙伴'].includes(scope.role) ? DEMAND_ALL : scope.role;
  const points = [];
  const keys = new Set();
  rows.forEach((row, rowIndex) => {
    if (!row || typeof row !== 'object') { failures.push({ rowIndex, field: 'row', reason: '记录必须是对象' }); return; }
    const date = row.date;
    const start = row.start;
    const end = row.end;
    const role = row.scope === 'all' ? DEMAND_ALL : row.role;
    const rowErrors = [];
    if (!dateValue(date)) rowErrors.push(['date', '日期格式无效']);
    else if (monday(date) !== weekStart) rowErrors.push(['date', '日期超出目标周']);
    if (row.weekday !== isoWeekday(date)) rowErrors.push(['weekday', '星期与日期不一致']);
    if (!CLOCK.test(String(start || ''))) rowErrors.push(['start', '开始时间必须为 HH:mm']);
    if (!CLOCK.test(String(end || ''))) rowErrors.push(['end', '结束时间必须为 HH:mm']);
    const startMin = parseClock(start); const endMin = parseClock(end);
    if (Number.isFinite(startMin) && Number.isFinite(endMin) && (startMin >= endMin || startMin % 15 || endMin % 15)) rowErrors.push(['time', '时段必须为同日、15 分钟对齐的连续区间']);
    if (row.scope === 'role' && !ROLE_NAMES.includes(role)) rowErrors.push(['role', '岗位范围无效']);
    if (!['all', 'role'].includes(row.scope)) rowErrors.push(['scope', 'scope 必须为 all 或 role']);
    const numbers = [row.minimum, row.target, row.maximum];
    for (const field of ['minimum', 'target', 'maximum']) {
      if (!Number.isSafeInteger(row[field]) || row[field] < 0) rowErrors.push([field, '人数必须是非负整数']);
    }
    if (numbers.every(Number.isSafeInteger) && (row.minimum > row.target || row.target > row.maximum)) rowErrors.push(['target', '人数应满足最低 ≤ 目标 ≤ 最大']);
    if (allowedDates && !allowedDates.has(date)) rowErrors.push(['date', '日期超出本次导入范围']);
    if (startLimit !== null && Number.isFinite(startMin) && startMin < startLimit) rowErrors.push(['start', '开始时间超出导入范围']);
    if (endLimit !== null && Number.isFinite(endMin) && endMin > endLimit) rowErrors.push(['end', '结束时间超出导入范围']);
    if (roleLimit && role !== roleLimit) rowErrors.push(['role', '岗位超出导入范围']);
    if (row.confidence !== undefined) {
      if (!Number.isFinite(row.confidence) || row.confidence < 0 || row.confidence > 1) rowErrors.push(['confidence', '置信度必须为 0 到 1 之间的数值']);
      else if (row.confidence < 0.8) warnings.push({ rowIndex, field: 'confidence', confidence: row.confidence, reason: '置信度低于 0.8，修正后才能确认' });
    }
    rowErrors.forEach(([field, reason]) => failures.push({ rowIndex, field, reason }));
    if (rowErrors.length) return;
    for (let minute = startMin; minute < endMin; minute += 15) {
      const pointStart = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
      const pointEndMinute = minute + 15;
      const pointEnd = `${String(Math.floor(pointEndMinute / 60)).padStart(2, '0')}:${String(pointEndMinute % 60).padStart(2, '0')}`;
      const key = rowKey(date, pointStart, role);
      if (keys.has(key)) failures.push({ rowIndex, field: 'time', reason: `展开后需求点重复 ${key}` });
      keys.add(key);
      points.push({ rowIndex, date, start_time: pointStart, end_time: pointEnd, role, minimum: numbers[0], target: numbers[1], maximum: numbers[2], note: row.note || null });
    }
  });
  if (!Array.isArray(payload.uncertainties)) failures.push({ field: 'uncertainties', reason: 'uncertainties 必须是数组' });
  else for (const item of payload.uncertainties) {
    warnings.push({ rowIndex: item?.rowIndex, field: item?.field, reason: item?.reason || '待确认的不确定字段' });
  }
  if (warnings.length) failures.push({ field: 'uncertainties', reason: '仍有未处理的不确定字段或低置信度字段' });
  return { valid: failures.length === 0, payload, weekStart, points, errors: failures, warnings, totalPoints: points.length };
}

function protectSecret(secret) {
  if (!secret) return Promise.resolve('');
  if (process.platform !== 'win32') return Promise.reject(error('当前系统不支持本机密钥保护', 400));
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$s=[Console]::In.ReadToEnd(); ConvertFrom-SecureString (ConvertTo-SecureString $s -AsPlainText -Force)'], { windowsHide: true });
    let out = ''; let err = '';
    child.stdout.on('data', data => { out += data; }); child.stderr.on('data', data => { err += data; });
    child.on('error', reject); child.on('close', code => code === 0 && out.trim() ? resolve(`dpapi:${out.trim()}`) : reject(error(err || '无法在本机加密保存密钥')));
    child.stdin.end(secret);
  });
}
function unprotectSecret(value) {
  if (!value) return Promise.resolve('');
  if (!String(value).startsWith('dpapi:') || process.platform !== 'win32') return Promise.resolve('');
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$s=[Console]::In.ReadToEnd(); ConvertTo-SecureString $s | ForEach-Object { $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($_); try {[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)} finally {[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)} }'], { windowsHide: true });
    let out = ''; let err = ''; child.stdout.on('data', data => { out += data; }); child.stderr.on('data', data => { err += data; }); child.on('error', reject); child.on('close', code => code === 0 ? resolve(out.trim()) : reject(error(err || '无法读取 AI 密钥'))); child.stdin.end(String(value).slice(6));
  });
}
function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some(item => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
function ensureTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS demand_import_logs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, source_type TEXT NOT NULL, input_sha256 TEXT NOT NULL, model_summary TEXT NOT NULL, structured_json TEXT NOT NULL, status TEXT NOT NULL, confirmed_at TEXT); CREATE TABLE IF NOT EXISTS ai_config (id INTEGER PRIMARY KEY CHECK (id = 1), provider TEXT NOT NULL DEFAULT 'chat-completions', base_url TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 0, send_scope TEXT NOT NULL DEFAULT '', encrypted_api_key TEXT NOT NULL DEFAULT '', image_retention_enabled INTEGER NOT NULL DEFAULT 0, image_retention_days INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`);
  ensureColumn(db, 'demand_import_logs', 'image_path', 'TEXT');
  ensureColumn(db, 'demand_import_logs', 'image_expires_at', 'TEXT');
  ensureColumn(db, 'ai_config', 'image_retention_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'ai_config', 'image_retention_days', 'INTEGER NOT NULL DEFAULT 0');
}
function firstRow(db, point) { return db.prepare('SELECT * FROM demands WHERE date = ? AND start_time = ? AND role = ?').get(point.date, point.start_time, point.role); }
function previewAgainstDb(db, result, scope = {}) {
  const changes = result.points.map(point => { const existing = firstRow(db, point); return { ...point, action: existing ? 'update' : 'insert', existing: existing || null }; });
  const normalisedScope = normaliseScope(scope);
  // The preview also describes what will be overwritten. Reject a stale snapshot
  // if another edit has changed any of those rows before confirmation.
  const token = result.valid ? sha(JSON.stringify({ payload: result.payload, scope: normalisedScope, changes })) : null;
  return { ...result, scope: normalisedScope, changes, token };
}
function localTextToPayload(text, weekStart) {
  const rows = [], uncertainties = [];
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim());
  for (const [rowIndex, line] of lines.entries()) {
    if (!line) continue;
    const dateMatch = line.match(/(20\d{2}-\d{2}-\d{2})/); const timeMatch = line.match(/(\d{1,2}:\d{2})\s*[-~至到]\s*(\d{1,2}:\d{2})/); const numbers = [...line.matchAll(/(?:^|\s)(\d+)\s*[/,，\s]\s*(\d+)\s*[/,，\s]\s*(\d+)(?:\s|$)/g)][0];
    if (!dateMatch || !timeMatch || !numbers) {
      uncertainties.push({ rowIndex, field: 'text', reason: '未识别出日期、时段和三档人数，请修正后重试' });
      continue;
    }
    const role = line.includes('值班') ? '值班' : line.includes('经理') ? '店经理' : line.includes('普通') ? '普通伙伴' : line.includes('灵工') ? '灵工' : DEMAND_ALL;
    rows.push({ date: dateMatch[1], weekday: isoWeekday(dateMatch[1]), start: timeMatch[1].padStart(5, '0'), end: timeMatch[2].padStart(5, '0'), scope: role === DEMAND_ALL ? 'all' : 'role', ...(role === DEMAND_ALL ? {} : { role }), minimum: Number(numbers[1]), target: Number(numbers[2]), maximum: Number(numbers[3]) });
  }
  return { version: 1, weekStart, rows, uncertainties };
}

export function createDemandImport({ db, validateDemand = null, assertWritable = () => {}, logDirectory = null } = {}) {
  if (!db) throw new Error('createDemandImport 需要 SQLite 数据库');
  ensureTables(db);
  const imagesDirectory = path.resolve(logDirectory || path.join(process.cwd(), 'data', IMAGE_DIRECTORY));
  function removeExpiredImages() {
    if (!fs.existsSync(imagesDirectory)) return;
    const now = Date.now();
    const known = new Map(db.prepare('SELECT image_path, image_expires_at FROM demand_import_logs WHERE image_path IS NOT NULL').all().map(row => [path.resolve(process.cwd(), row.image_path), row.image_expires_at ? Date.parse(row.image_expires_at) : now]));
    for (const file of fs.readdirSync(imagesDirectory)) {
      const target = path.join(imagesDirectory, file);
      try {
        const stat = fs.statSync(target);
        if (stat.isFile() && ((known.has(path.resolve(target)) && known.get(path.resolve(target)) <= now) || (!known.has(path.resolve(target)) && stat.mtimeMs < now - 24 * 60 * 60 * 1000))) fs.rmSync(target);
      } catch { /* best effort cleanup */ }
    }
  }
  function retainImage(value, config, logId) {
    if (!value || !config.enabled || config.days <= 0) return { imagePath: null, imageExpiresAt: null };
    if (imageDataBytes(value) > MAX_IMAGE_BYTES) throw error('截图超过 10 MB', 413);
    const raw = String(value); const comma = raw.indexOf(',');
    if (comma < 0 || !/^data:image\/(?:png|jpeg|webp);base64,/i.test(raw.slice(0, comma + 1))) throw error('截图格式必须为 PNG、JPEG 或 WebP');
    fs.mkdirSync(imagesDirectory, { recursive: true });
    removeExpiredImages();
    const filename = `${logId}.${imageExtension(value)}`;
    const imagePath = path.join(imagesDirectory, filename);
    fs.writeFileSync(imagePath, Buffer.from(raw.slice(comma + 1), 'base64'), { mode: 0o600 });
    const expires = new Date(Date.now() + config.days * 86400000).toISOString();
    return { imagePath: path.relative(process.cwd(), imagePath), imageExpiresAt: expires };
  }
  const doValidate = (document, options) => {
    const result = validateDemandDocument(document, { ...options, scope: normaliseScope(options?.scope || options) });
    if (result.valid && typeof validateDemand === 'function') {
      for (const point of result.points) { try { validateDemand(point); } catch (e) { result.valid = false; result.errors.push({ rowIndex: point.rowIndex, field: 'time', reason: e.message }); } }
    }
    return result;
  };
  function localAudit(document, scope = {}) {
    const result = doValidate(document, { scope });
    const minimum = result.points.reduce((sum, row) => sum + Number(row.minimum || 0), 0);
    const target = result.points.reduce((sum, row) => sum + Number(row.target || 0), 0);
    const maximum = result.points.reduce((sum, row) => sum + Number(row.maximum || 0), 0);
    const roleCounts = Object.fromEntries([...new Set(result.points.map(row => row.role))].map(role => [role, result.points.filter(row => row.role === role).length]));
    const suggestions = [];
    if (result.errors.length) suggestions.push('先修正标红字段，再重新预览。');
    if (result.warnings.length) suggestions.push('确认不确定的日期、时间、岗位和低置信度字段。');
    if (!result.points.length) suggestions.push('至少提供一个连续的 15 分钟需求区间。');
    if (result.points.length && !result.errors.length) suggestions.push('可确认写入，服务端会在事务中覆盖选定范围内的同岗位需求。');
    return { valid: result.valid, errors: result.errors, warnings: result.warnings, summary: { points: result.points.length, minimum, target, maximum, roleCounts }, suggestions };
  }
  function getConfig() {
    const row = db.prepare('SELECT provider, base_url, model, enabled, send_scope, image_retention_enabled, image_retention_days, updated_at FROM ai_config WHERE id=1').get();
    const scope = row?.send_scope ? JSON.parse(row.send_scope) : null;
    return {
      provider: 'chat-completions', base_url: '', model: '', ...row, enabled: Boolean(row?.enabled),
      send_scope: { confirmed: scope?.confirmed === true, fields: Array.isArray(scope?.fields) ? scope.fields : [] },
      image_retention: imageRetentionConfig(row), configured: Boolean(row?.base_url && row.model),
    };
  }
  async function callAI(config, prompt, image = null, demandFormat = true) {
    if (!config.enabled) throw error('外部 AI 未启用，已保持本地模式', 409);
    const scope = config.send_scope || {};
    if (!scope.confirmed) throw error('必须明确确认发送范围后才能调用外部 AI', 409);
    if (!config.base_url || !config.model) throw error('外部 AI 配置不完整', 400);
    const stored = db.prepare('SELECT encrypted_api_key FROM ai_config WHERE id=1').get(); const key = await unprotectSecret(stored?.encrypted_api_key || '');
    const url = `${String(config.base_url).replace(/\/$/, '')}/chat/completions`;
    const structuredPrompt = demandFormat ? `${prompt}\n只返回符合以下需求交换格式 v1 的 JSON，不要 Markdown、解释或额外字段。时间按 HH:mm，需求连续展开由本地校验器完成。字段结构：${safeJson(DEMAND_SCHEMA)}` : prompt;
    const content = [{ type: 'text', text: structuredPrompt }]; if (image) content.push({ type: 'image_url', image_url: { url: image } });
    const requestBody = { model: config.model, temperature: 0, messages: [{ role: 'user', content }], response_format: { type: 'json_schema', json_schema: { name: 'demand_exchange_v1', strict: false, schema: DEMAND_SCHEMA } } };
    const requestAI = format => fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ ...requestBody, response_format: format }), signal: AbortSignal.timeout(60000),
    });
    let response;
    try {
      response = await requestAI(demandFormat ? requestBody.response_format : { type: 'json_object' });
      if (demandFormat && response.status === 400) response = await requestAI({ type: 'json_object' });
    } catch {
      throw error('外部 AI 连接失败，请检查服务地址和网络', 502);
    }
    if (!response.ok) throw error(`外部 AI 请求失败（${response.status}）`, 502);
    const result = await response.json().catch(() => { throw error('外部 AI 返回不是有效 JSON', 502); });
    const raw = result?.choices?.[0]?.message?.content; if (!raw) throw error('外部 AI 返回为空', 502);
    try { return typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { throw error('外部 AI 返回不是有效 JSON', 502); }
  }
  return async function handle(pathname, request) {
    const method = request.method || 'GET';
    if (pathname === '/api/import/preview' && method === 'POST') {
      const body = await readBody(request); const source = body.source || 'json'; let document = body.payload || body.document;
      if (source === 'text' && typeof body.text === 'string') document = localTextToPayload(body.text, body.weekStart);
      if (source === 'image' && body.image) { const raw = String(body.image); if (!validImageData(raw)) throw error('截图格式必须为 PNG、JPEG 或 WebP'); if (imageDataBytes(raw) > MAX_IMAGE_BYTES) throw error('截图超过 10 MB', 413); const config = getConfig(); const scope = normaliseScope(body.scope || { dates: body.dates }, true); document = config.enabled ? await callAI(config, `请从截图识别需求并只返回规格 v1 JSON。目标周一为 ${body.weekStart}。用户选择的导入范围是 ${safeJson(scope)}，范围外内容请列入 uncertainties，不要猜测。`, raw) : { version: 1, weekStart: body.weekStart, rows: [], uncertainties: [{ rowIndex: 0, field: 'image', reason: '外部 AI 未启用，请先在设置中启用，或粘贴 AI 生成的 JSON' }] }; }
      if (!document) throw error('缺少需求 JSON、文字或截图');
      const scope = normaliseScope(body.scope || { dates: body.dates }, true);
      const result = previewAgainstDb(db, doValidate(document, { scope, weekStart: body.weekStart }), scope);
      return { ok: true, preview: result, source, inputSha256: sha(safeJson({ document, imageSha256: body.image ? sha(body.image) : null })) };
    }
    if (pathname === '/api/import/confirm' && method === 'POST') {
      const body = await readBody(request);
      assertWritable();
      const scope = normaliseScope(body.scope || {}, true);
      const result = previewAgainstDb(db, doValidate(body.payload || body.document, { scope, weekStart: body.weekStart }), scope);
      if (!result.valid) throw error('需求导入仍有错误或未处理字段', 422, { preview: result });
      if (!body.token || body.token !== result.token) throw error('预览已失效，需求或导入内容有变化，请重新预览', 409);
      const now = new Date().toISOString(); const logId = `import-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const config = getConfig();
      const retained = sourceIsImage(body.source) ? retainImage(body.image, config.image_retention, logId) : { imagePath: null, imageExpiresAt: null };
      db.exec('BEGIN');
      try {
        const insertDemand = db.prepare('INSERT INTO demands (id,date,start_time,end_time,role,minimum,target,maximum) VALUES (?,?,?,?,?,?,?,?)');
        const updateDemand = db.prepare('UPDATE demands SET end_time=?, minimum=?, target=?, maximum=? WHERE id=?');
        for (const point of result.points) {
          const existing = firstRow(db, point);
          if (existing) updateDemand.run(point.end_time, point.minimum, point.target, point.maximum, existing.id);
          else { const demandId = ['demand', point.date, point.start_time.replace(':', ''), point.role, crypto.createHash('sha1').update(rowKey(point.date, point.start_time, point.role)).digest('hex').slice(0, 8)].join('-'); insertDemand.run(demandId, point.date, point.start_time, point.end_time, point.role, point.minimum, point.target, point.maximum); }
        }
        db.prepare('INSERT INTO demand_import_logs (id,created_at,source_type,input_sha256,model_summary,structured_json,status,confirmed_at,image_path,image_expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(logId, now, body.source || 'json', sha(safeJson({ document: body.payload || body.document, imageSha256: body.image ? sha(body.image) : null })), JSON.stringify(sanitiseModelSummary(body.modelSummary || { provider: 'local', enabled: false })), safeJson(result.payload), 'confirmed', now, retained.imagePath, retained.imageExpiresAt);
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch {} if (retained.imagePath) { try { fs.rmSync(path.resolve(process.cwd(), retained.imagePath)); } catch {} } throw e; }
      return { ok: true, imported: result.points.length, logId, changes: result.changes };
    }
    if (pathname === '/api/import/logs' && method === 'GET') return { ok: true, logs: db.prepare('SELECT id,created_at,source_type,input_sha256,model_summary,status,confirmed_at,image_path,image_expires_at FROM demand_import_logs ORDER BY created_at DESC LIMIT 100').all() };
    if (pathname === '/api/ai/config' && method === 'GET') return { ok: true, config: getConfig() };
    if (pathname === '/api/ai/config' && method === 'POST') {
      const body = await readBody(request); const provider = String(body.provider || 'chat-completions'); const baseUrl = String(body.base_url || '').trim(); const model = String(body.model || '').trim(); const enabled = body.enabled === true; const scope = { confirmed: body.send_scope?.confirmed === true, fields: Array.isArray(body.send_scope?.fields) ? body.send_scope.fields : [] }; const retentionEnabled = Boolean(body.image_retention_enabled ?? body.image_retention?.enabled); const retentionDays = Number(body.image_retention_days ?? body.image_retention?.days ?? 0); if (!Number.isInteger(retentionDays) || retentionDays < 0 || retentionDays > 3650) throw error('截图保留天数必须为 0–3650 的整数'); const encrypted = body.api_key ? await protectSecret(String(body.api_key)) : (db.prepare('SELECT encrypted_api_key FROM ai_config WHERE id=1').get()?.encrypted_api_key || '');
      assertWritable();
      db.prepare(`INSERT INTO ai_config (id,provider,base_url,model,enabled,send_scope,encrypted_api_key,image_retention_enabled,image_retention_days,updated_at) VALUES (1,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET provider=excluded.provider,base_url=excluded.base_url,model=excluded.model,enabled=excluded.enabled,send_scope=excluded.send_scope,encrypted_api_key=CASE WHEN excluded.encrypted_api_key='' THEN ai_config.encrypted_api_key ELSE excluded.encrypted_api_key END,image_retention_enabled=excluded.image_retention_enabled,image_retention_days=excluded.image_retention_days,updated_at=excluded.updated_at`).run(provider, baseUrl, model, enabled ? 1 : 0, JSON.stringify(scope), encrypted, retentionEnabled ? 1 : 0, retentionDays, new Date().toISOString());
      return { ok: true, config: getConfig() };
    }
    if (pathname === '/api/ai/test' && method === 'POST') {
      const config = getConfig();
      if (!config.enabled) return { ok: true, enabled: false, message: '外部 AI 已关闭，本地模式可用' };
      const output = await callAI(config, '只返回 JSON {"ok":true}，用于测试连接', null, false);
      const ok = output?.ok === true;
      return { ok, message: ok ? '连接测试成功' : '连接测试失败，模型未返回预期结果' };
    }
    if (pathname === '/api/ai/parse' && method === 'POST') {
      const body = await readBody(request); const scope = normaliseScope(body.scope || {}, true); const config = getConfig(); const document = config.enabled ? await callAI(config, body.prompt || `请将文字转换为需求交换格式 v1 JSON，目标周一为 ${body.weekStart}，范围是 ${safeJson(scope)}。文字为 ${body.text || ""}`, body.image || null) : localTextToPayload(body.text || '', body.weekStart); return { ok: true, preview: previewAgainstDb(db, doValidate(document, { scope, weekStart: body.weekStart }), scope), source: config.enabled ? 'external-ai' : 'local-parser' };
    }
    if (pathname === '/api/ai/explain' && method === 'POST') {
      const body = await readBody(request); const config = getConfig(); if (config.enabled) {
        const output = await callAI(config, `请只解释以下排班诊断，返回含有 explanation 字符串的 JSON 对象，不修改数据。${safeJson(body.diagnostics || body.schedule || {})}`, null, false);
        if (typeof output?.explanation !== 'string' || !output.explanation.trim()) throw error('外部 AI 未返回排班解释', 502);
        return { ok: true, explanation: output.explanation };
      }
      const diagnostics = body.diagnostics || {}; const gaps = Array.isArray(diagnostics.gaps) ? diagnostics.gaps : []; const doubleGaps = Array.isArray(diagnostics.doubleCoverageGaps) ? diagnostics.doubleCoverageGaps : []; const freeDays = Array.isArray(diagnostics.freeDays) ? diagnostics.freeDays : []; const lowFree = freeDays.filter(item => Number(item.free_days) < 3); const lines = [`最低需求缺口共 ${Number(diagnostics.minimumGaps || diagnostics.gaps || 0)} 人次。`, `开闭店双人值守缺口 ${doubleGaps.length} 个时段。`, `本次排班工时 ${Number(diagnostics.hours || 0).toFixed(2)} 小时，估算成本 ¥${Number(diagnostics.cost || 0).toFixed(0)}。`]; if (lowFree.length) lines.push(`空余天数低于 3 天的员工：${lowFree.map(item => `${item.name || item.employee_id}（${item.free_days} 天）`).join('、')}。`); else if (freeDays.length) lines.push('普通伙伴的每周至少 3 天空余目标当前没有发现异常。'); if (gaps.length) lines.push(`建议优先检查 ${gaps.slice(0, 3).map(item => `${item.date || ''} ${item.start_time || ''} ${item.role || ''}`).join('、')}，再通过模板微调时段或补充可用员工。`); if (doubleGaps.length) lines.push('双人窗口缺口应优先补入值班或店经理，再安排一名伙伴或灵工，避免增加管理岗重叠。'); lines.push('外部 AI 已关闭，以上为本地分析，未发送任何门店数据。'); return { ok: true, explanation: lines.join('\n') };
    }
    if (pathname === '/api/ai/audit' && method === 'POST') {
      const body = await readBody(request); return { ok: true, audit: localAudit(body.payload || body.document || {}, body.scope || {}) };
    }
    if (pathname === '/api/ai/suggest' && method === 'POST') {
      const body = await readBody(request); const audit = localAudit(body.payload || body.document || {}, body.scope || {});
      const config = getConfig();
      if (config.enabled) {
        const output = await callAI(config, `请审阅以下需求导入审计，返回含有 suggestions 字符串数组的 JSON 对象，每项是简短中文建议。${safeJson(audit)}`, null, false);
        if (!Array.isArray(output?.suggestions)) throw error('外部 AI 未返回建议列表', 502);
        return { ok: true, source: 'external-ai', suggestions: output.suggestions };
      }
      return { ok: true, source: 'local', suggestions: audit.suggestions };
    }
    throw error('接口不存在', 404);
  };
}

export { DEMAND_ALL, ROLE_NAMES, localTextToPayload, protectSecret, unprotectSecret };
