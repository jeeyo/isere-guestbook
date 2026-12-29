# isere-guestbook

This repository is an [isère](https://github.com/jeeyo/isere) app. **Run `npm install`, then read `node_modules/@jeeyo/isere/AGENTS.md` first**: it is how every isère app works (layout, `isere.json`, handlers, the JavaScript available, memory on a board, assets, CA certificates, Postgres, building, testing). This file covers only this app.

## What it is

A demo of isère's Postgres client (`import postgres from 'isere:postgres'`) on an FRDM-K64F: a guestbook that keeps its messages in PostgreSQL over TLS 1.3. The page says, for every request, whether the board opened a new connection (TCP, TLS handshake, SCRAM login) or reused the one the previous request parked.

Everything lives under `/guestbook`, so it can share a host name with other apps.

| | |
|---|---|
| `GET /guestbook/` | `app/guestbook/index.html` from flash: the page, which calls the two below |
| `GET /guestbook` | 301 to `/guestbook/` |
| `GET /guestbook/entries` | `{ entries: [{ id, name, message, at }], db: { connection: "new" or "reused", pid, ms } }`: the 20 newest, or as many of them as fit in 6 KB |
| `POST /guestbook/entries` | JSON `{ name, message }` (`content-type: application/json`, at most 1 KB): the same, plus `status`, `"ok"` or why the database refused |
| `GET /` | 302 to `/guestbook/` |

## Protection lives in the database

The board logs in as `guestbook`, which may only read the view `guestbook.latest` and call `guestbook.post(name, message, client)` (`db/schema.sql`). That function, not the board, enforces:

- names of 1–32 characters, messages of 1–140;
- 3 posts per client per 10 minutes, and 20 a minute in all. The client is the `CF-Connecting-IP` header (without it, everyone counts as one), stored only as a salted SHA-256 hash and deleted after a day;
- retention: the newest 200 entries, none older than 30 days (old ones go when someone posts).

The page renders every message with `textContent`, never as HTML.

## Files

```
app/index.js              the API: routing under /guestbook, the two queries, the client key, errors
app/guestbook/index.html  the page, served from flash; reads the board's Server-Timing for its trace
db/schema.sql             the schema, role grants, limits and retention
db/demo.sh                a Postgres for the demo in Docker: TLS 1.3, its own CA, a random password
db/local/                 what demo.sh generates (ignored by git): the CA, keys, and env.sh for the build
tests/http.test.mjs       over HTTP: a throwaway Postgres with db/schema.sql on Linux, or a board read-only (ISERE_URL)
jsconfig.json             types for the editor, from isère
package.json              the isère version (package-lock.json pins it)
isere.json                env: database_url (empty: a real one is never committed)
```

## Configuration

A board can't receive configuration at run time, so the database's URL and CA are built in from outside the repository, as CMake or environment variables: `GUESTBOOK_DATABASE_URL` and `GUESTBOOK_CA_FILE` (see `README.md`). `CMakeLists.txt` writes the URL to `isere.json` in the build directory, and CMake caches it there. So the build directory and the firmware image hold the password: never commit or publish either.

On Linux, `ISERE_CONFIG='{"database_url":"..."}'` and `ISERE_CA_FILE` work at run time instead.

## What to keep in mind

- This repository is public: no addresses, credentials or certificates of a real deployment in files, commit messages or pull requests.
- The board holds at most two sockets, parked ones included, so two requests at once need a second connection (another TLS handshake and login).
- Write JavaScript for JerryScript: no `?.` or `??`.
