#!/usr/bin/env bash
# A PostgreSQL 18 for the guestbook, in Docker on this computer: TLS 1.3 with a certificate
# for this computer's LAN address, the schema in db/schema.sql, and a random password.
#
#   db/demo.sh <this computer's LAN address> [port]     start it (default port 5432)
#   db/demo.sh stop                                     stop it, and delete its data
#
# Writes db/local/ (ignored by git): the CA, the server's certificate, and env.sh with
# GUESTBOOK_DATABASE_URL and GUESTBOOK_CA_FILE for the build. Needs docker and openssl.
set -euo pipefail

NAME=isere-guestbook-db
DB="$(cd "$(dirname "$0")" && pwd)"
LOCAL="$DB/local"

if [ "${1:-}" = stop ]; then
  exec docker rm -f -v "$NAME"
fi

ADDRESS="${1:-}"
PORT="${2:-5432}"
if ! [[ "$ADDRESS" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
fi
if docker container inspect "$NAME" >/dev/null 2>&1; then
  echo "$NAME already exists; 'db/demo.sh stop' deletes it and its data" >&2
  exit 1
fi

umask 077
mkdir -p "$LOCAL"
cd "$LOCAL"

# a CA for this database only, and a certificate for ADDRESS, both on P-256: the curve isère
# verifies fastest
cat > openssl.cnf <<CNF
[req]
distinguished_name = dn
prompt = no
[dn]
CN = guestbook demo
[ca]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
[server]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = IP:$ADDRESS
CNF
openssl ecparam -name prime256v1 -genkey -noout -out ca.key
openssl req -x509 -new -key ca.key -sha256 -days 3650 -config openssl.cnf -extensions ca \
  -subj "/CN=isere-guestbook demo CA" -out ca.crt
openssl ecparam -name prime256v1 -genkey -noout -out server.key
openssl req -new -key server.key -config openssl.cnf -subj "/CN=isere-guestbook demo" -out server.csr
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -set_serial "0x$(openssl rand -hex 8)" \
  -sha256 -days 825 -extfile openssl.cnf -extensions server -out server.crt 2>/dev/null

PASSWORD="$(openssl rand -hex 24)"
# what the container gets: not the CA's key
mkdir -p container
cp server.key server.crt "$DB/schema.sql" container/
cat > container/init.sql <<SQL
create role isere nologin;
create database isere owner isere;
\\connect isere
\\i /guestbook/schema.sql
alter role guestbook login password '$PASSWORD';
SQL
cat > container/start.sh <<'SH'
# Postgres must own its key, and nobody else may read it
chown -R postgres:postgres /guestbook
chmod 700 /guestbook
cp -p /guestbook/init.sql /docker-entrypoint-initdb.d/
exec docker-entrypoint.sh postgres -c ssl=on -c ssl_min_protocol_version=TLSv1.3 \
  -c ssl_cert_file=/guestbook/server.crt -c ssl_key_file=/guestbook/server.key
SH

docker create --name "$NAME" -p "$PORT:5432" -e POSTGRES_PASSWORD="$(openssl rand -hex 24)" \
  postgres:18 bash /guestbook/start.sh >/dev/null
docker cp -q container "$NAME:/guestbook"
docker start "$NAME" >/dev/null

# over TCP: while it initialises, Postgres listens on its Unix socket only
for _ in $(seq 60); do
  docker exec "$NAME" pg_isready -q -h 127.0.0.1 && break
  if [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" != true ]; then break; fi
  sleep 1
done
if ! docker exec "$NAME" pg_isready -q -h 127.0.0.1; then
  docker logs --tail 20 "$NAME" >&2
  echo "Postgres did not start; 'db/demo.sh stop' removes it" >&2
  exit 1
fi

cat > env.sh <<ENV
export GUESTBOOK_DATABASE_URL='postgres://guestbook:$PASSWORD@$ADDRESS:$PORT/isere?sslmode=verify-full'
export GUESTBOOK_CA_FILE='$LOCAL/ca.crt'
ENV
echo "PostgreSQL is up at $ADDRESS:$PORT. For the build:  . db/local/env.sh"
