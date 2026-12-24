import assert from 'node:assert/strict';

const base = process.env.BASE_URL;
if (!base) throw new Error('Set BASE_URL to an isolated test server with a fresh database.');

async function request(path, method = 'GET', body, expected = 200) {
  const response = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, expected, method + ' ' + path + ': ' + (data.message || response.status));
  return data;
}

const initial = await request('/api/bootstrap');
if (initial.needsSetup) await request('/api/initialize', 'POST', { mode: 'demo' });
const week = initial.settings.week_start;
const readWeek = () => request('/api/bootstrap?week=' + week);
const bootstrap = await readWeek();
assert.equal(bootstrap.needsSetup, false);
assert.equal(bootstrap.employees.length, 11);
assert.ok(bootstrap.templates.length >= 4);
assert.equal(bootstrap.business_hours.find(row => row.weekday === 5)?.closing_time, '22:30');
assert.equal((await request('/api/preflight?week=' + week)).status, 'ready');

const seeded = id => bootstrap.shifts.find(row => row.id === id);
const locked = seeded('shift-1');
const other = seeded('shift-2');
const path = '/api/shifts/' + locked.id;
const swap = (first, second, status) => request('/api/shifts/swap', 'POST', {
  firstId: first.id, secondId: second.id,
  firstExpectedUpdatedAt: first.updated_at, secondExpectedUpdatedAt: second.updated_at,
}, status);
assert.equal(locked.locked, 1);
assert.ok(locked.updated_at);
const changedTime = locked.date + 'T14:45';
const original = locked;
const edited = await request(path, 'PATCH', { end_time: changedTime, expectedUpdatedAt: original.updated_at });
assert.equal(edited.end_time, changedTime);
assert.equal(edited.manager_adjusted, 1);
assert.equal(edited.locked, 1);
await request(path, 'PATCH', { end_time: original.end_time, expectedUpdatedAt: original.updated_at }, 409);
const restored = await request(path, 'PATCH', { end_time: original.end_time, expectedUpdatedAt: edited.updated_at });
assert.equal(restored.end_time, original.end_time);
assert.equal(restored.locked, 1);

// Tue 09:00–17:00 and 16:00–20:00. Only the second half of the exchange hits this block.
const first = seeded('shift-4');
const second = seeded('shift-5');
const constraint = { employee_id: first.employee_id, date: first.date };
const block = await request('/api/constraints', 'POST', {
  ...constraint, start_time: first.date + 'T18:00', end_time: first.date + 'T19:00',
}, 201);
assert.match((await swap(first, second, 400)).message, /不可排班|禁排/);
assert.deepEqual((await readWeek()).shifts, bootstrap.shifts, 'failed swap must restore both shifts');
await request('/api/constraints/' + block.id, 'DELETE');

// Cutting the shift at 13:00 invalidates its break. The constraint must also roll back.
await request('/api/constraints', 'POST', {
  ...constraint, start_time: first.date + 'T13:30', end_time: first.date + 'T18:00',
  adjustShift: {
    id: first.id, expectedUpdatedAt: first.updated_at, start_time: first.start_time, end_time: first.date + 'T13:00',
  },
}, 400);
const rolledBack = await readWeek();
assert.deepEqual(rolledBack.constraints, bootstrap.constraints);
assert.deepEqual(rolledBack.shifts, bootstrap.shifts);

const generated = await request('/api/generate', 'POST', { weekStart: week });
assert.equal(generated.committed, true, generated.message);
assert.deepEqual(generated.shifts.find(row => row.id === locked.id), locked);
const beforeCancel = (await readWeek()).shifts;
assert.deepEqual(beforeCancel.find(row => row.id === locked.id), locked, 'generation must preserve the entire locked record');
const cancelled = await request('/api/generate', 'POST', { weekStart: week, cancelled: true });
assert.equal(cancelled.status, 'cancelled');
assert.equal(cancelled.committed, false);
assert.deepEqual((await readWeek()).shifts, beforeCancel, 'cancel should preserve the roster');

console.log(JSON.stringify({ ok: true, employees: bootstrap.employees.length, templates: bootstrap.templates.length, generatedShifts: generated.shifts.length, gaps: generated.gaps.length }));
