import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createWeekTemplates } from '../week-templates.mjs';

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE demands(id TEXT PRIMARY KEY,date TEXT,start_time TEXT,end_time TEXT,role TEXT,
  minimum INTEGER,target INTEGER,maximum INTEGER, UNIQUE(date,start_time,role))`);
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
function transaction(fn) {
  db.exec('BEGIN');
  try { const value = fn(); db.exec('COMMIT'); return value; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
const weekday = date => new Date(date + 'T00:00:00Z').getUTCDay();
const businessHours = date => ({ opening_time: '07:00', closing_time: weekday(date) === 5 ? '22:30' : '22:00' });
const roles = ['值班', '普通伙伴'];
const weekly = createWeekTemplates({
  db, transaction, fail, businessHours, roles,
  checkWeek(week) { if (weekday(week) !== 1) fail('周一'); },
  validateDemand(point) {
    const minutes = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    if (minutes(point.end_time) - minutes(point.start_time) !== 15) fail('仅允许 15 分钟需求点');
    if (point.end_time > businessHours(point.date).closing_time) fail('超过营业时间');
    if (!['全部岗位', ...roles].includes(point.role) || !Number.isInteger(point.minimum) || point.minimum > point.target) fail('岗位或人数无效');
  }
});
const start = '2026-12-21';
const row = { start_time: '07:00', end_time: '08:00', role: '全部岗位', minimum: 2, target: 3, maximum: 4 };
const late = { ...row, start_time: '22:00', end_time: '22:30' };
const config = rows => ({ name: '测试模板', days: Array.from({ length: 7 }, (_, i) => ({ rows: i === 0 ? rows : i === 4 ? [late] : [] })) });
const all = () => db.prepare('SELECT * FROM demands ORDER BY id').all();
const forDay = date => all().filter(item => item.date === date);
weekly.ensure(start);
assert.equal(all().length, 422);
const original = all();
const saved = weekly.save(config([row, { ...row, role: '值班' }]));
assert.ok(saved.enabled);
for (const invalid of [
  [late], [row, row], [row, { ...row, start_time: '07:30', end_time: '09:00' }],
  [{ ...row, start_time: '07:13' }], [{ ...row, end_time: '06:45' }], [{ ...row, minimum: 5 }],
  [{ ...row, start_time: ['07:00'] }], [{ ...row, role: {} }],
]) assert.throws(() => weekly.save(config(invalid)));
assert.equal(weekly.list().length, 1);
const data = { id: saved.id, weekStart: start, dates: [start] };
for (const dates of [[], [start, start], ['2026-12-28'], [start, 'bad']]) assert.throws(() => weekly.apply({ ...data, dates, preview: true }));
const preview = weekly.apply({ ...data, preview: true });
assert.equal(preview.inserted, 4);
assert.equal(preview.updated, 4);
assert.deepEqual(all(), original);
assert.throws(() => weekly.apply({ ...data, token: 'stale' }));
assert.throws(() => weekly.apply({ ...data, dates: ['2026-12-25'], token: preview.token }));
db.exec("CREATE TRIGGER block_changes BEFORE INSERT ON demands WHEN NEW.role='值班' BEGIN SELECT RAISE(ABORT,'模拟写入故障'); END;");
assert.throws(() => weekly.apply({ ...data, token: preview.token }), /模拟写入故障/);
assert.deepEqual(all(), original);
db.exec('DROP TRIGGER block_changes');
weekly.apply({ ...data, token: preview.token });
assert.equal(forDay(start).length, 64);
assert.equal(forDay(start).filter(p => p.minimum === 2).length, 8);
assert.deepEqual(all().filter(p => p.date !== start || p.start_time >= '08:00'), original.filter(p => p.date !== start || p.start_time >= '08:00'));
assert.throws(() => weekly.apply({ ...data, token: preview.token }));
const before = all();
weekly.ensure(start);
assert.deepEqual(all(), before);
const corrupt = db.prepare("INSERT INTO demand_templates VALUES(?, '损坏', ?, 1, '2099', '2099')");
corrupt.run('bad-json', '{{');
corrupt.run('duplicates', JSON.stringify(config([row, row]).days));
assert.equal(weekly.list().filter(t => t.invalid_reason).length, 2);
weekly.ensure('2026-12-28');
assert.equal(forDay('2026-12-28').length, 8);
assert.equal(forDay('2027-01-01').length, 2);
weekly.save({ id: saved.id, enabled: false });
assert.throws(() => weekly.apply({ ...data, preview: true }));
weekly.ensure('2027-01-04');
assert.equal(forDay('2027-01-04').length, 60);
assert.equal(weekly.save({ id: saved.id, enabled: true }).enabled, true);
db.close();
console.log('周需求模板保存、默认初始化、损坏模板回退、指定日预览与事务应用通过');
