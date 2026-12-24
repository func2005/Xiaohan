import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

test('generation protects locks and records diagnostics through cancel, timeout, rollback and restore',
  {timeout: 120_000}, async t => {
    const file = join(tmpdir(), `schedule-generation-${randomUUID()}.sqlite`);
    const portProbe = createServer().listen(0, '127.0.0.1');
    await once(portProbe, 'listening');
    const port = portProbe.address().port;
    await new Promise(resolve => portProbe.close(resolve));
    const server = spawn(process.execPath, ['server.mjs'], {
      cwd: new URL('../../', import.meta.url), windowsHide: true,
      env: {...process.env, PORT: String(port), DB_PATH: file, SCHEDULE_DEMO: '1'},
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let db;
    t.after(async () => {
      db?.close();
      if (server.exitCode === null && server.signalCode === null) {
        const closed = once(server, 'close');
        server.kill();
        await closed;
      }
      rmSync(file, {force: true});
    });
    await Promise.race([
      once(server.stdout, 'data'),
      once(server, 'exit').then(([code]) => { throw Error(`server exited on startup (${code})`); }),
    ]);
    db = new DatabaseSync(file);
    const api = async (route, data) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/${route}`, data && {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data),
      });
      return {status: response.status, body: await response.json()};
    };
    const {body: initial} = await api('bootstrap');
    const weekStart = initial.settings.week_start;
    const roster = () => db.prepare('SELECT * FROM shifts ORDER BY id').all();
    const last = () => db.prepare('SELECT * FROM generation_runs ORDER BY rowid DESC LIMIT 1').get();
    const before = roster();
    assert.ok(before.some(row => row.locked));
    db.exec(`UPDATE store_settings SET priority_order='["templates","cost"]', cost_optimization=0`);

    const running = api('generate', {weekStart});
    for (let i = 0; i < 100 && !last(); i++) await delay(10);
    const started = last();
    assert.equal(started.status, 'running');
    assert.ok(started.rules_version);
    assert.equal((await api('generate/cancel', {weekStart, runId: started.id})).status, 200);
    assert.equal((await running).body.status, 'cancelled');
    assert.equal(last().status, 'cancelled');
    assert.equal(last().rules_version, started.rules_version);
    assert.deepEqual(roster(), before);

    const timeout = await api('generate', {weekStart, timeoutMs: 1});
    assert.equal(timeout.status, 504);
    assert.match(timeout.body.message, /超时/);
    assert.equal(last().status, 'failed');
    assert.equal(last().rules_version, started.rules_version);
    assert.deepEqual(roster(), before);

    db.exec(`CREATE TRIGGER abort_generated BEFORE INSERT ON shifts WHEN NEW.id LIKE 'gen-%'
      BEGIN SELECT RAISE(ABORT,'test-only failure'); END`);
    const failure = await api('generate', {weekStart});
    assert.equal(failure.status, 500);
    assert.match(failure.body.message, /回退/);
    assert.equal(last().status, 'failed');
    assert.equal(JSON.parse(last().diagnostics).detail, 'test-only failure');
    assert.deepEqual(roster(), before);
    db.exec('DROP TRIGGER abort_generated');

    const {body: generated} = await api('generate', {weekStart});
    assert.equal(generated.committed, true, generated.message);
    assert.equal(generated.rulesVersion, started.rules_version);
    assert.equal(last().status, 'committed');
    assert.equal(last().rules_version, started.rules_version);
    assert.deepEqual(roster().filter(row => row.locked), before.filter(row => row.locked));
    const diagnostics = JSON.parse(last().diagnostics);
    assert.equal(diagnostics.costOptimization, false);
    assert.ok(!diagnostics.stages.some(step => step.stage === 'cost'));
    assert.ok(diagnostics.templateMatches > 0);
    const restore = await api('generate/restore', {weekStart, runId: generated.runId});
    assert.equal(restore.body.restored, true, restore.body.message);
    assert.equal(last().status, 'restored');
    assert.deepEqual(roster(), before);
  });
