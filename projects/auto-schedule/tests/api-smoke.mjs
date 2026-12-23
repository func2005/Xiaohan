const base = process.env.BASE_URL;
if (!base) throw new Error('Set BASE_URL to an isolated test server with a fresh database.');
const { data: { settings: { week_start: week } } } = await request('/api/bootstrap');

async function request(path, options = {}) {
  const response = await fetch(`${base}${path}`, { headers: { 'content-type': 'application/json' }, ...options });
  const data = await response.json();
  return { response, data };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const bootstrap = await request(`/api/bootstrap?week=${week}`);
assert(bootstrap.response.ok, 'bootstrap should return 200');
assert(bootstrap.data.employees.length === 11, 'default employee seed should contain 11 rows');
assert(bootstrap.data.templates.length >= 4, 'default templates should be present');
assert(bootstrap.data.business_hours.find(row => row.weekday === 5)?.closing_time === '22:30', 'Friday should close at 22:30');
const preflight = await request(`/api/preflight?week=${week}`);
assert(preflight.response.ok && preflight.data.status === 'ready', 'preflight should be ready for the default seed');

const locked = bootstrap.data.shifts.find(row => row.locked);
const lockedEdit = await request(`/api/shifts/${locked.id}`, {
  method: 'PATCH',
  body: JSON.stringify({ start_time: `${locked.date}T07:00` }),
});
assert(lockedEdit.response.ok && lockedEdit.data.locked === 1, 'locked shifts remain editable and stay locked for generation');

const generated = await request('/api/generate', {
  method: 'POST',
  body: JSON.stringify({ weekStart: week }),
});
assert(generated.response.ok && generated.data.committed, 'generation should commit a result');
assert(generated.data.shifts.some(row => row.id === locked.id), 'generation must preserve locked shifts');

const beforeCancel = JSON.stringify((await request(`/api/bootstrap?week=${week}`)).data.shifts);
const cancelled = await request('/api/generate', {
  method: 'POST',
  body: JSON.stringify({ weekStart: week, cancelled: true }),
});
const afterCancel = JSON.stringify((await request(`/api/bootstrap?week=${week}`)).data.shifts);
assert(cancelled.data.status === 'cancelled' && cancelled.data.committed === false, 'cancel should not commit');
assert(beforeCancel === afterCancel, 'cancel should preserve the roster');

console.log(JSON.stringify({ ok: true, employees: bootstrap.data.employees.length, templates: bootstrap.data.templates.length, generatedShifts: generated.data.shifts.length, gaps: generated.data.gaps.length }));
