#!/usr/bin/env node
// Disposable, real-PostgreSQL race check for the withdrawal RPCs in docs/SPEC.md.
// Requires PostgreSQL 16+ client/server binaries on PATH (initdb, pg_ctl, psql).
// The script creates and drops its own loopback-only cluster under the OS temp folder.
// It never reads project .env files or connects to a caller-supplied database.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationDir = path.join(root, 'supabase', 'migrations');
const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'sadino-withdrawal-races-'));
const dataDir = path.join(tempRoot, 'data');
const logFile = path.join(tempRoot, 'postgres.log');
const database = `withdrawal_race_${randomBytes(6).toString('hex')}`;
const user = 'postgres';
const port = await reservePort();
const psql = process.env.PSQL ?? 'psql';
const initdb = process.env.INITDB ?? 'initdb';
const pgCtl = process.env.PG_CTL ?? 'pg_ctl';
let serverStarted = false;

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      windowsHide: true,
      ...options,
      stdio: options.stdio ?? ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr?.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`${command} exited ${code}: ${stderr || stdout}`));
    });
  });
}

function runPsql(sql, applicationName = 'withdrawal-fixture') {
  return run(
    psql,
    [
      '-X',
      '-q',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      '127.0.0.1',
      '-p',
      String(port),
      '-U',
      user,
      '-d',
      database,
      '-c',
      `SET application_name = '${applicationName}';\n${sql}`,
    ],
    { env: { ...process.env, PGHOST: undefined, PGHOSTADDR: undefined, PGSERVICE: undefined, PGSSLMODE: 'disable' } },
  );
}

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port: selected } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return selected;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function value(sqlOutput) {
  return sqlOutput.split(/\r?\n/).filter(Boolean).at(-1) ?? '';
}

