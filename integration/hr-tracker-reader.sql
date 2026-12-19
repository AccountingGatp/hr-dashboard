-- Requires a separately approved, login-enabled gatp_hr_reader role.
-- The role gets no direct table access and cannot invoke a public RPC.
-- Execute role creation separately; never commit the password.
create or replace function private.hr_tracker_daily_read(p_date date)
returns table(tracker_id uuid, email text, name text, tracked_seconds numeric, measured_seconds numeric, active_seconds numeric, inactive_seconds numeric, has_open_entry boolean, has_overlap boolean)
language plpgsql stable security definer set search_path=''
as $$
begin
 if session_user <> 'gatp_hr_reader' then
   raise exception 'Access denied' using errcode='42501';
 end if;
 return query select * from public.hr_tracker_daily(p_date);
end $$;
revoke all on function private.hr_tracker_daily_read(date) from public,anon,authenticated,service_role;
grant usage on schema private to gatp_hr_reader;
grant execute on function private.hr_tracker_daily_read(date) to gatp_hr_reader;
