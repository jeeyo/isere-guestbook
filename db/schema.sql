-- The guestbook's schema, limits and retention. Run it once as a superuser, in a database whose
-- owner is the role isere; then give the board's role its password:
--   alter role guestbook login password '...';
create role guestbook nologin;
create schema guestbook authorization isere;
set role isere;

create table guestbook.entries (
  id bigint generated always as identity primary key,
  name text not null check (char_length(name) between 1 and 32),
  message text not null check (char_length(message) between 1 and 140),
  created_at timestamptz not null default now()
);
create table guestbook.posts (
  client bytea not null,
  at timestamptz not null default now()
);
create index on guestbook.posts (client, at);
create index on guestbook.posts (at);
create table guestbook.salt (s bytea not null);
insert into guestbook.salt values (sha256(convert_to(gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')));

create view guestbook.latest as
  select id, name, message, created_at from guestbook.entries order by id desc limit 20;

create function guestbook.post(p_name text, p_message text, p_client text)
  returns table (status text, id bigint)
  language plpgsql security definer set search_path = guestbook, pg_temp as $$
declare
  k bytea;
  n int;
  new_id bigint;
  name_ text := btrim(coalesce(p_name, ''));
  message_ text := btrim(coalesce(p_message, ''));
begin
  if char_length(name_) not between 1 and 32 then
    return query select 'name must be 1-32 characters', null::bigint; return;
  end if;
  if char_length(message_) not between 1 and 140 then
    return query select 'message must be 1-140 characters', null::bigint; return;
  end if;
  k := sha256(convert_to(coalesce(p_client, ''), 'UTF8') || (select s from salt));
  -- one post at a time, so the limits below hold
  perform pg_advisory_xact_lock(hashtext('guestbook.post'));
  delete from posts where at < now() - interval '1 day';
  select count(*) into n from posts where client = k and at > now() - interval '10 minutes';
  if n >= 3 then
    return query select 'slow down: 3 posts per 10 minutes', null::bigint; return;
  end if;
  select count(*) into n from posts where at > now() - interval '1 minute';
  if n >= 20 then
    return query select 'busy: try again in a minute', null::bigint; return;
  end if;
  insert into posts (client) values (k);
  insert into entries (name, message) values (name_, message_) returning entries.id into new_id;
  delete from entries where entries.id <= new_id - 200 or created_at < now() - interval '30 days';
  return query select 'ok', new_id;
end
$$;

revoke all on function guestbook.post(text, text, text) from public;
grant usage on schema guestbook to guestbook;
grant select on guestbook.latest to guestbook;
grant execute on function guestbook.post(text, text, text) to guestbook;
reset role;
