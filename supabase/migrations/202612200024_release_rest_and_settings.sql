-- Same-day release with administrator approval, blocking rest days, and removal
-- of the obsolete closing hour. The release request is stored on the employee:
-- a manager request keeps the employee active until the administrator approves.
begin;
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regclass('public.employees') is null
     or to_regclass('public.bar_settings') is null
     or to_regprocedure('public.apply_command_pre_021(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null
     or to_regprocedure('public.apply_command_legacy_v2(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot_legacy_v2()') is null then
    raise exception 'Installez les migrations 001 à 023 avant la mise à jour libération, repos et paramètres.';
  end if;
end $prerequisites$;

alter table public.employees add column if not exists release_status text;
alter table public.employees add column if not exists release_requested_on date;
alter table public.employees add column if not exists release_reason text;
alter table public.employees add column if not exists release_requested_by uuid references public.profiles(id) on delete restrict;
alter table public.employees add column if not exists release_decided_by uuid references public.profiles(id) on delete restrict;
alter table public.employees add column if not exists release_decided_at timestamptz;
alter table public.employees add column if not exists release_rejection_reason text;

do $release_constraints$
begin
  if not exists(select 1 from pg_constraint where conrelid='public.employees'::regclass and conname='employee_release_status_check') then
    alter table public.employees add constraint employee_release_status_check
      check(release_status is null or release_status in ('pending','approved','rejected'));
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.employees'::regclass and conname='employee_release_reason_check') then
    alter table public.employees add constraint employee_release_reason_check
      check(release_reason is null or length(trim(release_reason)) between 3 and 500);
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.employees'::regclass and conname='employee_release_rejection_reason_check') then
    alter table public.employees add constraint employee_release_rejection_reason_check
      check(release_rejection_reason is null or length(trim(release_rejection_reason)) between 3 and 500);
  end if;
end $release_constraints$;

-- Remove the obsolete closing hour before dropping its column. Older handlers
-- must still run without referencing the removed setting.
do $remove_closing_time$
declare definition text;corrected text;
begin
  select pg_get_functiondef('public.apply_command_legacy_v2(uuid,jsonb)'::regprocedure) into definition;
  corrected:=replace(definition, ',closing_time=p->>''closingTime''', '');
  if corrected=definition then
    raise exception 'Référence à l’heure de clôture introuvable dans le gestionnaire historique.';
  end if;
  execute corrected;

  select pg_get_functiondef('public.get_snapshot_legacy_v2()'::regprocedure) into definition;
  corrected:=replace(definition, ',''closingTime'',settings.closing_time', '');
  if corrected=definition then
    raise exception 'Référence à l’heure de clôture introuvable dans l’instantané historique.';
  end if;
  execute corrected;

  if exists(select 1 from information_schema.columns where table_schema='public' and table_name='bar_settings' and column_name='closing_time') then
    alter table public.bar_settings drop column closing_time;
  end if;
end $remove_closing_time$;

-- Rest day is blocking: on the employee's habitual rest day, the only valid
-- attendance is rest. An existing validated sheet is tolerated so historical
-- data (or a changed rest day) is never rejected retroactively.
create or replace function public.guard_attendance_change() returns trigger
language plpgsql set search_path=public,pg_temp as $$
declare week_start date;employee_v public.employees%rowtype;start_day date;
begin
  if public.operation_mode()='rollback' then if tg_op='DELETE' then return old; else return new; end if; end if;
  if tg_op='DELETE' then raise exception 'Le registre de présence est immuable.'; end if;
  if tg_op='UPDATE' and current_setting('comptoir.action',true) is distinct from 'attendance.correct' then
    raise exception 'Le registre de présence est immuable.';
  end if;
  if tg_op='UPDATE' and ((to_jsonb(old)-array['status','note','corrected_by','corrected_at']) is distinct from
                         (to_jsonb(new)-array['status','note','corrected_by','corrected_at'])) then
    raise exception 'Une correction ne peut modifier que le statut et son motif.';
  end if;
  if tg_op='UPDATE' and (new.corrected_by is null or new.corrected_at is null) then
    raise exception 'La correction doit conserver son auteur et son horodatage.';
  end if;
  if new.status is null or new.status not in ('worked','rest','absent') then raise exception 'Statut de présence invalide.'; end if;
  select * into employee_v from public.employees where id=new.employee_id;
  if not found or employee_v.approval_status<>'approved' or employee_v.hired_on>new.date
     or (employee_v.departed_on is not null and employee_v.departed_on<new.date) then
    raise exception 'Employée non approuvée ou non active à cette date.';
  end if;
  select attendance_starts_on into strict start_day from public.bar_settings where id=1;
  if new.date<start_day or employee_v.approved_at is null or (employee_v.approved_at at time zone 'Africa/Porto-Novo')::date>new.date then
    raise exception 'Le contrôle des présences n’existait pas pour cette employée à cette date.';
  end if;
  if extract(dow from new.date)=employee_v.rest_day then
    if new.status='absent' or (new.status='worked' and not exists(
        select 1 from public.daily_sheets s where s.employee_id=new.employee_id and s.date=new.date and s.status='validated')) then
      raise exception 'Jour de repos bloquant : cette employée doit être en repos ce jour-là.';
    end if;
  end if;
  if new.status='rest' then
    if extract(dow from new.date)<>employee_v.rest_day then raise exception 'Le repos doit correspondre au jour de repos habituel de cette employée.'; end if;
    week_start:=date_trunc('week',new.date::timestamp)::date;
    if exists(select 1 from public.attendance_records a where a.employee_id=new.employee_id
       and a.date between week_start and week_start+6 and a.status='rest' and a.id<>new.id) then
      raise exception 'Une seule journée de repos est autorisée du lundi au dimanche.';
    end if;
  end if;
  if new.status<>'worked' and exists(select 1 from public.daily_sheets s where s.employee_id=new.employee_id and s.date=new.date and s.status='validated') then
    raise exception 'Une employée avec une prise enregistrée doit être marquée comme ayant travaillé.';
  end if;
  if exists(select 1 from public.pay_periods p where p.employee_id=new.employee_id and p.status='closed' and new.date between p.starts_on and p.ends_on) then
    raise exception 'Période de paie déjà clôturée : une correction de paie est nécessaire.';
  end if;
  return new;
end $$;

create or replace function public.guard_approved_employee_record() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if public.operation_mode()='rollback' then if tg_op='DELETE' then return old; else return new; end if; end if;
  if not exists(select 1 from public.employees e where e.id=new.employee_id and e.approval_status='approved') then
    raise exception 'Cette employée doit être approuvée par l’administrateur avant toute opération.';
  end if;
  if tg_table_name='daily_sheets' then
    if exists(select 1 from public.employees e where e.id=new.employee_id and extract(dow from new.date)=e.rest_day) then
      raise exception 'Jour de repos bloquant : aucune fiche ne peut être créée ce jour-là.';
    end if;
    if exists(select 1 from public.attendance_records a
       where a.employee_id=new.employee_id and a.date=new.date and a.status in ('rest','absent')) then
      raise exception 'Une fiche ne peut pas être créée pour une journée de repos ou d’absence.';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.guard_attendance_change(),public.guard_approved_employee_record() from public,anon,authenticated;

-- Insert the release handlers inside the correction journal so replay uses the
-- original author and time. A manager request keeps the employee active until
-- an administrator approves it; an administrator departure is immediately effective.
alter function public.apply_command_pre_021(uuid,jsonb) rename to apply_command_pre_release;
create function public.apply_command_pre_021(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  action text:=p_command->>'type';p jsonb:=p_command->'payload';
  actor public.profiles%rowtype;emp public.employees%rowtype;target uuid;day date;reason_v text;
begin
  if action not in ('employee.depart','employee.depart.approve','employee.depart.reject') then
    return public.apply_command_pre_release(p_id,p_command);
  end if;
  if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
  select * into strict actor from public.profiles where id=public.operation_actor();

  if action='employee.depart' then
    if actor.role not in ('admin','manager') then raise exception 'Action réservée au gérant ou à l’administrateur.'; end if;
    target:=(p->>'id')::uuid;
    day:=public.valid_date(p->>'date');
    reason_v:=trim(coalesce(p->>'reason',''));
    if length(reason_v)<3 or length(reason_v)>500 then raise exception 'Un motif de sortie de 3 à 500 caractères est nécessaire.'; end if;
    select * into emp from public.employees where id=target for update;
    if not found or emp.approval_status<>'approved' or emp.status<>'active' then
      raise exception 'Cette serveuse n’est pas en service.';
    end if;
    if emp.release_status='pending' then
      raise exception 'Une demande de libération est déjà en attente de l’administrateur.';
    end if;
    if day<emp.hired_on then raise exception 'La sortie doit être postérieure à la prise de service.'; end if;
    if exists(select 1 from public.daily_sheets s where s.employee_id=target and s.status='validated' and s.date>day)
       or exists(select 1 from public.attendance_records a where a.employee_id=target and a.date>day) then
      raise exception 'Des journées sont déjà enregistrées après cette date de départ.';
    end if;
    if exists(select 1 from public.pay_periods pp where pp.employee_id=target and pp.status='closed' and pp.ends_on>day) then
      raise exception 'Ce départ affecte une paie validée : une régularisation est nécessaire.';
    end if;
    if exists(select 1 from public.pay_periods pp where pp.employee_id=target and pp.status='open' and pp.starts_on>day) then
      raise exception 'Le départ précède une période déjà ouverte.';
    end if;
    perform set_config('comptoir.action',action,true);
    if actor.role='admin' then
      update public.employees set status='departed',departed_on=day,departure_reason=reason_v,
        release_status='approved',release_requested_on=day,release_reason=reason_v,release_requested_by=actor.id,
        release_decided_by=actor.id,release_decided_at=public.operation_time(),release_rejection_reason=null
        where id=target;
      update public.pay_periods set ends_on=least(ends_on,day),scheduled_on=least(ends_on,day)+delay_days
        where employee_id=target and status='open';
    else
      update public.employees set release_status='pending',release_requested_on=day,release_reason=reason_v,
        release_requested_by=actor.id,release_decided_by=null,release_decided_at=null,release_rejection_reason=null
        where id=target;
    end if;
    return public.finish_command(p_id,p_command);
  elsif action='employee.depart.approve' then
    if actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.'; end if;
    target:=(p->>'id')::uuid;
    select * into emp from public.employees where id=target for update;
    if not found or emp.release_status is distinct from 'pending' or emp.status<>'active' then
      raise exception 'Aucune demande de libération en attente pour cette serveuse.';
    end if;
    day:=emp.release_requested_on;
    if day is null or day<emp.hired_on then raise exception 'Date de libération invalide.'; end if;
    if exists(select 1 from public.daily_sheets s where s.employee_id=target and s.status='validated' and s.date>day)
       or exists(select 1 from public.attendance_records a where a.employee_id=target and a.date>day) then
      raise exception 'Des journées sont déjà enregistrées après cette date de départ.';
    end if;
    if exists(select 1 from public.pay_periods pp where pp.employee_id=target and pp.status='closed' and pp.ends_on>day) then
      raise exception 'Ce départ affecte une paie validée : une régularisation est nécessaire.';
    end if;
    if exists(select 1 from public.pay_periods pp where pp.employee_id=target and pp.status='open' and pp.starts_on>day) then
      raise exception 'Le départ précède une période déjà ouverte.';
    end if;
    perform set_config('comptoir.action',action,true);
    update public.employees set status='departed',departed_on=day,departure_reason=emp.release_reason,
      release_status='approved',release_decided_by=actor.id,release_decided_at=public.operation_time(),
      release_rejection_reason=null
      where id=target;
    update public.pay_periods set ends_on=least(ends_on,day),scheduled_on=least(ends_on,day)+delay_days
      where employee_id=target and status='open';
    return public.finish_command(p_id,p_command);
  else
    if actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.'; end if;
    target:=(p->>'id')::uuid;
    reason_v:=trim(coalesce(p->>'reason',''));
    if length(reason_v)<3 or length(reason_v)>500 then raise exception 'Un motif de refus de 3 à 500 caractères est obligatoire.'; end if;
    select * into emp from public.employees where id=target for update;
    if not found or emp.release_status is distinct from 'pending' or emp.status<>'active' then
      raise exception 'Aucune demande de libération en attente pour cette serveuse.';
    end if;
    perform set_config('comptoir.action',action,true);
    update public.employees set release_status='rejected',release_decided_by=actor.id,
      release_decided_at=public.operation_time(),release_rejection_reason=reason_v
      where id=target;
    return public.finish_command(p_id,p_command);
  end if;
end $$;

alter function public.get_snapshot() rename to get_snapshot_pre_release;
create function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;role_v text;actor_v uuid;
begin
  result:=public.get_snapshot_pre_release();
  role_v:=result#>>'{profile,role}';
  actor_v:=nullif(result#>>'{profile,id}','')::uuid;
  result:=jsonb_set(result,'{data,settings}',(result#>'{data,settings}') - 'closingTime');
  result:=jsonb_set(result,'{data,employees}',coalesce((
      select jsonb_agg(item||jsonb_build_object(
        'releaseStatus',e.release_status,
        'releaseRequestedOn',e.release_requested_on,
        'releaseReason',case when role_v='admin' or e.release_requested_by=actor_v then e.release_reason end,
        'releaseRequestedBy',case when role_v='admin' then e.release_requested_by end,
        'releaseDecidedBy',case when role_v='admin' then e.release_decided_by end,
        'releaseDecidedAt',e.release_decided_at,
        'releaseRejectionReason',case when role_v='admin' then e.release_rejection_reason end) order by position)
    from jsonb_array_elements(result#>'{data,employees}') with ordinality as items(item,position)
    join public.employees e on e.id=(item->>'id')::uuid),'[]'::jsonb));
  return result;
end $$;

revoke all on function public.apply_command_pre_021(uuid,jsonb),public.apply_command_pre_release(uuid,jsonb),
  public.get_snapshot_pre_release(),public.guard_attendance_change(),public.guard_approved_employee_record() from public,anon,authenticated;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot() to authenticated;
notify pgrst,'reload schema';
commit;
