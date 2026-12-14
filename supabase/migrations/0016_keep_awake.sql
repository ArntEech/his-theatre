-- His Theatre: keep the free-plan project active through quiet weeks (holidays).
--   * Supabase pauses a free project after about a week with no activity. Once a day this job
--     calls the project's own push-send function (which sends anything queued, or nothing),
--     so the project sees regular traffic even when nobody opens the app.
--   * A scheduled GitHub workflow (.github/workflows/keep-awake.yml) also checks the project's
--     health endpoint every few days, as a second, outside source of activity.
-- Run once, after 0015_postgraduate.sql.

do $$
begin
  if exists (select 1 from cron.job where jobname = 'his-keep-awake') then
    perform cron.unschedule('his-keep-awake');
  end if;
  perform cron.schedule('his-keep-awake', '23 12 * * *', 'select private.kick_push()');
exception when others then raise notice 'pg_cron not available here; keep-awake job not set.';
end $$;
