import { connect, park, unpark } from 'isere:sockets'
import { postgres } from './pg.js'

// Everything lives under /guestbook, so it can share a host name with other apps. The page
// (app/guestbook/index.html) is served from flash without JS.
const PREFIX = '/guestbook'
const MAX_BODY = 1024

// the 20 newest entries as JSON text, built by Postgres: the board passes it through as it
// is instead of decoding and re-encoding it; pg_backend_pid() shows the connection is reused
const LATEST = `select coalesce((select json_agg(json_build_object('id', id, 'name', name,
  'message', message, 'at', created_at))::text from guestbook.latest), '[]') as entries,
  pg_backend_pid() as pid`

function json(status, text) {
  return new Response(text, {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function failure(status, message) {
  return json(status, JSON.stringify({ error: message }))
}

// who is posting, for the rate limit: the visitor's address as Cloudflare saw it, for a board
// behind a Cloudflare Tunnel, else everyone together. Whoever reaches the board directly can
// set the header, so then only the limit for all visitors holds. Postgres keeps only a salted
// hash of it, for a day.
function client(request) {
  return request.headers.get('cf-connecting-ip') || 'lan'
}

// A connection is parked between requests (pg.js with park/unpark), so a backend process seen
// before means a reused connection, and a new one a TLS handshake and a SCRAM login. The few
// most recent are enough: a board keeps at most two connections.
const seen = []
function reused(pid) {
  if (seen.indexOf(pid) >= 0) return true
  seen.unshift(pid)
  seen.length = Math.min(seen.length, 4)
  return false
}

// runs fn(sql), and answers with the latest entries plus what it took
async function withDatabase(env, fn) {
  if (!env.database_url) return failure(503, 'no database configured')
  const sql = postgres(env.database_url, { connect, park, unpark, applicationName: 'isere-guestbook' })
  const started = performance.now()
  try {
    const out = fn ? await fn(sql) : {}
    const [row] = await sql.query(LATEST)
    const db = { connection: reused(row.pid) ? 'reused' : 'new', pid: row.pid, ms: Math.round(performance.now() - started) }
    return json(200, '{"entries":' + row.entries + ',"db":' + JSON.stringify(db) +
      (out.status ? ',"status":' + JSON.stringify(out.status) : '') + '}')
  } catch (e) {
    console.error('guestbook:', e.name, e.message)
    return failure(502, 'the database is unreachable right now')
  } finally {
    await sql.end()
  }
}

async function post(request, env) {
  if ((request.headers.get('content-type') || '').indexOf('application/json') !== 0) {
    return failure(415, 'send JSON')
  }
  const body = await request.text()
  if (body.length > MAX_BODY) return failure(413, 'too long')
  let entry
  try {
    entry = JSON.parse(body)
  } catch (e) {
    return failure(400, 'bad JSON')
  }
  const name = typeof entry.name === 'string' ? entry.name : ''
  const message = typeof entry.message === 'string' ? entry.message : ''
  // guestbook.post() checks lengths and limits, and keeps the newest 200 entries
  return withDatabase(env, async (sql) => {
    const [r] = await sql.query('select status from guestbook.post($1, $2, $3)', [name, message, client(request)])
    return { status: r.status }
  })
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (pathname === PREFIX + '/entries') {
      if (request.method === 'GET') return withDatabase(env, null)
      if (request.method === 'POST') return post(request, env)
      return new Response('method not allowed\n', { status: 405, headers: { allow: 'GET, POST' } })
    }
    if (pathname === PREFIX) {
      return new Response(null, { status: 301, headers: { location: PREFIX + '/' } })
    }
    if (pathname === '/') {
      return new Response(null, { status: 302, headers: { location: PREFIX + '/' } })
    }
    return new Response('not found\n', { status: 404 })
  },
}