async function waitFor(predicate, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

try {
  const migrations = (await readdir(migrationDir))
    .filter((name) => /^\d+[^/]*\.sql$/.test(name))
    .sort();
  assert(migrations.length > 0, `No migrations found in ${migrationDir}`);
  assert(
    migrations.some((name) => /withdrawal/i.test(name)),
    'Withdrawal migration is missing; add it before running this test.',
  );

  await run(initdb, ['-D', dataDir, '-U', user, '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  await run(pgCtl, [
    '-D', dataDir,
    '-l', logFile,
    '-o', `-h 127.0.0.1 -p ${port} -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off`,
    'start',
    '-w',
  ]);
  serverStarted = true;

  await run(psql, [
    '-X', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(port), '-U', user,
    '-d', 'postgres', '-c', `create role anon; create role authenticated; create role service_role;`,
  ], { env: { ...process.env, PGHOST: undefined, PGHOSTADDR: undefined, PGSERVICE: undefined, PGSSLMODE: 'disable' } });

  // This SQL cluster and random database are private to this run. No PG* supplied by the user
  // is forwarded, and every connection is pinned to loopback.
  await run(psql, [
    '-X', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(port), '-U', user,
    '-d', 'postgres', '-c', `CREATE DATABASE "${database}"`,
  ], { env: { ...process.env, PGHOST: undefined, PGHOSTADDR: undefined, PGSERVICE: undefined, PGSSLMODE: 'disable' } });

  for (const name of migrations) {
    const sql = await readFile(path.join(migrationDir, name), 'utf8');
    await runPsql(sql, `migration-${name.slice(0, 18)}`);
    process.stdout.write(`applied ${name}\n`);
  }

  const validator = `VAL_${randomBytes(16).toString('hex')}`;
  const suffix = randomBytes(6).toString('hex');
  const batch = `B_${suffix}`;
  const entry = `D_${suffix}`;
  const lateEntry = `D_LATE_${suffix}`;
  const response = `R_LATE_${suffix}`;
  const digest = createHash('sha256').update(randomBytes(32)).digest('hex');
  const now = new Date().toISOString();
  const submitRpc = value(await runPsql(`
    select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname like 'submit_validation_response_v%'
       and p.pronargs=6 order by p.proname desc limit 1
  `));
  assert(/^submit_validation_response_v\d+$/.test(submitRpc), 'could not identify the current six-argument response-save RPC');

  // Minimal research fixture. It contains one saved answer for preview and one assigned,
  // unanswered entry for the late-save race. This is all disposable local data.
  await runPsql(`
    insert into public.validators(id, ilocano_proficiency, consent_version, consent_accepted_at)
    values ('${validator}', 'fluent', '2026-12-18-v3', '${now}');
    insert into public.dataset_entries(id, category, instruction, source_payload)
    values ('${entry}', 'destination_only', 'Fixture answer', '{"id":"${entry}"}'),
           ('${lateEntry}', 'destination_only', 'Late save fixture', '{"id":"${lateEntry}"}');
    insert into public.validation_batches(id, validator_id, created_at)
    values ('${batch}', '${validator}', '${now}');
    insert into public.batch_entries(batch_id, dataset_entry_id, position)
    values ('${batch}', '${entry}', 1), ('${batch}', '${lateEntry}', 2);
    insert into public.validations(id, validator_id, dataset_entry_id, batch_id, evaluation)
    values ('R_INITIAL_${suffix}', '${validator}', '${entry}', '${batch}', 'correct_natural');
  `);

  const code = value(await runPsql(
    `select public.withdrawal_reference('${validator}')`,
    'withdrawal-reference',
  ));
  assert(code.length > 0, 'withdrawal_reference returned an empty code');
  const preview = JSON.parse(value(await runPsql(
    `select public.preview_withdrawal('${code}', '${digest}')`,
    'withdrawal-preview',
  )));
  assert(preview && typeof preview.ticket === 'string', 'preview did not return a ticket');
  assert(preview.batches === 1 && preview.answers === 1, 'preview counts did not match fixture');

  // Hold the attempt row while all three independent client processes enter their calls.
  // PostgreSQL's pg_stat_activity proves each is actually queued behind that row lock.
  const blockerSql = `begin; select id from public.validators where id='${validator}' for update; select pg_sleep(20); commit;`;
  const blocker = run(psql, [
    '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(port), '-U', user,
    '-d', database, '-c', `SET application_name='withdrawal-blocker'; ${blockerSql}`,
  ], { env: { ...process.env, PGHOST: undefined, PGHOSTADDR: undefined, PGSERVICE: undefined, PGSSLMODE: 'disable' } });

  await waitFor(async () => (await runPsql(
    `select count(*) from pg_stat_activity where application_name='withdrawal-blocker' and state='active'`,
  )) === '1', 'attempt row blocker');

  const savePromise = runPsql(
    `select status from public.${submitRpc}('${response}', '${batch}', '${lateEntry}', 'correct_natural', null, '${now}')`,
    'withdrawal-late-save',
  );
  const confirmSql = (name) => runPsql(
    `select public.confirm_withdrawal('${preview.ticket}', '${digest}')`,
    name,
  );
  const confirmA = confirmSql('withdrawal-confirm-a');
  const confirmB = confirmSql('withdrawal-confirm-b');

  await waitFor(async () => {
    const output = await runPsql(`
      select count(*) from pg_stat_activity
       where application_name in ('withdrawal-late-save','withdrawal-confirm-a','withdrawal-confirm-b')
         and wait_event_type = 'Lock'
    `);
    return output === '3';
  }, 'late save and both confirmations queued on PostgreSQL locks', 15_000);

  // The blocker releases after three seconds; collect all three actual PostgreSQL outcomes.
  const [saveResult, resultA, resultB] = await Promise.all([savePromise, confirmA, confirmB]);
  await blocker;
  const saveStatus = value(saveResult);
  const outcomes = [value(resultA), value(resultB)];
  assert(['recorded', 'already_recorded', 'refused'].includes(saveStatus), `unexpected late-save result: ${saveStatus}`);
  assert(outcomes.every((outcome) => ['removed', 'stale', 'invalid'].includes(outcome)), `unexpected confirm result: ${outcomes}`);

  const removed = outcomes.filter((outcome) => outcome === 'removed').length;
  assert(removed <= 1, `two confirmations removed the attempt (${outcomes})`);
  const state = JSON.parse(value(await runPsql(`
    select json_build_object(
      'validator', exists(select 1 from public.validators where id='${validator}'),
      'batches', (select count(*) from public.validation_batches where validator_id='${validator}'),
      'answers', (select count(*) from public.validations where validator_id='${validator}')
    )
  `)));

  if (removed === 1) {
    assert(!state.validator && state.batches === 0 && state.answers === 0, 'successful withdrawal left attempt or research rows');
    assert(saveStatus !== 'recorded', 'late save recorded after withdrawal completed');
  } else {
    assert(state.validator, 'attempt disappeared without a successful confirmation');
    assert(state.batches === 1, 'stale confirmation partially removed the batch');
    assert(state.answers === (saveStatus === 'recorded' ? 2 : 1), 'unexpected answers after stale confirmation');
  }

  process.stdout.write(`PASS: outcomes confirm=[${outcomes.join(', ')}] save=${saveStatus}; removed=${removed}\n`);
} finally {
  if (serverStarted) {
    await run(pgCtl, ['-D', dataDir, 'stop', '-m', 'immediate', '-w']).catch(() => {});
  }
  await rm(tempRoot, { recursive: true, force: true });
}
