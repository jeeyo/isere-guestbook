# isere-guestbook

Postgres from a microcontroller: a guestbook served by an NXP FRDM-K64F (Cortex-M4F, 120 MHz, 256 KB of RAM) running [isère](https://github.com/jeeyo/isere), which keeps its messages in PostgreSQL over TLS 1.3.

The page shows what the board did for each request: whether it opened a new connection to Postgres (TCP, a TLS handshake and a SCRAM-SHA-256 login) or reused the one the previous request left parked, which Postgres backend answered, and the board's own timing and memory. The difference is large on this chip: in [isère's measurements](https://github.com/jeeyo/isere/blob/main/BENCHMARK.md), a query took 1.6 s on a new connection and 49 ms on a parked one.

```js
import postgres from 'isere:postgres'

const sql = postgres(env.database_url)
const [row] = await sql`select status from guestbook.post(${name}, ${message}, ${client})`
await sql.end()   // parks the connection for the next request
```

`isere:postgres` is isère's own client, with the API of [postgres.js](https://github.com/porsager/postgres).

## Run it on a board

You need an FRDM-K64F on your LAN by Ethernet, its "SDA" USB port on this computer, Docker for the database, and `cmake`, `openssl`, `openocd` and `arm-none-eabi-gcc` ([isère's board guide](https://github.com/jeeyo/isere/blob/main/portable/frdm-k64f/AGENTS.md) has the details).

**1. isère**, with only the submodules it needs:

```sh
git submodule update --init isere
git -C isere submodule update --init 3rdparty/FreeRTOS 3rdparty/quickjs 3rdparty/jerryscript 3rdparty/mbedtls 3rdparty/lwip
```

**2. A database.** This starts PostgreSQL 18 in Docker with the schema, a random password, and a certificate for this computer's LAN address, which the board must be able to reach:

```sh
db/demo.sh <this computer's LAN address>
. db/local/env.sh        # GUESTBOOK_DATABASE_URL and GUESTBOOK_CA_FILE
```

To use a Postgres of your own instead, see [below](#your-own-postgres).

**3. The firmware**, built with that URL and CA, and flashed:

```sh
cmake -B build-k64f -DISERE_BOARD=frdm-k64f -DJS_RUNTIME=jerryscript
cmake --build build-k64f -j
openocd -f interface/cmsis-dap.cfg -c "transport select swd" -f target/kx.cfg \
  -c init -c "kinetis mdm halt" -c "program build-k64f/isere_guestbook.elf verify" -c "reset run" -c shutdown
```

The board prints `isere: ip A.B.C.D` on its serial port. Open `http://A.B.C.D:8080/`, sign, and reload: the first request says "new", the next ones "reused".

**The firmware contains the database's password.** Don't publish the `.elf` or `.bin`, or share the `build-k64f/` directory. `db/demo.sh stop` deletes the database.

## Your own Postgres

1. As a superuser, create the owner and the database, load the schema, and give the board's role a password:

   ```sh
   psql -c 'create role isere nologin' -c 'create database isere owner isere'
   psql -d isere -f db/schema.sql -c "alter role guestbook login password '...'"
   ```
2. Set `GUESTBOOK_DATABASE_URL` to `postgres://guestbook:<password>@<host>:5432/isere?sslmode=verify-full`, and `GUESTBOOK_CA_FILE` to the CA certificate (PEM) that signs the server's. If that certificate names other hosts than the address you use, `sslmode=verify-ca` checks only who signed it.
3. Build as above.

## What the database protects

The board's role can only read the 20 newest entries and call one function, and Postgres enforces the limits: 1–32 characters for a name and 1–140 for a message, 3 posts per visitor per 10 minutes and 20 a minute in all, and the newest 200 messages kept, for 30 days at most.

Visitors are told apart by the `CF-Connecting-IP` header, so the limit per visitor needs a board that is reached only through Cloudflare. Without it, everyone counts as one visitor, and whoever sets the header themselves gets around that limit but not the one for all visitors.

## Develop on Linux

```sh
cmake -B build -DJS_RUNTIME=jerryscript && cmake --build build -j
node --test tests/http.test.mjs          # starts its own Postgres: needs initdb, pg_ctl and psql
```

[`AGENTS.md`](AGENTS.md) has the routes and the files.
