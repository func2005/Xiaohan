import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

const encode = { 店经理:'manager', 值班:'duty', 普通伙伴:'regular', 灵工:'flex', 全部岗位:'all', 所有伙伴:'all' };
const decode = {manager:'店经理',duty:'值班',regular:'普通伙伴',flex:'灵工'};
// Persist the contract version before the Python process starts, including
// launches that are cancelled or time out before stdout is available.
const rulesVersion = 'store-cpsat-v3';
const stageLabels = {templates:'匹配班次模板',fairness:'平衡岗位班次',target:'优化目标覆盖',excess:'减少超额排班',cost:'优化成本',hours:'优化总工时'};
const generationError = (message, status = 500) => Object.assign(new Error(message), {status});
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const dateAt = (week, day) => new Date(Date.parse(week) + day*86400000).toISOString().slice(0,10);
const minutes = time => Number(time.slice(-5,-3))*60 + Number(time.slice(-2));
const work = s => minutes(s.end_time)-minutes(s.start_time)-(s.break_start ? minutes(s.break_end)-minutes(s.break_start) : 0);
const at = (s,t) => minutes(s.start_time)<=t && minutes(s.end_time)>t;
const working = (s,t) => at(s,t) && !(s.break_start && minutes(s.break_start)<=t && minutes(s.break_end)>t);

