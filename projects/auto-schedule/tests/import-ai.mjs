import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDemandImport, validateDemandDocument, localTextToPayload } from '../demand-import.mjs';

const valid = { version: 1, weekStart: '2026-12-21', rows: [{ date: '2026-12-21', weekday: 1, start: '07:00', end: '10:00', scope: 'all', minimum: 1, target: 2, maximum: 3 }], uncertainties: [] };
const preview = validateDemandDocument(valid);
assert.equal(preview.valid, true);
assert.equal(preview.points.length, 12);
assert.equal(validateDemandDocument({ ...valid, rows: [{ ...valid.rows[0], weekday: 2 }] }).valid, false);
assert.equal(validateDemandDocument({ ...valid, rows: [{ ...valid.rows[0], start: '07:05' }] }).valid, false);
assert.equal(validateDemandDocument({ ...valid, uncertainties: [{ rowIndex: 0, field: 'start', reason: '不确定' }] }).valid, false);
assert.equal(localTextToPayload('2026-12-21 07:00-10:00 1/2/3', '2026-12-21').rows.length, 1);
for (const patch of [
  { minimum: null }, { minimum: '' }, { minimum: false }, { minimum: '1' },
  { date: '2026-12-28' }, { date: '2026-12-20', weekday: 7 },
  { scope: 'role', role: '全部岗位' }, { scope: 'typo', role: '值班' },
  { confidence: 0.4 }, { confidence: 'unknown' },
]) {
  assert.equal(validateDemandDocument({ ...valid, rows: [{ ...valid.rows[0], ...patch }] }).valid, false, JSON.stringify(patch));
}
for (const patch of [{ rows: [] }, { uncertainties: null }, { uncertainties: [null] }, { uncertainties: [{}] }]) {
  assert.equal(validateDemandDocument({ ...valid, ...patch }).valid, false, JSON.stringify(patch));
}
assert.equal(validateDemandDocument({ ...valid, weekStart: '2026-02-23', rows: [{ ...valid.rows[0], date: '2026-02-29', weekday: 7 }] }).valid, false);
const mixedText = localTextToPayload('2026-12-21 07:00-10:00 1/2/3\n2026-12-21 时间未知 1/2/3', valid.weekStart);
assert.equal(validateDemandDocument(mixedText).valid, false);
assert.equal(mixedText.uncertainties[0].rowIndex, 1);

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE demands (id TEXT PRIMARY KEY, date TEXT, start_time TEXT, end_time TEXT, role TEXT, minimum INTEGER, target INTEGER, maximum INTEGER)');
let readOnly = false;
const handler = createDemandImport({ db, assertWritable() { if (readOnly) throw new Error('只读'); } });
const request = body => ({ method: 'POST', on(event, callback) { if (event === 'data') callback(JSON.stringify(body)); if (event === 'end') callback(); } });
const emptyConfig = await handler('/api/ai/config', { method: 'GET' });
assert.deepEqual(emptyConfig.config.send_scope, { confirmed: false, fields: [] });
const wrongWeek = await handler('/api/import/preview', request({ weekStart: '2026-12-28', payload: valid }));
assert.equal(wrongWeek.preview.valid, false);
assert.equal(wrongWeek.preview.token, null);
const badSource = await handler('/api/import/preview', request({ source: 'text', weekStart: valid.weekStart, text: '2026-12-21 07:00-10:00 1/2/3\n错误行' }));
assert.equal(badSource.preview.valid, false);
assert.equal(badSource.preview.token, null);
const first = await handler('/api/import/preview', request({ payload: valid }));
assert.equal(first.preview.totalPoints, 12);
await assert.rejects(() => handler('/api/import/confirm', request({ weekStart: '2026-12-28', payload: valid, token: first.preview.token })), /错误|目标周/);
readOnly = true;
await assert.rejects(() => handler('/api/import/confirm', request({ payload: valid, token: first.preview.token })), /只读/);
readOnly = false;
const committed = await handler('/api/import/confirm', request({ payload: valid, token: first.preview.token }));
assert.equal(committed.imported, 12);
assert.equal(db.prepare('SELECT COUNT(*) AS count FROM demands').get().count, 12);

const scopedDocument = { ...valid, rows: [...valid.rows, { ...valid.rows[0], date: '2026-12-22', weekday: 2, minimum: 2, target: 2, maximum: 3 }] };
const scoped = await handler('/api/import/preview', request({ payload: valid, scope: { dates: ['2026-12-21'] } }));
assert.equal(scoped.preview.valid, true);
assert.equal(scoped.preview.totalPoints, 12);
assert.deepEqual(scoped.preview.scope.dates, ['2026-12-21']);
await assert.rejects(() => handler('/api/import/confirm', request({ payload: scopedDocument, scope: { dates: ['2026-12-21'] }, token: scoped.preview.token })), /错误|不确定/);
assert.equal(db.prepare('SELECT COUNT(*) AS count FROM demands').get().count, 12);
await assert.rejects(() => handler('/api/import/preview', request({ payload: valid, scope: { start: '07:05', end: '08:00' } })), /范围时间/);
const roleOutOfScope = await handler('/api/import/preview', request({ payload: valid, scope: { role: '值班' } }));
assert.equal(roleOutOfScope.preview.valid, false);
assert.match(roleOutOfScope.preview.errors[0].reason, /岗位超出/);

