import { createHash, randomUUID } from 'node:crypto';

const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const clock = /^(?:[01]\d|2[0-3]):(?:00|15|30|45)$/;
const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const pad = value => String(value).padStart(2, '0');
const timeAt = t => `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
// UTC keeps calendar dates independent of the host timezone.
const dateAt = (week, day) => new Date(Date.parse(`${week}T00:00:00Z`) + day * 86400000).toISOString().slice(0, 10);
const defaultRow = hours => ({ start_time: hours.opening_time, end_time: hours.closing_time, role: '全部岗位', minimum: 1, target: 2, maximum: 3 });

export function createWeekTemplates({ db, transaction, fail, checkWeek, businessHours, validateDemand }) {
  db.exec(`CREATE TABLE IF NOT EXISTS demand_templates (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, payload TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`);
  const upsert = db.prepare(`INSERT INTO demands(id,date,start_time,end_time,role,minimum,target,maximum)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(date,start_time,role) DO UPDATE SET
    end_time=excluded.end_time,minimum=excluded.minimum,target=excluded.target,maximum=excluded.maximum`);
  const lookup = db.prepare('SELECT * FROM demands WHERE date=? AND start_time=? AND role=?');
  const get = db.prepare('SELECT * FROM demand_templates WHERE id=?');

  function validateDays(days, week = '2000-01-03') {
    if (!Array.isArray(days) || days.length !== 7) fail('周需求模板必须包含七天');
    let count = 0;
    const result = days.map((day, index) => {
      if (!Array.isArray(day?.rows)) fail(`${weekdays[index]}需要时段列表`);
      const date = dateAt(week, index);
      const hours = businessHours(date);
      const occupied = new Set();
      const rows = day.rows.map((row, rowIndex) => {
        const label = `${weekdays[index]}第 ${rowIndex + 1} 段`;
        if (typeof row?.start_time !== 'string' || typeof row?.end_time !== 'string' ||
            !clock.test(row.start_time) || !clock.test(row.end_time) || row.end_time <= row.start_time) {
          fail(`${label}须在同日按 15 分钟对齐，结束时间应晚于开始时间`);
        }
        if (row.start_time < hours.opening_time || row.end_time > hours.closing_time) {
          fail(`${label}超出营业时间 ${hours.opening_time}–${hours.closing_time}`);
        }
        const { start_time, end_time, role = '全部岗位', minimum, target, maximum } = row;
        if (typeof role !== 'string') fail(`${label}岗位格式无效`);
        const rule = { start_time, end_time, role, minimum, target, maximum };
        for (let t = minutes(start_time); t < minutes(end_time); t += 15) {
          const key = `${role}|${t}`;
          if (occupied.has(key)) fail(`${label}与同岗位其他时段重叠`);
          occupied.add(key);
        }
        // All other slots have the same counts, role, weekday and checked bounds.
        validateDemand({ ...rule, date, end_time: timeAt(minutes(start_time) + 15) });
        count++;
        return rule;
      });
      return { weekday: index + 1, rows };
    });
    if (!count) fail('周需求模板至少需要一个时段');
    return result;
  }

  function decode(record) {
    const { payload, ...item } = record;
    item.enabled = Boolean(item.enabled);
    let days;
    try {
      days = JSON.parse(payload);
      return { ...item, days: validateDays(days) };
    } catch (error) {
      if (!(error instanceof SyntaxError) && error.status !== 400) throw error;
      // Keep old records available for correction without breaking new weeks.
      const editable = Array.isArray(days) && days.length === 7 &&
        days.every(day => Array.isArray(day?.rows) && day.rows.every(row => row && typeof row === 'object'));
      return { ...item, days: editable ? days : [], invalid_reason: error instanceof SyntaxError ? '模板内容无法解析' : error.message };
    }
  }
  function list() {
    return db.prepare('SELECT * FROM demand_templates ORDER BY updated_at DESC, rowid DESC').all().map(decode);
  }
  function save(data) {
    if (data?.id !== undefined && typeof data.id !== 'string') fail('周需求模板编号无效');
    const previous = data?.id ? get.get(data.id) : null;
    if (data?.id && !previous) fail('周需求模板不存在');
    const now = new Date().toISOString();
    if (previous && data.days === undefined && typeof data.enabled === 'boolean') {
      const template = decode(previous);
      if (data.enabled && template.invalid_reason) fail(template.invalid_reason);
      db.prepare('UPDATE demand_templates SET enabled=?,updated_at=? WHERE id=?').run(Number(data.enabled), now, previous.id);
      return decode(get.get(previous.id));
    }
    if (typeof data?.name !== 'string' || !data.name.trim()) fail('请输入周需求模板名称');
    const days = validateDays(data.days);
    const id = previous?.id || `demand-template-${randomUUID()}`;
    const enabled = data.enabled ?? previous?.enabled ?? true;
    db.prepare(`INSERT INTO demand_templates(id,name,payload,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,payload=excluded.payload,enabled=excluded.enabled,updated_at=excluded.updated_at`)
      .run(id, data.name.trim(), JSON.stringify(days), enabled ? 1 : 0, now, now);
    return decode(get.get(id));
  }

  function expand(date, row) {
    const points = [];
    for (let t = minutes(row.start_time); t < minutes(row.end_time); t += 15) {
      const point = { ...row, date, start_time: timeAt(t), end_time: timeAt(t + 15) };
      validateDemand(point);
      points.push(point);
    }
    return points;
  }
  function write(points) {
    for (const point of points) {
      upsert.run(`demand-${randomUUID()}`, point.date, point.start_time, point.end_time, point.role, point.minimum, point.target, point.maximum);
    }
  }
  function ensure(week) {
    checkWeek(week);
    if (db.prepare('SELECT 1 FROM demands WHERE date BETWEEN ? AND ? LIMIT 1').get(week, dateAt(week, 6))) return;
    const template = list().find(item => item.enabled && !item.invalid_reason);
    transaction(() => {
      for (let i = 0; i < weekdays.length; i++) {
        const date = dateAt(week, i);
        const rows = template?.days[i].rows;
        const source = rows?.length ? rows : [defaultRow(businessHours(date))];
        for (const row of source) write(expand(date, row));
      }
    });
  }
  function apply(data) {
    checkWeek(data?.weekStart);
    if (typeof data.id !== 'string') fail('请选择周需求模板');
    const record = get.get(data.id);
    if (!record?.enabled) fail('周需求模板不存在或已停用');
    const template = decode(record);
    if (template.invalid_reason) fail(template.invalid_reason);
    const week = weekdays.map((_, i) => dateAt(data.weekStart, i));
    const dates = data.dates === undefined ? week : data.dates;
    if (!Array.isArray(dates) || !dates.length || new Set(dates).size !== dates.length || dates.some(date => !week.includes(date))) {
      fail('请选择目标周内的日期，每天只能选择一次');
    }
    const ranges = [], points = [];
    for (const date of dates) {
      for (const row of template.days[week.indexOf(date)].rows) {
        const slots = expand(date, row);
        ranges.push({ date, ...row, count: slots.length });
        points.push(...slots);
      }
    }
    if (!points.length) fail('选中日期没有可应用的时段');
    const existing = points.map(p => lookup.get(p.date, p.start_time, p.role) ?? null);
    const updated = existing.filter(Boolean).length;
    const token = createHash('sha256').update(JSON.stringify([template.id, template.updated_at, dates, ranges, existing])).digest('hex');
    if (data.preview === true) return { ranges, updated, inserted: points.length - updated, token };
    if (token !== data.token) fail('预览已失效，请重新预览确认覆盖范围', 409);
    transaction(() => write(points));
    return { applied: [...new Set(ranges.map(row => row.date))], updated, inserted: points.length - updated };
  }
  return { list, save, ensure, apply };
}
