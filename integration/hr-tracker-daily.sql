-- Read-only daily aggregate. Only the Supabase server role can invoke it.
create or replace function public.hr_tracker_daily(p_date date)
returns table(tracker_id uuid, email text, name text, tracked_seconds numeric, measured_seconds numeric, active_seconds numeric, inactive_seconds numeric, has_open_entry boolean, has_overlap boolean)
language plpgsql stable security invoker set search_path=''
as $$
begin
 if p_date is null or p_date > (now() at time zone 'Asia/Kolkata')::date or p_date < date '2020-01-01' then
   raise exception 'Invalid report date';
 end if;
 return query
 with bounds as (
  select p_date::timestamp at time zone 'Asia/Kolkata' as lo,(p_date+1)::timestamp at time zone 'Asia/Kolkata' as hi
 ), clipped as (
  select e.id, e.user_id,e.source,e.started_at,e.ended_at,
   greatest(e.started_at,b.lo) as lo,least(coalesce(e.ended_at,e.last_seen_at),b.hi) as hi
  from public.time_entries e cross join bounds b
  where e.started_at < b.hi and coalesce(e.ended_at,e.last_seen_at)>b.lo
 ), periods as (
  select c.*,extract(epoch from c.hi-c.lo) as seconds,
   max(c.hi) over(partition by c.user_id order by c.lo,c.id rows between unbounded preceding and 1 preceding) as prior_end
  from clipped c where c.hi>c.lo
 ), slots as (
  select p.id,
   greatest(p.started_at,s.slot_start) as base,
   least(coalesce(p.ended_at,e.last_seen_at),s.slot_start+interval '10 minutes',greatest(p.started_at,s.slot_start)+s.tracked_seconds*interval '1 second') as finish,
   p.lo,p.hi,s.active_seconds as active
  from periods p join public.time_entries e on e.id=p.id
  join public.activity_slots s on s.time_entry_id=p.id
  where p.source='tracker' and s.slot_start < p.hi and s.slot_start+interval '10 minutes'>p.lo
 ), measurements as (
  select x.id,sum(greatest(0,extract(epoch from least(x.finish,x.hi)-greatest(x.base,x.lo)))) as measured,
   sum(greatest(0,extract(epoch from least(x.finish,x.hi)-greatest(x.base,x.lo)))*
    least(1,greatest(0,x.active)/nullif(extract(epoch from x.finish-x.base),0))) as active
  from slots x where x.finish>x.base group by x.id
 ), totals as (
  select p.user_id,sum(p.seconds) as tracked,
   sum(case when p.source in ('manual','idle') then p.seconds else least(p.seconds,coalesce(m.measured,0)) end) as measured,
   sum(case when p.source in ('manual','idle') then 0 else least(p.seconds,coalesce(m.active,0)) end) as active,
   sum(case when p.source in ('manual','idle') then p.seconds else 0 end) as inactive,
   bool_or(p.ended_at is null) as open_entry,bool_or(coalesce(p.prior_end>p.lo,false)) as overlap
  from periods p left join measurements m on m.id=p.id group by p.user_id
 )
 select t.user_id,pr.email,coalesce(nullif(pr.full_name,''),pr.email),round(t.tracked,3),round(t.measured,3),round(t.active,3),round(t.inactive,3),t.open_entry,t.overlap
 from totals t join public.profiles pr on pr.id=t.user_id
 where lower(pr.email) like '%@gatpsolutions.com' order by pr.email,t.user_id;
end $$;
revoke all on function public.hr_tracker_daily(date) from public,anon,authenticated;
grant execute on function public.hr_tracker_daily(date) to service_role;