const corrected = { ...valid, rows: [{ ...valid.rows[0], minimum: 2, target: 3, maximum: 4 }] };
const correctedPreview = await handler('/api/import/preview', request({ payload: corrected }));
assert.equal(correctedPreview.preview.points[0].minimum, 2);
db.prepare('UPDATE demands SET maximum=8 WHERE start_time=?').run('07:00');
await assert.rejects(() => handler('/api/import/confirm', request({ payload: corrected, token: correctedPreview.preview.token })), /重新预览/);
assert.equal(db.prepare('SELECT maximum FROM demands WHERE start_time=?').get('07:00').maximum, 8);
assert.equal(db.prepare('SELECT count(*) AS n FROM demand_import_logs').get().n, 1);

const retentionDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-import-'));
const retentionDb = new DatabaseSync(':memory:');
retentionDb.exec('CREATE TABLE demands (id TEXT PRIMARY KEY, date TEXT, start_time TEXT, end_time TEXT, role TEXT, minimum INTEGER, target INTEGER, maximum INTEGER)');
const retentionHandler = createDemandImport({ db: retentionDb, logDirectory: retentionDirectory });
const savedConfig = await retentionHandler('/api/ai/config', request({ enabled: false, image_retention_enabled: true, image_retention_days: 7 }));
assert.equal(savedConfig.config.image_retention.enabled, true);
assert.equal(savedConfig.config.image_retention.days, 7);
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
await assert.rejects(() => retentionHandler('/api/import/preview', request({ source: 'image', image: `data:image/png;base64,${'A'.repeat(14 * 1024 * 1024)}`, weekStart: valid.weekStart })), /10 MB/);
const imagePreview = await retentionHandler('/api/import/preview', request({ source: 'json', payload: valid }));
const imageCommitted = await retentionHandler('/api/import/confirm', request({ source: 'image', image, payload: valid, token: imagePreview.preview.token, modelSummary: { provider: 'mock', nested: { api_key: 'must-not-log' } } }));
assert.equal(imageCommitted.imported, 12);
const imageLog = (await retentionHandler('/api/import/logs', { method: 'GET', on() {} })).logs[0];
assert.match(imageLog.image_path, /demand-import-images|schedule-import-/);
assert.doesNotMatch(imageLog.model_summary, /must-not-log/);
assert.equal(fs.existsSync(path.resolve(process.cwd(), imageLog.image_path)), true);
fs.rmSync(retentionDirectory, { recursive: true, force: true });

const mockConfig = await retentionHandler('/api/ai/config', request({ enabled: true, base_url: 'https://mock.local/v1', model: 'mock-vision', send_scope: { confirmed: true, fields: ['image', 'dates', 'time', 'role'] } }));
assert.equal(mockConfig.config.enabled, true);
const originalFetch = globalThis.fetch;
let visualRequest = null;
globalThis.fetch = async (url, options) => {
  visualRequest = { url, body: JSON.parse(options.body) };
  return { status: 200, ok: true, async json() { return { choices: [{ message: { content: JSON.stringify(valid) } }] }; } };
};
const visualPreview = await retentionHandler('/api/import/preview', request({ source: 'image', image, weekStart: valid.weekStart, scope: { dates: ['2026-12-21'] } }));
const connectionTests = [];
for (const ok of [false, true]) {
  globalThis.fetch = async (url, options) => {
    connectionTests.push(JSON.parse(options.body));
    return { status: 200, ok: true, async json() { return { choices: [{ message: { content: JSON.stringify({ ok }) } }] }; } };
  };
  const result = await retentionHandler('/api/ai/test', request({}));
  assert.equal(result.ok, ok);
  assert.match(result.message, ok ? /成功/ : /失败/);
}
assert.equal(connectionTests[0].response_format.type, 'json_object');
globalThis.fetch = async (url, options) => {
  const body = JSON.parse(options.body);
  assert.equal(body.response_format.type, 'json_object');
  const payload = body.messages[0].content[0].text.includes('explanation')
    ? { explanation: '已检查本周班次。' } : { suggestions: ['复查需求'] };
  return { status: 200, ok: true, async json() { return { choices: [{ message: { content: JSON.stringify(payload) } }] }; } };
};
const explanation = await retentionHandler('/api/ai/explain', request({ diagnostics: { minimumGaps: 2 } }));
assert.equal(explanation.explanation, '已检查本周班次。');
const suggested = await retentionHandler('/api/ai/suggest', request({ payload: valid }));
assert.deepEqual(suggested.suggestions, ['复查需求']);
globalThis.fetch = async () => { throw new Error('unavailable'); };
await assert.rejects(() => retentionHandler('/api/ai/test', request({})), /连接失败/);
globalThis.fetch = originalFetch;
assert.equal(visualPreview.preview.valid, true);
assert.equal(visualRequest.body.response_format.type, 'json_schema');
assert.equal(visualRequest.body.messages[0].content[1].type, 'image_url');

const invalid = { ...valid, rows: [{ ...valid.rows[0], minimum: 3, target: 2 }] };
await assert.rejects(() => handler('/api/import/confirm', request({ payload: invalid })), /错误|不确定/);
assert.equal(db.prepare('SELECT COUNT(*) AS count FROM demands').get().count, 12);
console.log('需求导入与 AI 本地模式测试通过');