export function generationService({db,root,fail,transaction,validateShift,bootstrap,checkWeek,preflight}) {
  db.exec(`CREATE TABLE IF NOT EXISTS generation_runs (
    id TEXT PRIMARY KEY, week TEXT NOT NULL, created TEXT NOT NULL, status TEXT NOT NULL,
    input_version TEXT, template_version TEXT, rules_version TEXT, snapshot TEXT NOT NULL,
    diagnostics TEXT, output_hash TEXT, elapsed_ms INTEGER
  )`);
  let active = null;
  const roster = week => db.prepare('SELECT * FROM shifts WHERE date BETWEEN ? AND ? ORDER BY date,start_time,id').all(week,dateAt(week,6));
  function snapshot(week) {
    const {employees,settings,demands,constraints,business_hours,templates} = bootstrap(week);
    const shifts = roster(week);
    const adjacent = db.prepare('SELECT * FROM shifts WHERE date BETWEEN ? AND ? AND date NOT BETWEEN ? AND ? ORDER BY date,start_time,id').all(dateAt(week,-6),dateAt(week,12),week,dateAt(week,6));
    return {employees,settings,demands,constraints,business_hours,templates,shifts,adjacent};
  }
  function payload(week,src) {
    const byRole = row => ({...row,role:encode[row.role]});
    const openingByWeekday = {}, closingByWeekday = {};
    for(const h of src.business_hours) {
      const d = (h.weekday+6)%7;
      openingByWeekday[d]=h.opening_time;
      closingByWeekday[d]=h.closing_time;
    }
    return {
      version:1, weekStart:week, store:{...src.settings,openingByWeekday,closingByWeekday,unavailableBufferMinutes:src.settings.buffer_minutes},
      employees:src.employees.map(byRole), shifts:src.shifts.filter(s=>s.locked).map(byRole),
      adjacentShifts:src.adjacent.map(byRole), constraints:src.constraints, demands:src.demands.map(byRole),
      templates:src.templates.filter(t=>t.enabled).map(t=>({...t, roles:t.role_scope?[encode[t.role_scope]]:[],
        employmentTypes:t.employment_type_scope?[t.employment_type_scope]:[],durationMinutes:t.duration_minutes,breakMinutes:t.break_minutes}))
    };
  }
  function runSolver(job,input,timeout) {
    const bundled = path.join(root,'runtime','python.exe');
    const local = path.join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
    const executable = fs.existsSync(bundled) ? bundled : process.env.PYTHON || (fs.existsSync(local)?local:'python');
    const script = path.join(root,'solver','schedule_solver.py');
    return new Promise((resolve,reject)=>{
      const child = job.child = spawn(executable,['-X','utf8','-B',script],{windowsHide:true,cwd:root});
      const timer = setTimeout(()=>{ job.timedOut=true; child.kill(); },timeout);
      let output='';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data',s=>{output+=s; if(output.length>16000000) { job.oversized=true; child.kill(); }});
      createInterface({input:child.stderr}).on('line',line=>{
        try { const progress=JSON.parse(line); if(progress.stage) job.stage=stageLabels[progress.stage] || progress.stage; } catch { /* not a progress event */ }
      });
      child.on('error',()=>{clearTimeout(timer);reject(generationError('求解器无法启动，请检查本地 Python 环境，已保留原班表'));});
      child.stdin.on('error',()=>{}); // close supplies the exit status on a broken pipe
      child.on('close',code=>{
        clearTimeout(timer);
        if(job.cancelled) return resolve({version:1,status:'cancelled',rulesVersion,message:'生成已取消，原班表保持不变'});
        if(job.timedOut) return reject(generationError('生成超时，已保留原班表',504));
        if(job.oversized) return reject(generationError('求解结果过大，已保留原班表'));
        try {
          const result=JSON.parse(output);
          if(code!==0 && result.status==='generated') throw Error();
          resolve(result);
        } catch {reject(generationError('求解器异常退出或返回格式无效，已保留原班表'));}
      });
      child.stdin.end(JSON.stringify(input));
    });
  }

  // Recalculate from database rows, including locked assignments, independently of CP-SAT.
  function audit(week,src,rows) {
    const employees = new Map(src.employees.map(e=>[e.id,e]));
    const hours = date => src.business_hours.find(h=>h.weekday===new Date(date).getUTCDay());
    const seen = new Set();
    const totals = new Map(src.employees.map(e=>[e.id,{employee_id:e.id,name:e.name,role:e.role,opening:0,middle:0,closing:0,hours:0}]));
    let cost=0;
    const doubleCoverageGaps=[];
    for(const s of rows) {
      const key = s.employee_id+'|'+s.date;
      if(seen.has(key)) fail('同一员工每天最多一个班次');
      seen.add(key);
      const e = employees.get(s.employee_id);
      if(!e) fail('班次员工不在本周名单内');
      if((e.role==='灵工'||e.employment_type==='灵工') && (work(s)!==120 || s.break_start || s.break_end)) fail('灵工只能连续工作两小时');
      const info=totals.get(e.id);
      const day=hours(s.date);
      info[s.start_time.endsWith(day.opening_time)?'opening':s.end_time.endsWith(day.closing_time)?'closing':'middle']++;
      info.hours+=work(s)/60;
      cost+=work(s)*e.hourly_rate/60;
    }
    for(const date of [...new Set(rows.map(s=>s.date))]) {
      const leads=rows.filter(s=>s.date===date && ['店经理','值班'].includes(employees.get(s.employee_id)?.role)).sort((a,b)=>a.start_time.localeCompare(b.start_time));
      for(let i=1;i<leads.length;i++) if(leads[i-1].end_time>leads[i].start_time) fail(`${date} 管理岗班次重叠，成本较高的管理岗不得重叠`);
    }
    for(const s of src.adjacent) seen.add(s.employee_id+'|'+s.date);
    for(const e of src.employees) {
      const net=totals.get(e.id).hours;
      if(e.role==='普通伙伴' && rows.filter(row=>row.employee_id===e.id).length>4) fail(e.name+' 本周工作超过四天');
      if(net<e.min_hours || net>e.max_hours) fail(`${e.name} 的周工时超出限制（${net.toFixed(2)}h，允许 ${e.min_hours || 0}-${e.max_hours}h）`);
      let n=0;
      for(let i=-6;i<=12;i++) {
        n=seen.has(e.id+'|'+dateAt(week,i)) ? n+1 : 0;
        if(n>6) fail(e.name+' 连续上班超过六天');
      }
    }
    for(let i=0;i<7;i++) {
      const date=dateAt(week,i),day=hours(date);
      const leads=rows.filter(s=>s.date===date && ['店经理','值班'].includes(employees.get(s.employee_id)?.role));
      if(!leads.some(s=>employees.get(s.employee_id)?.role==='值班')) fail(date+' 每个营业日必须安排至少一名值班');
      for(let t=minutes(day.opening_time);t<minutes(day.closing_time);t+=15)
        {
          const present=leads.filter(s=>working(s,t));
          if(!present.length) fail(date+' 营业时段缺少经理或值班在岗');
        }
      const openingEnd=minutes(day.opening_time)+Number(src.settings.opening_coverage_minutes||15);
      const closingStart=minutes(day.closing_time)-Number(src.settings.closing_coverage_minutes||30);
      for(let t=minutes(day.opening_time);t<Math.min(openingEnd,minutes(day.closing_time));t+=15) {
        const present=rows.filter(s=>s.date===date && working(s,t));
        const actual=present.length;
        if(actual!==2 || !present.some(s=>leads.includes(s))) fail(`${date} 开店窗口必须恰好 2 人且至少 1 名值班或店经理`);
      }
      for(let t=Math.max(minutes(day.opening_time),closingStart);t<minutes(day.closing_time);t+=15) {
        const present=rows.filter(s=>s.date===date && working(s,t));
        const actual=present.length;
        if(actual!==2 || !present.some(s=>leads.includes(s))) fail(`${date} 闭店窗口必须恰好 2 人且至少 1 名值班或店经理`);
      }
    }
    const coverage = src.demands.map(d=>{
      const actual=rows.filter(s=>s.date===d.date && (encode[d.role]==='all'||d.role===s.role) && working(s,minutes(d.start_time))).length;
      return {...d,actual,gap:Math.max(0,d.minimum-actual)};
    });
    const fairness=[...totals.values()];
    const locked=rows.filter(s=>s.locked).length;
    const freeDays=src.employees.map(e=>({employee_id:e.id,name:e.name,free_days:7-new Set(rows.filter(s=>s.employee_id===e.id).map(s=>s.date)).size}));
    return {coverage,gaps:coverage.filter(d=>d.gap),doubleCoverageGaps,summary:{locked,added:rows.length-locked,removed:src.shifts.length-locked,
      hours:fairness.reduce((sum,t)=>sum+t.hours,0),cost:Math.round(cost*100)/100,fairness,
      excess:coverage.reduce((sum,d)=>sum+Math.max(0,d.actual-d.target),0),
      targetShortage:coverage.reduce((sum,d)=>sum+Math.max(0,d.target-d.actual),0),freeDays,doubleCoverageGapCount:doubleCoverageGaps.reduce((sum,d)=>sum+d.gap,0)}};
  }
  function replace(week,rows) {
    db.prepare('DELETE FROM shifts WHERE date BETWEEN ? AND ? AND locked=0').run(week,dateAt(week,6));
    const insert=db.prepare('INSERT INTO shifts (id,employee_id,date,role,start_time,end_time,break_start,break_end,locked,manager_adjusted) VALUES (?,?,?,?,?,?,?,?,0,?)');
    for(const s of rows) {
      if(s.date<week || s.date>dateAt(week,6)) fail('生成结果日期超出本周');
      validateShift(s);
      insert.run(s.id,s.employee_id,s.date,s.role,s.start_time,s.end_time,s.break_start??null,s.break_end??null,s.manager_adjusted||0);
    }
    return roster(week);
  }
  async function generate(data) {
    const week=checkWeek(data.weekStart||data.week_start);
    if(data.cancelled||data.cancel) return cancel(data);
    if(active) fail('正在生成，请稍后再试',409);
    const {src,summary}=transaction(()=>{
      const report=preflight(week);
      if(report.status==='error') fail(report.checks.find(c=>c.status==='error').detail);
      return {src:snapshot(week),summary:report.summary};
    });
    const inputVersion=hash(src);
    const runId=randomUUID();
    const job={week,runId,started:Date.now(),stage:'准备整周候选班次'};
    db.prepare('INSERT INTO generation_runs(id,week,created,status,input_version,template_version,rules_version,snapshot) VALUES (?,?,?,?,?,?,?,?)')
      .run(runId,week,new Date().toISOString(),'running',inputVersion,summary.templateVersion,rulesVersion,JSON.stringify(src));
    active=job;
    let result;
    function finish(status,diag,output=null) {
      const version=result?.rulesVersion || result?.diagnostics?.rulesVersion || rulesVersion;
      const diagnostics={...result?.diagnostics,...diag,stage:job.stage,rulesVersion:version};
      db.prepare('UPDATE generation_runs SET status=?,diagnostics=?,rules_version=?,output_hash=?,elapsed_ms=? WHERE id=?')
        .run(status,JSON.stringify(diagnostics),version,output,Date.now()-job.started,runId);
    }
    try {
      result=await runSolver(job,payload(week,src),Math.min(180000,Math.max(1,Number(data.timeoutMs)||120000)));
      if(result?.version!==1 || !['generated','infeasible','failed','cancelled'].includes(result.status)
        || (result.status==='generated' && (!Array.isArray(result.shifts) || result.conflicts?.length))) {
        throw generationError('求解结果未通过格式或冲突检查，已保留原班表');
      }
      if(result.status!=='generated') {
        const message=result.message||result.diagnostics?.error||result.conflicts?.[0]?.reason||result.diagnostics?.messages?.[0]||'无法满足全部硬约束，请检查值班覆盖、锁定和工时限制';
        finish(result.status,{message,conflicts:result.conflicts,gapCount:result.gaps?.length});
        return {...result,runId,message,committed:false};
      }
      job.stage='校验并提交班表';
      return transaction(()=>{
        if(hash(snapshot(week))!==inputVersion) fail('生成期间输入已更改，已放弃本次结果',409);
        const locked=new Set(src.shifts.filter(s=>s.locked).map(s=>s.id));
        const proposed=result.shifts.filter(s=>!locked.has(s.id)).map(s=>({...s,id:'gen-'+randomUUID(),role:decode[s.role]||s.role,manager_adjusted:0}));
        const rows=replace(week,proposed);
        const verified=audit(week,src,rows);
        finish('committed',{summary:verified.summary,gapCount:verified.gaps.length},hash(rows));
        return {...result,...verified,shifts:rows,runId,inputVersion,committed:true};
      });
    } catch(err) {
      const failure=err.status ? err : generationError(result ? '班表提交失败，已回退到生成前班表' : '求解器运行失败，已保留原班表');
      finish('failed',{status:'failed',message:failure.message,detail:err.message});
      throw failure;
    } finally {active=null;}
  }
  function cancel(data) {
    if(active) {
      if(active.week!==data.weekStart || data.runId && active.runId!==data.runId) fail('生成任务已变化',409);
      active.cancelled=true;
      active.child?.kill();
    }
    return {status:'cancelled',committed:false,message:'生成已取消'};
  }
  function restore(data) {
    const week=checkWeek(data.weekStart);
    return transaction(()=>{
      const run=db.prepare("SELECT * FROM generation_runs WHERE id=? AND week=? AND status='committed'").get(data.runId,week);
      if(!run||hash(roster(week))!==run.output_hash) fail('班表已变化或快照不可用，不能覆盖后续修改',409);
      const old=JSON.parse(run.snapshot);
      const shifts=replace(week,old.shifts.filter(s=>!s.locked));
      db.prepare("UPDATE generation_runs SET status='restored' WHERE id=?").run(run.id);
      return {restored:true,shifts};
    });
  }
  function status(week) {
    return active && (!week||active.week===week) ? {running:true,stage:active.stage,elapsedMs:Date.now()-active.started,runId:active.runId} : {running:false};
  }
  return {generate,cancel,status,restore};
}
