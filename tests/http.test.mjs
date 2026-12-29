// The guestbook over HTTP.
//
// On Linux (the default): starts a throwaway Postgres with db/schema.sql (isère's
// tests/postgres/lib.mjs: needs initdb, pg_ctl and psql) and ./build/isere_guestbook on it.
//   ISERE_PATH   isère (default ./node_modules/@jeeyo/isere)
//   BUILD_DIR    the Linux build (default ./build)
//
// Against a running server (the board): ISERE_URL=http://<board>:8080. Only reads and
// posts the database refuses, so its guestbook isn't written to.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REMOTE = process.env.ISERE_URL ? process.env.ISERE_URL.replace(/\/$/, '') : null;
const ISERE = path.resolve(process.env.ISERE_PATH || path.join(ROOT, 'node_modules/@jeeyo/isere'));
const BUILD = path.resolve(process.env.BUILD_DIR || path.join(ROOT, 'build'));
const PORT = 8080;   // the Linux build listens there

let base;
let stopAll = async () => {};

async function waitFor(url) {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(url + '/__version')).ok) return; } catch { /* not yet */ }
    await sleep(100);
  }
  throw new Error('no server at ' + url);
}

before(async () => {
  if (REMOTE) {
    base = REMOTE;
    await waitFor(base);
    return;
  }
  const { startPostgres, PG_BIN } = await import(path.join(ISERE, 'tests/postgres/lib.mjs'));
  if (!PG_BIN) throw new Error('needs Postgres (initdb, pg_ctl, psql)');
  const pg = await startPostgres();
  const psql = (db, args) => {
    const r = spawnSync(path.join(PG_BIN, 'psql'), ['-X', '-v', 'ON_ERROR_STOP=1', '-q', pg.url.replace(/\/postgres$/, '/' + db), ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('psql: ' + r.stderr);
  };
  // as db/demo.sh does: the owner isere, then the schema, then guestbook's password
  psql('postgres', ['-c', "create role isere login password 'owner'", '-c', 'create database isere owner isere']);
  psql('isere', ['-f', path.join(ROOT, 'db/schema.sql'), '-c', "alter role guestbook login password 'guest'"]);
  const url = `postgres://guestbook:guest@127.0.0.1:${pg.port}/isere`;
  const server = spawn(path.join(BUILD, 'isere_guestbook'), [], {
    env: { ...process.env, ISERE_CONFIG: JSON.stringify({ database_url: url }) },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  base = `http://127.0.0.1:${PORT}`;
  stopAll = async () => { server.kill(); await sleep(100); pg.stop(); };
  await waitFor(base);
});

after(() => stopAll());

const get = (p) => fetch(base + p, { redirect: 'manual' });
const post = (body, headers = {}) => fetch(base + '/guestbook/entries', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

describe('the page and the routes', () => {
  it('serves the page from flash at /guestbook/', async () => {
    const res = await get('/guestbook/');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    assert.match(await res.text(), /<title>guestbook/);
  });

  it('redirects /guestbook and / to /guestbook/', async () => {
    assert.equal((await get('/guestbook')).headers.get('location'), '/guestbook/');
    assert.equal((await get('/')).headers.get('location'), '/guestbook/');
  });

  it('answers 404 elsewhere and 405 for other methods', async () => {
    assert.equal((await get('/nope')).status, 404);
    assert.equal((await fetch(base + '/guestbook/entries', { method: 'DELETE' })).status, 405);
  });
});

describe('entries', () => {
  it('lists the newest entries, and says how the database was reached', async () => {
    const res = await get('/guestbook/entries');
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const data = await res.json();
    assert.ok(Array.isArray(data.entries));
    assert.ok(data.entries.length <= 20);
    assert.match(data.db.connection, /^(new|reused)$/);
    assert.equal(typeof data.db.pid, 'number');
  });

  it('reuses the parked connection for the next request', async () => {
    await get('/guestbook/entries');
    const a = await (await get('/guestbook/entries')).json();
    const b = await (await get('/guestbook/entries')).json();
    assert.equal(b.db.pid, a.db.pid);
    assert.equal(b.db.connection, 'reused');
  });

  it('refuses what the database would refuse, and bad requests', async () => {
    let r = await (await post({ name: 'x', message: '' })).json();
    assert.equal(r.status, 'message must be 1-140 characters');
    r = await (await post({ name: 'x', message: 'y'.repeat(141) })).json();
    assert.equal(r.status, 'message must be 1-140 characters');
    r = await (await post({ name: '', message: 'hi' })).json();
    assert.equal(r.status, 'name must be 1-32 characters');
    assert.equal((await post('{"name":', {})).status, 400);
    assert.equal((await post('x'.repeat(2000))).status, 413);
    assert.equal((await post({ name: 'x', message: 'hi' }, { 'content-type': 'text/plain' })).status, 415);
  });
});

describe('posting', { skip: REMOTE ? 'writes: only against a throwaway database' : false }, () => {
  it('stores a message as text, and lists it first', async () => {
    const evil = `<img src=x onerror=alert(1)> '); drop table guestbook.entries; --`;
    const r = await (await post({ name: 'tester', message: evil }, { 'cf-connecting-ip': '192.0.2.1' })).json();
    assert.equal(r.status, 'ok');
    assert.deepEqual([r.entries[0].name, r.entries[0].message], ['tester', evil]);
  });

  it('stays small whatever people write', async () => {
    const long = { name: 'long', message: '\u0001'.repeat(140) };     // 6 bytes a character in JSON
    let r;
    for (let i = 0; i < 10; i++) r = await (await post(long, { 'cf-connecting-ip': `192.0.2.${100 + i}` })).json();
    assert.equal(r.status, 'ok');
    assert.ok(r.entries.length >= 5 && r.entries.length < 10, `${r.entries.length} entries`);
    assert.deepEqual(r.entries.map((e) => e.id), r.entries.map((e) => e.id).sort((a, b) => b - a));
    assert.ok(JSON.stringify(r.entries).length <= 6400);
  });

  it('rate-limits a visitor to 3 posts per 10 minutes, but not the next one', async () => {
    const as = (ip, n) => post({ name: 'r', message: 'm' + n }, { 'cf-connecting-ip': ip }).then((x) => x.json());
    for (let i = 0; i < 3; i++) assert.equal((await as('192.0.2.2', i)).status, 'ok');
    assert.match((await as('192.0.2.2', 3)).status, /^slow down/);
    assert.equal((await as('192.0.2.3', 0)).status, 'ok');
  });
});
