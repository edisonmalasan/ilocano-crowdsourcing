import { promisify } from "node:util";
import { execFile, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import assert from "node:assert/strict";

// Optional local check. Requires initdb and pg_ctl on PATH and pg@8 on NODE_PATH.
// Always create a fresh cluster. Never open a URL from the application environment.
const { Client } = createRequire(import.meta.url)("pg");
const exec = promisify(execFile);
const server = createServer();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
await new Promise((resolve) => server.close(resolve));
const root = await mkdtemp(join(tmpdir(), "sadino-races-"));
const data = join(root, "data");
const clients = [];
let started = false;
async function connect(name) {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database: "postgres",
    ssl: false,
    application_name: name,
    statement_timeout: 30000,
  });
  await client.connect();
  clients.push(client);
  return client;
}
const hex = (n) => randomBytes(n).toString("hex");
try {
  await exec(
    "initdb",
    ["-D", data, "-U", "postgres", "-A", "trust", "--no-sync", "--no-locale", "-E", "UTF8"],
    {
      windowsHide: true,
    },
  );
  execFileSync(
    "pg_ctl",
    [
      "-D",
      data,
      "-l",
      join(root, "server.log"),
      "-o",
      `-h 127.0.0.1 -p ${port} -c fsync=off`,
      "start",
      "-w",
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  started = true;
  const db = await connect("fixture");
  await db.query(
    "create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create function auth.uid() returns uuid language sql as 'select null::uuid'; create function auth.role() returns text language sql as 'select current_user::text'; alter default privileges in schema public grant all on tables to anon,authenticated,service_role;",
  );
  const dir = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).filter((n) => n.endsWith(".sql")).sort()) {
    await db.query(await readFile(new URL(name, dir), "utf8"));
  }
  const owner = "VAL_" + hex(16),
    batch = "BAT_" + hex(16),
    digest = hex(32);
  await db.query(
    "insert into validators(id,ilocano_proficiency,consent_version,consent_accepted_at) values ($1,'fluent','2026-12-18-v3',now())",
    [owner],
  );
  const retry = await connect("renew-retry");
  const renew = (client) =>
    client.query("select record_attempt_consent_v2($1,'2026-12-18-v5',now()) as status", [owner]);
  const receipts = await Promise.all([renew(db), renew(retry)]);
  for (const receipt of receipts) assert.equal(receipt.rows[0].status, "accepted");
  assert.deepEqual((await db.query("select consent_version from consent_history")).rows, [
    { consent_version: "2026-12-18-v3" },
  ]);
  console.log("PASS: concurrent renewals preserved one previous receipt");
  await db.query(
    "insert into dataset_entries(id,category,instruction,source_payload) select 'D_'||n,'destination_only','Fixture sentence.','{}' from generate_series(1,2) n",
  );
  await db.query("select start_validation_batch_v2($1,$2,5,1800,now())", [owner, batch]);
  const save = (c, id) =>
    c
      .query(
        "select status from submit_validation_response_v4($1,$2,$3,'correct_natural',null,null,null,now(),$4,$5,$6)",
        ["RES_" + hex(16), batch, id, owner, hex(32), hex(32)],
      )
      .then((r) => r.rows[0].status);
  assert.equal(await save(db, "D_1"), "recorded");
  const { ticket } = (
    await db.query("select preview_withdrawal(withdrawal_reference($1),$2) as preview", [
      owner,
      digest,
    ])
  ).rows[0].preview;
  const sibling = (
    await db.query("select preview_withdrawal(withdrawal_reference($1),$2) as preview", [
      owner,
      digest,
    ])
  ).rows[0].preview;
  assert.notEqual(ticket, sibling.ticket);
  const a = await connect("confirm-a"),
    b = await connect("confirm-b"),
    other = await connect("confirm-other"),
    late = await connect("late-save");
  const confirm = (c, token = ticket) =>
    c
      .query("select confirm_withdrawal($1,$2) as result", [token, digest])
      .then((r) => r.rows[0].result);
  // Hold the successful transaction open until the other connections actually block.
  await a.query("begin");
  assert.equal(await confirm(a), "removed");
  const pending = Promise.all([confirm(b), confirm(other, sibling.ticket), save(late, "D_2")]);
  pending.catch(() => {});
  const deadline = Date.now() + 10000;
  while (true) {
    const { rows } = await db.query(
      "select count(*)::int as n from pg_stat_activity where application_name in ('confirm-b','confirm-other','late-save') and wait_event_type='Lock'",
    );
    if (rows[0].n === 3) break;
    assert(Date.now() < deadline, "All competitors must block until commit");
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  await a.query("commit");
  assert.deepEqual(await pending, ["invalid", "invalid", "refused"]);
  for (const table of [
    "validators",
    "consent_history",
    "validation_batches",
    "validations",
    "batch_entries",
    "withdrawal_references",
    "withdrawal_tickets",
  ]) {
    assert.equal((await db.query("select count(*)::int as n from " + table)).rows[0].n, 0, table);
  }
  console.log(
    "PASS: one withdrawal committed, duplicate rejected, late save refused, no remaining attempt rows",
  );
} finally {
  await Promise.allSettled(clients.map((c) => c.end()));
  if (started)
    await exec("pg_ctl", ["-D", data, "stop", "-m", "immediate", "-w"], { windowsHide: true });
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
