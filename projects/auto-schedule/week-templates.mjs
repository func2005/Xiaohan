const weekdays = [1, 2, 3, 4, 5, 6, 7];
const clockMinutes = value => Number(String(value).slice(0, 2)) * 60 + Number(String(value).slice(3, 5));
const pad = value => String(value).padStart(2, '0');
// Use UTC midnight here. Parsing a local midnight and converting it with
// toISOString shifts the generated week to the previous calendar day in
// timezones east of UTC, which used to make a new week collide with Sunday.
const dateAt = (week, day) => new Date(Date.parse(`${week}T00:00:00Z`) + day * 86400000).toISOString().slice(0, 10);

export function createWeekTemplates({ db, transaction, fail, checkWeek, businessHours, validateDemand, roles }) {
  db.exec(`CREATE TABLE IF NOT EXISTS demand_templates (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, payload TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`);
  function list() {
    return db.prepare('SELECT id,name,enabled,created_at,updated_at,payload FROM demand_templates ORDER BY updated_at DESC').all()
      .map(item => ({ ...item, enabled: Boolean(item.enabled), days: JSON.parse(item.payload) }));
  }
  function save(data) {
    if (!data?.name?.trim() || !Array.isArray(data.days)) fail('周需求模板需要名称和七天配置');
    if (data.days.length !== 7) fail('周需求模板必须包含七天');
    for (const day of data.days) {
      if (!Array.isArray(day.rows)) fail('周需求模板每天需要时段列表');
      for (const row of day.rows) {
        const candidate = { ...row, date: '2000-01-03', role: row.role || '全部岗位' };
        validateDemand(candidate);
      }
    }
    const id = data.id || `demand-template-${Date.now()}`;
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO demand_templates(id,name,payload,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,payload=excluded.payload,enabled=excluded.enabled,updated_at=excluded.updated_at`)
      .run(id, data.name.trim(), JSON.stringify(data.days), data.enabled === false ? 0 : 1, now, now);
    return list().find(item => item.id === id);
  }
  function ensure(week) {
    checkWeek(week);
    if (db.prepare('SELECT 1 FROM demands WHERE date BETWEEN ? AND ? LIMIT 1').get(week, dateAt(week, 6))) return;
    const template = db.prepare('SELECT * FROM demand_templates WHERE enabled=1 ORDER BY updated_at DESC LIMIT 1').get();
    const insert = db.prepare('INSERT INTO demands(id,date,start_time,end_time,role,minimum,target,maximum) VALUES(?,?,?,?,?,?,?,?)');
    transaction(() => {
      for (let day = 0; day < 7; day += 1) {
        const date = dateAt(week, day);
        const hours = businessHours(date);
        const rows = template ? JSON.parse(template.payload)[day]?.rows || [] : [];
        const source = rows.length ? rows : [{ start_time: hours.opening_time, end_time: hours.closing_time, role: '全部岗位', minimum: 1, target: 2, maximum: 3 }];
        for (const row of source) {
          let start = clockMinutes(row.start_time), end = clockMinutes(row.end_time);
          start = Math.max(start, clockMinutes(hours.opening_time)); end = Math.min(end, clockMinutes(hours.closing_time));
          for (let t = start; t + 15 <= end; t += 15) {
            const candidate = { date, start_time: `${pad(Math.floor(t / 60))}:${pad(t % 60)}`, end_time: `${pad(Math.floor((t + 15) / 60))}:${pad((t + 15) % 60)}`, role: row.role || '全部岗位', minimum: Number(row.minimum), target: Number(row.target), maximum: Number(row.maximum) };
            validateDemand(candidate);
            insert.run(`demand-${date}-${t}-${candidate.role}`, date, candidate.start_time, candidate.end_time, candidate.role, candidate.minimum, candidate.target, candidate.maximum);
          }
        }
      }
    });
  }
  function apply(data) {
    checkWeek(data.weekStart);
    const template = db.prepare('SELECT * FROM demand_templates WHERE id = ? AND enabled = 1').get(data.id);
    if (!template) fail('周需求模板不存在或已停用');
    const dates = Array.isArray(data.dates) && data.dates.length ? data.dates : Array.from({length: 7}, (_, index) => dateAt(data.weekStart, index));
    const days = JSON.parse(template.payload);
    transaction(() => {
      for (const date of dates) {
        const dayIndex = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${data.weekStart}T00:00:00Z`)) / 86400000);
        if (dayIndex < 0 || dayIndex > 6) fail('模板应用日期必须位于目标周');
        db.prepare('DELETE FROM demands WHERE date = ?').run(date);
        const hours = businessHours(date); const rows = days[dayIndex]?.rows || [];
        for (const row of rows) {
          let start = Math.max(clockMinutes(row.start_time), clockMinutes(hours.opening_time));
          const end = Math.min(clockMinutes(row.end_time), clockMinutes(hours.closing_time));
          for (; start + 15 <= end; start += 15) {
            const candidate = { date, start_time: `${pad(Math.floor(start / 60))}:${pad(start % 60)}`, end_time: `${pad(Math.floor((start + 15) / 60))}:${pad((start + 15) % 60)}`, role: row.role || '全部岗位', minimum: Number(row.minimum), target: Number(row.target), maximum: Number(row.maximum) };
            validateDemand(candidate);
            db.prepare('INSERT INTO demands(id,date,start_time,end_time,role,minimum,target,maximum) VALUES(?,?,?,?,?,?,?,?)').run(`demand-${date}-${start}-${candidate.role}`, date, candidate.start_time, candidate.end_time, candidate.role, candidate.minimum, candidate.target, candidate.maximum);
          }
        }
      }
    });
    return { applied: dates };
  }
  return { list, save, ensure, apply };
}
