-- His Theatre: only the database itself may send web requests.
-- pg_net comes with its functions open to every role. They aren't reachable through the app's
-- API (the net schema isn't exposed), but signed-in and signed-out roles have no use for them,
-- so they're closed as a second line of defence. The notification job keeps working: it runs as
-- the database owner.
-- Run once, after 0011_tidy.sql.

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'net') then
    execute 'revoke usage on schema net from anon, authenticated';
    execute 'revoke all on all functions in schema net from anon, authenticated, public';
  end if;
end $$;
