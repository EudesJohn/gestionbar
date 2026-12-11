-- Daily employee control, approval-gated hires, and family-aware manager balances.
-- Existing attendance history is deliberately not inferred: control starts on install day.
begin;
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $preconditions$
begin
  if to_regclass('public.employees') is null
     or to_regclass('public.daily_sheets') is null
     or to_regclass('public.manager_ledger') is null
     or to_regclass('public.pay_periods') is null
     or to_regclass('public.day_closures') is null
     or to_regprocedure('public.local_day()') is null
     or to_regprocedure('public.prepare_command(uuid,jsonb)') is null
     or to_regprocedure('public.finish_command(uuid,jsonb)') is null
     or to_regprocedure('public.require_secure_session(boolean)') is null
     or to_regprocedure('public.valid_date(text)') is null
     or to_regprocedure('public.nat(jsonb,text,bigint)') is null
     or to_regprocedure('public.manager_balances(uuid)') is null
     or to_regprocedure('public.priced_amount(bigint,bigint,integer)') is null
     or to_regprocedure('public.prepare_daily_product_totals(date,jsonb)') is null
     or to_regprocedure('public.apply_command_payroll_v4(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_018(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot_pre_018()') is null
     or to_regprocedure('public.apply_command(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null then
    raise exception 'Install migrations 001-018 before daily control migration 019.';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='daily_sheets' and column_name='collection_status')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='manager_ledger' and column_name='lines')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='employees' and column_name='rest_day') then
    raise exception 'Migration 018 or its expected schema is incomplete; no changes were applied.';
  end if;
  if (select count(*) from public.bar_settings where id=1)<>1 then
    raise exception 'The establishment settings row is missing; migration 019 was not applied.';
  end if;
end $preconditions$;

-- Existing employees are approved. No attendance rows are backfilled.
alter table public.bar_settings add column if not exists attendance_starts_on date;
update public.bar_settings set attendance_starts_on=public.local_day() where id=1 and attendance_starts_on is null;
alter table public.bar_settings alter column attendance_starts_on set default public.local_day();
alter table public.bar_settings alter column attendance_starts_on set not null;

alter table public.employees add column if not exists approval_status text not null default 'approved';
alter table public.employees add column if not exists approved_at timestamptz;
alter table public.employees add column if not exists approved_by uuid references public.profiles(id) on delete restrict;
alter table public.employees add column if not exists approval_decided_at timestamptz;
alter table public.employees add column if not exists approval_decided_by uuid references public.profiles(id) on delete restrict;
alter table public.employees add column if not exists rejection_reason text;
update public.employees set approved_at=coalesce(approved_at,created_at),approval_decided_at=coalesce(approval_decided_at,created_at)
where approval_status='approved' and (approved_at is null or approval_decided_at is null);
do $employee_constraints$
begin
  if not exists(select 1 from pg_constraint where conrelid='public.employees'::regclass and conname='employee_approval_status_check') then
    alter table public.employees add constraint employee_approval_status_check check(approval_status in ('pending','approved','rejected'));
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.employees'::regclass and conname='employee_rejection_reason_check') then
    alter table public.employees add constraint employee_rejection_reason_check check(rejection_reason is null or length(trim(rejection_reason)) between 3 and 500);
  end if;
end $employee_constraints$;

create table if not exists public.attendance_records (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete restrict,
  date date not null,
  status text not null check(status in ('worked','rest','absent')),
  note text not null default '',
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  corrected_by uuid references public.profiles(id) on delete restrict,
  corrected_at timestamptz,
  unique(employee_id,date),
  check((corrected_by is null)=(corrected_at is null))
);
create index if not exists attendance_date_idx on public.attendance_records(date,employee_id);
create index if not exists attendance_employee_date_idx on public.attendance_records(employee_id,date);

alter table public.daily_sheets add column if not exists sobebra_value bigint;
alter table public.daily_sheets add column if not exists other_value bigint;
do $sheet_constraints$
begin
  if not exists(select 1 from pg_constraint where conrelid='public.daily_sheets'::regclass and conname='sheet_family_values_check') then
    alter table public.daily_sheets add constraint sheet_family_values_check check(
      (sobebra_value is null and other_value is null) or
      (sobebra_value is not null and other_value is not null and sobebra_value>=0 and other_value>=0
       and merchandise_value is not null and sobebra_value+other_value=merchandise_value));
  end if;
end $sheet_constraints$;

alter table public.manager_ledger add column if not exists sobebra_delta bigint not null default 0;
alter table public.manager_ledger add column if not exists other_delta bigint not null default 0;
alter table public.manager_ledger drop constraint if exists manager_ledger_kind_check;
alter table public.manager_ledger add constraint manager_ledger_kind_check
  check(kind in ('entrust','sales','collection','deposit','repayment','reversal','family_allocation'));

create or replace function public.manager_family_balances(p_manager uuid)
returns table(sobebra bigint,other bigint,unallocated bigint,merchandise bigint)
language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(f.sobebra,0)::bigint,coalesce(f.other,0)::bigint,
         (b.merchandise-coalesce(f.sobebra,0)-coalesce(f.other,0))::bigint,b.merchandise
  from public.manager_balances(p_manager) b
  left join lateral (select sum(l.sobebra_delta)::bigint sobebra,sum(l.other_delta)::bigint other
                     from public.manager_ledger l where l.manager_id=p_manager) f on true
$$;
revoke all on function public.manager_family_balances(uuid) from public,anon,authenticated;

-- Classify only new ledger movements. A family allocation reclassifies an
-- already-held balance, so its merchandise_delta intentionally remains zero.
create or replace function public.classify_manager_ledger_family() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare line_v jsonb;product_v public.products%rowtype;quantity_v bigint;amount_v bigint;
        sob_v bigint:=0;other_v bigint:=0;balance_v record;sheet_v public.daily_sheets%rowtype;
begin
  if new.kind='family_allocation' then
    if new.merchandise_delta<>0 or new.sobebra_delta<0 or new.other_delta<0 or new.sobebra_delta+new.other_delta<=0 then
      raise exception 'Répartition de familles invalide.';
    end if;
    return new;
  end if;
  if new.kind='reversal' and new.reversal_of is not null then
    select sobebra_delta,other_delta into sob_v,other_v from public.manager_ledger where id=new.reversal_of;
    if found and new.sobebra_delta=0 and new.other_delta=0 then
      new.sobebra_delta:=-sob_v;new.other_delta:=-other_v;
    end if;
    select * into balance_v from public.manager_family_balances(new.manager_id);
    if balance_v.sobebra+new.sobebra_delta<0 or balance_v.other+new.other_delta<0 then
      raise exception 'La marchandise de cette famille a déjà été consommée : régularisation nécessaire.';
    end if;
    if new.merchandise_delta<0 and new.sobebra_delta=0 and new.other_delta=0
       and balance_v.unallocated+new.merchandise_delta<0 then
      raise exception 'Cette remise historique a déjà été répartie par famille : régularisation nécessaire.';
    end if;
    return new;
  end if;
  if new.kind='entrust' and new.sobebra_delta=0 and new.other_delta=0 then
    for line_v in select value from jsonb_array_elements(coalesce(new.lines,'[]'::jsonb)) as v(value) loop
      select * into product_v from public.products where id=(line_v->>'productId')::uuid;
      if not found then raise exception 'Produit de la remise introuvable.'; end if;
      if line_v ? 'amount' then
        amount_v:=public.nat(line_v,'amount',1000000000);
      else
        quantity_v:=public.nat(line_v,'quantity',1000000);
        if line_v->>'stockUnit'='case' then
          amount_v:=quantity_v*product_v.price;
        elsif product_v.family='sobebra' then
          amount_v:=(quantity_v/product_v.pack)*product_v.case_price+
            public.priced_amount(quantity_v%product_v.pack,product_v.price,product_v.price_quantity);
        else
          amount_v:=public.priced_amount(quantity_v,product_v.price,product_v.price_quantity);
        end if;
      end if;
      if product_v.family='sobebra' then sob_v:=sob_v+amount_v; else other_v:=other_v+amount_v; end if;
    end loop;
    if sob_v+other_v<>new.merchandise_delta then
      raise exception 'Les valeurs par famille de la remise ne correspondent pas au total.';
    end if;
    new.sobebra_delta:=sob_v;new.other_delta:=other_v;
    return new;
  end if;
  if new.kind='sales' and new.sobebra_delta=0 and new.other_delta=0 and new.sheet_id is not null then
    select * into sheet_v from public.daily_sheets where id=new.sheet_id;
    if found and sheet_v.sobebra_value is not null then
      new.sobebra_delta:=-sheet_v.sobebra_value;new.other_delta:=-sheet_v.other_value;
    elsif found and sheet_v.entry_mode='products' then
      select -coalesce(sum(coalesce(l.sale_amount,public.priced_amount(l.sold,l.price,l.price_quantity))) filter(where p.family='sobebra'),0),
             -coalesce(sum(coalesce(l.sale_amount,public.priced_amount(l.sold,l.price,l.price_quantity))) filter(where p.family='other'),0)
       into new.sobebra_delta,new.other_delta
       from public.sale_lines l join public.products p on p.id=l.product_id where l.sheet_id=sheet_v.id;
    elsif found and sheet_v.entry_mode='amount' and sheet_v.date<(select attendance_starts_on from public.bar_settings where id=1) then
      -- Pre-control amount takes have no recorded family split. Consume the
      -- already-classified balance first, leaving any legacy unallocated part intact.
      select * into balance_v from public.manager_family_balances(new.manager_id);
      amount_v:=least(greatest(0,-new.merchandise_delta),greatest(0,balance_v.sobebra)+greatest(0,balance_v.other));
      sob_v:=least(amount_v,greatest(0,balance_v.sobebra));
      other_v:=amount_v-sob_v;
      new.sobebra_delta:=-sob_v;new.other_delta:=-other_v;
    end if;
  end if;
  if new.kind='sales' and new.date>=(select attendance_starts_on from public.bar_settings where id=1) then
    select * into balance_v from public.manager_family_balances(new.manager_id);
    if balance_v.unallocated<>0 then raise exception 'Répartissez d’abord le solde existant entre Sobebra et Autres.'; end if;
    if new.sobebra_delta+new.other_delta<>new.merchandise_delta
       or balance_v.sobebra+new.sobebra_delta<0 or balance_v.other+new.other_delta<0 then
      raise exception 'Le montant dépasse le solde disponible dans une famille de produits.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists classify_manager_ledger_family on public.manager_ledger;
create trigger classify_manager_ledger_family before insert on public.manager_ledger
for each row execute function public.classify_manager_ledger_family();
revoke all on function public.classify_manager_ledger_family() from public,anon,authenticated;

create or replace function public.guard_attendance_change() returns trigger
language plpgsql set search_path=public,pg_temp as $$
declare week_start date;employee_v public.employees%rowtype;start_day date;
begin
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
drop trigger if exists guard_attendance_change on public.attendance_records;
create trigger guard_attendance_change before insert or update or delete on public.attendance_records
for each row execute function public.guard_attendance_change();
drop trigger if exists attendance_audit on public.attendance_records;
create trigger attendance_audit after insert or update on public.attendance_records
for each row execute function public.capture_audit();
revoke all on function public.guard_attendance_change() from public,anon,authenticated;

-- Prevent any older RPC branch from operating on an unapproved hire.
create or replace function public.guard_approved_employee_record() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not exists(select 1 from public.employees e where e.id=new.employee_id and e.approval_status='approved') then
    raise exception 'Cette employée doit être approuvée par l’administrateur avant toute opération.';
  end if;
  if tg_table_name='daily_sheets' then
    if exists(select 1 from public.attendance_records a
       where a.employee_id=new.employee_id and a.date=new.date and a.status in ('rest','absent')) then
      raise exception 'Une fiche ne peut pas être créée pour une journée de repos ou d’absence.';
    end if;
  end if;
  return new;
end $$;
do $employee_record_guards$
declare table_v text;
begin
  foreach table_v in array array['daily_sheets','debts','unpaid_absences','pay_periods','punishments'] loop
    if to_regclass('public.'||table_v) is not null then
      execute format('drop trigger if exists approved_employee_required on public.%I',table_v);
      execute format('create trigger approved_employee_required before insert on public.%I for each row execute function public.guard_approved_employee_record()',table_v);
    end if;
  end loop;
end $employee_record_guards$;
revoke all on function public.guard_approved_employee_record() from public,anon,authenticated;

-- The same roster rule applies to day closure and payroll. Only dates on or
-- after installation and approval are eligible; missing history is never
-- inferred as an absence. Weekly checks enforce at most one rest day.
create or replace function public.assert_daily_attendance(p_until date,p_employee uuid default null)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare starts_v date;employee_v record;week_v date;
begin
  if p_until is null or p_until>public.local_day() then raise exception 'Date de contrôle invalide.'; end if;
  select attendance_starts_on into strict starts_v from public.bar_settings where id=1;
  if p_until<starts_v then return; end if;
  if exists(
    select 1 from public.employees e
    cross join lateral generate_series(greatest(starts_v,e.hired_on,(e.approved_at at time zone 'Africa/Porto-Novo')::date)::timestamp,
      least(p_until,coalesce(e.departed_on,p_until))::timestamp,interval '1 day') d
    where e.approval_status='approved' and e.approved_at is not null
      and (p_employee is null or e.id=p_employee)
      and not exists(select 1 from public.attendance_records a where a.employee_id=e.id and a.date=d::date)
  ) then raise exception 'Enregistrez le statut de chaque employée approuvée depuis le début du contrôle jusqu’à la journée demandée avant la clôture.'; end if;
  for employee_v in
    select e.id,greatest(starts_v,e.hired_on,(e.approved_at at time zone 'Africa/Porto-Novo')::date) from_v,
      least(p_until,coalesce(e.departed_on,p_until)) through_v
    from public.employees e where e.approval_status='approved' and e.approved_at is not null
      and (p_employee is null or e.id=p_employee)
  loop
    week_v:=date_trunc('week',employee_v.from_v::timestamp)::date;
    if week_v<employee_v.from_v then week_v:=week_v+7; end if;
    while week_v+6<=employee_v.through_v loop
      if (select count(*) from public.attendance_records a where a.employee_id=employee_v.id
          and a.date between week_v and week_v+6 and a.status='rest')>1 then
        raise exception 'Une seule journée de repos est autorisée du lundi au dimanche.';
      end if;
      week_v:=week_v+7;
    end loop;
  end loop;
end $$;
revoke all on function public.assert_daily_attendance(date,uuid) from public,anon,authenticated;

-- Legacy absences/suspensions retain salary-per-day treatment. A controlled
-- absence adds a fixed 1,000 FCFA only when neither legacy rule covers that day.
do $payroll_absence$
declare original text;corrected text;pair text[];
begin
  if to_regprocedure('public.apply_command_payroll_v4(uuid,jsonb)') is null then
    raise exception 'The payroll command handler from migration 011 is missing.';
  end if;
  select pg_get_functiondef('public.apply_command_payroll_v4(uuid,jsonb)'::regprocedure) into original;
  corrected:=original;
  foreach pair slice 1 in array array[
    array['absence_v integer;suspension_v integer;days_v integer;base_v bigint;',
          'absence_v integer;suspension_v integer;legacy_absence_v integer;controlled_absence_v integer;other_legacy_absence_v integer;other_controlled_absence_v integer;days_v integer;base_v bigint;'],
    array['select count(*) filter(where absent or suspended),count(*) filter(where suspended) into absence_v,suspension_v from (',
          'select count(*) filter(where absent or suspended or controlled_absent),count(*) filter(where suspended),count(*) filter(where absent or suspended),count(*) filter(where controlled_absent and not(absent or suspended)) into absence_v,suspension_v,legacy_absence_v,controlled_absence_v from ('],
    array['exists(select 1 from public.punishments u where u.employee_id=period.employee_id and u.kind=''suspension'' and u.status=''validated'' and d::date between u.starts_on and u.ends_on) suspended',
          'exists(select 1 from public.punishments u where u.employee_id=period.employee_id and u.kind=''suspension'' and u.status=''validated'' and d::date between u.starts_on and u.ends_on) suspended,exists(select 1 from public.attendance_records a where a.employee_id=period.employee_id and a.date=d::date and a.status=''absent'') controlled_absent'],
    array['select count(*) filter(where absent or suspended),count(*) filter(where absent or other_suspended) into absence_v,suspension_v from (',
          'select count(*) filter(where absent or suspended or controlled_absent),count(*) filter(where absent or other_suspended or controlled_absent),count(*) filter(where absent or suspended),count(*) filter(where absent or other_suspended),count(*) filter(where controlled_absent and not(absent or suspended)),count(*) filter(where controlled_absent and not(absent or other_suspended)) into absence_v,suspension_v,legacy_absence_v,other_legacy_absence_v,controlled_absence_v,other_controlled_absence_v from ('],
    array['exists(select 1 from public.punishments u where u.employee_id=pun.employee_id and u.kind=''suspension'' and u.status=''validated'' and d::date between u.starts_on and u.ends_on) suspended',
          'exists(select 1 from public.punishments u where u.employee_id=pun.employee_id and u.kind=''suspension'' and u.status=''validated'' and d::date between u.starts_on and u.ends_on) suspended,exists(select 1 from public.attendance_records a where a.employee_id=pun.employee_id and a.date=d::date and a.status=''absent'') controlled_absent'],
    array['base_v:=public.period_salary(period.monthly_salary,period.starts_on,period.ends_on,period.starts_on=(period.month||''-01'')::date and period.ends_on=((period.month||''-01'')::date+interval ''1 month - 1 day'')::date,absence_v);',
          'base_v:=greatest(0,public.period_salary(period.monthly_salary,period.starts_on,period.ends_on,period.starts_on=(period.month||''-01'')::date and period.ends_on=((period.month||''-01'')::date+interval ''1 month - 1 day'')::date,legacy_absence_v)-controlled_absence_v*1000);'],
    array['available:=public.period_salary(period.monthly_salary,period.starts_on,period.ends_on,period.starts_on=(period.month||''-01'')::date and period.ends_on=((period.month||''-01'')::date+interval ''1 month - 1 day'')::date,suspension_v)-base_v;',
          'available:=greatest(0,public.period_salary(period.monthly_salary,period.starts_on,period.ends_on,period.starts_on=(period.month||''-01'')::date and period.ends_on=((period.month||''-01'')::date+interval ''1 month - 1 day'')::date,other_legacy_absence_v)-other_controlled_absence_v*1000)-base_v;']
  ] loop
    if position(pair[2] in corrected)>0 then continue; end if;
    if position(pair[1] in corrected)=0 then
      raise exception 'Unexpected payroll handler; attendance deduction changes were not applied (%).',left(pair[1],80);
    end if;
    corrected:=replace(corrected,pair[1],pair[2]);
  end loop;
  if corrected is distinct from original then execute corrected; end if;
end $payroll_absence$;
revoke all on function public.apply_command_payroll_v4(uuid,jsonb) from public,anon,authenticated;

create or replace function public.pay_period_json(p_id uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object('id',p.id,'employeeId',p.employee_id,'month',p.month,'startsOn',p.starts_on,'endsOn',p.ends_on,'scheduledOn',p.scheduled_on,'delayDays',p.delay_days,'status',p.status,
  'monthlySalary',p.monthly_salary,'base',p.base,'bonus',p.bonus,'daysWorked',p.days_worked,'unpaidDays',p.unpaid_days,'suspensionDays',p.suspension_days,'deductions',p.deductions,
  'dailyAbsenceDeduction',f.amount,'dailyAbsenceDays',f.amount/1000,'dailyAbsenceAmount',f.amount,
  'adjustments',p.adjustments,'net',p.net,'closedAt',p.closed_at,
  'reservations',coalesce((select jsonb_agg(jsonb_build_object('debtId',r.debt_id,'amount',r.amount,'repaidExternally',r.repaid_externally,'settled',r.settled,'recoveredAfterPayment',r.recovered_after_payment,'kind',case when exists(select 1 from public.punishments where debt_id=r.debt_id) then 'fine' else d.kind end,'note',d.note) order by d.date,d.id) from public.pay_reservations r join public.debts d on d.id=r.debt_id where r.period_id=p.id),'[]'),
  'adjustmentIds',coalesce((select jsonb_agg(adjustment_id) from public.pay_adjustment_allocations where period_id=p.id),'[]'))
  from public.pay_periods p cross join lateral (
    select coalesce(
      (select nullif(s.snapshot#>>'{period,dailyAbsenceDeduction}','')::bigint from public.payslips s where s.period_id=p.id order by s.created_at desc,s.id desc limit 1),
      (select count(*) filter(where
        not exists(select 1 from public.unpaid_absences u where u.employee_id=a.employee_id and a.date between u.starts_on and u.ends_on)
        and not exists(select 1 from public.punishments s where s.employee_id=a.employee_id and s.kind='suspension' and s.status='validated' and a.date between s.starts_on and s.ends_on))*1000
        from public.attendance_records a where a.employee_id=p.employee_id and a.date between p.starts_on and p.ends_on and a.status='absent'),0) amount
  ) f where p.id=p_id
$$;

do $rename_command$
declare original text;corrected text;
begin
  if to_regprocedure('public.apply_command_pre_019(uuid,jsonb)') is null then
    select pg_get_functiondef('public.apply_command(uuid,jsonb)'::regprocedure) into original;
    corrected:=replace(original,
      'if missing_count>0 and length(note_v)<5 then raise exception ''Expliquez les absences dans le rappel avant de clôturer.''; end if;',
      'if day<(select attendance_starts_on from public.bar_settings where id=1) and missing_count>0 and length(note_v)<5 then raise exception ''Expliquez les absences dans le rappel avant de clôturer.''; end if;');
    if position('day<(select attendance_starts_on from public.bar_settings where id=1) and missing_count>0' in corrected)=0 then
      raise exception 'Unexpected migration 018 command handler; legacy closure cannot be guarded.';
    end if;
    if corrected is distinct from original then execute corrected; end if;
    alter function public.apply_command(uuid,jsonb) rename to apply_command_pre_019;
  end if;
end $rename_command$;
revoke all on function public.apply_command_pre_019(uuid,jsonb) from public,anon,authenticated;

create or replace function public.apply_command(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  action text:=p_command->>'type';p jsonb:=p_command->'payload';actor public.profiles%rowtype;
  employee public.employees%rowtype;day date;start_day date;target uuid;note_v text;report jsonb;
  amount_v bigint;sob_v bigint;other_v bigint;family_balance record;manager_balance record;
  status_v text;payload_other text;payload_sob text;row_v jsonb;employee_id_v uuid;
begin
  -- Every branch, including delegated and replayed commands, shares the same
  -- secure session, establishment lock and original command receipt identity.
  if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
  select * into strict actor from public.profiles where id=auth.uid();

  if action='payroll.close' then
    if actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.'; end if;
    select employee_id,ends_on into target,day from public.pay_periods where id=(p->>'id')::uuid for update;
    if found then perform public.assert_daily_attendance(day,target); end if;
  end if;

  if action='employee.create' then
    if actor.role not in ('admin','manager') then raise exception 'Action réservée au gérant ou à l’administrateur.'; end if;
    target:=(p->>'id')::uuid;day:=public.valid_date(p->>'hiredOn');
    insert into public.employees(id,name,phone,sponsor,hired_on,salary,color,rest_day,approval_status,approved_at,approved_by,approval_decided_at,approval_decided_by)
    values(target,trim(p->>'name'),coalesce(p->>'phone',''),coalesce(p->>'sponsor',''),day,
      case when actor.role='admin' then public.nat(p,'salary') else 0 end,
      case when p->>'color' ~ '^#[0-9a-fA-F]{6}$' then p->>'color' else '#d8e8de' end,public.nat(p,'restDay',6),
      case when actor.role='admin' then 'approved' else 'pending' end,
      case when actor.role='admin' then clock_timestamp() end,case when actor.role='admin' then actor.id end,
      case when actor.role='admin' then clock_timestamp() end,case when actor.role='admin' then actor.id end);
    return public.finish_command(p_id,p_command);
  elsif action in ('employee.approve','employee.reject') then
    if actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.'; end if;
    target:=(p->>'id')::uuid;
    select * into employee from public.employees where id=target for update;
     if not found or employee.approval_status<>'pending' then raise exception 'Cette embauche a déjà été traitée ou est introuvable.'; end if;
     perform set_config('comptoir.action',action,true);
     if action='employee.approve' then
       day:=public.valid_date(p->>'hiredOn');amount_v:=public.nat(p,'salary');
       if amount_v<=0 then raise exception 'Le salaire mensuel doit être supérieur à zéro pour approuver cette embauche.'; end if;
       update public.employees set approval_status='approved',hired_on=day,salary=amount_v,approved_at=clock_timestamp(),approved_by=actor.id,
         approval_decided_at=clock_timestamp(),approval_decided_by=actor.id,rejection_reason=null where id=target;
     else
       note_v:=trim(coalesce(p->>'reason',''));
       if length(note_v)<3 or length(note_v)>500 then raise exception 'Un motif de refus de 3 à 500 caractères est obligatoire.'; end if;
       update public.employees set approval_status='rejected',rejection_reason=note_v,approval_decided_at=clock_timestamp(),approval_decided_by=actor.id where id=target;
    end if;
    return public.finish_command(p_id,p_command);
  elsif action='employee.depart' then
    if actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.'; end if;
    if exists(select 1 from public.employees where id=(p->>'id')::uuid and approval_status<>'approved') then
      raise exception 'Une embauche en attente ou refusée ne peut pas être déclarée sortante.';
    end if;
    return public.apply_command_pre_019(p_id,p_command);
  elsif action in ('attendance.record','attendance.correct') then
    if actor.role not in ('admin','manager') or (action='attendance.correct' and actor.role<>'admin') then
      raise exception 'La correction des présences est réservée à l’administrateur.';
    end if;
    target:=coalesce(nullif(p->>'id','')::uuid,gen_random_uuid());
    if action='attendance.correct' and not (p ? 'employeeId') then
      select a.employee_id,a.date into employee_id_v,day from public.attendance_records a where a.id=target for update;
      if not found then raise exception 'Aucune présence enregistrée à corriger.'; end if;
    else
      day:=public.valid_date(p->>'date');employee_id_v:=(p->>'employeeId')::uuid;
    end if;
    select attendance_starts_on into strict start_day from public.bar_settings where id=1;
    if day<start_day then raise exception 'Le contrôle des présences n’existait pas à cette date.'; end if;
    note_v:=trim(coalesce(p->>'reason',p->>'note',''));
    status_v:=p->>'status';
     if status_v is null or status_v not in ('worked','rest','absent') then raise exception 'Statut de présence invalide.'; end if;
    select * into employee from public.employees where id=employee_id_v for update;
     if not found or employee.approval_status<>'approved' or employee.hired_on>day
        or (employee.departed_on is not null and employee.departed_on<day)
         or employee.approved_at is null or (employee.approved_at at time zone 'Africa/Porto-Novo')::date>day then
       raise exception 'Employée non approuvée ou non active à cette date.';
     end if;
     if status_v='rest' and extract(dow from day)<>employee.rest_day then
       raise exception 'Le repos doit correspondre au jour de repos habituel de cette employée.';
     end if;
    if action='attendance.record' then
      perform set_config('comptoir.action','attendance.record',true);
      select a.status into payload_other from public.attendance_records a where a.employee_id=employee.id and a.date=day;
      if found then
        if payload_other<>status_v then raise exception 'Cette présence est déjà enregistrée. Une correction administrateur est nécessaire.'; end if;
      else
        insert into public.attendance_records(id,employee_id,date,status,note,created_by)
        values(target,employee.id,day,status_v,note_v,actor.id);
      end if;
    else
      if length(note_v)<5 then raise exception 'Un motif détaillé est obligatoire pour corriger une présence.'; end if;
      if not exists(select 1 from public.pay_periods pp where pp.employee_id=employee.id and pp.status='open' and day between pp.starts_on and pp.ends_on) then
        raise exception 'Une correction est possible uniquement pendant une période de paie ouverte.';
      end if;
      perform set_config('comptoir.action','attendance.correct',true);
      update public.attendance_records set status=status_v,note=note_v,corrected_by=actor.id,corrected_at=clock_timestamp()
      where employee_id=employee.id and date=day;
      if not found then raise exception 'Aucune présence enregistrée à corriger.'; end if;
    end if;
    return public.finish_command(p_id,p_command);
  elsif action in ('manager.allocate','manager.family.allocate') then
    if actor.role<>'admin' then raise exception 'La répartition des familles est réservée à l’administrateur.'; end if;
    target:=(p->>'managerId')::uuid;day:=public.valid_date(coalesce(p->>'date',public.local_day()::text));
    note_v:=trim(coalesce(p->>'note',''));
    if length(note_v)<5 then raise exception 'Un motif détaillé est obligatoire pour répartir le solde.'; end if;
    if not exists(select 1 from public.profiles where id=target and (role='manager' or (id=actor.id and role='admin'))) then
      raise exception 'Sélectionnez un compte gérant actif.';
    end if;
    if exists(select 1 from public.daily_sheets where manager_id=target and status='validated' and collection_status='pending') then
      raise exception 'Enregistrez les prises en attente avant de répartir le solde par famille.';
    end if;
    select * into family_balance from public.manager_family_balances(target);
    if p ? 'expected' and public.nat(p,'expected',1000000000000)<>family_balance.merchandise then
      raise exception 'Le solde a changé depuis l’ouverture de la répartition. Actualisez le compte.';
    end if;
    if family_balance.unallocated<0 then raise exception 'Le solde familial dépasse le solde de marchandise du compte.'; end if;
    payload_sob:=coalesce(p->>'sobebraValue',p->>'sobebra');
    payload_other:=coalesce(p->>'otherValue',p->>'autresValue',p->>'other',p->>'autres');
    if payload_sob is null or payload_sob !~ '^\d+$' or payload_other is null or payload_other !~ '^\d+$' then
      raise exception 'Indiquez les montants Sobebra et Autres.';
    end if;
    sob_v:=payload_sob::bigint;other_v:=payload_other::bigint;
    if sob_v+other_v<>family_balance.unallocated then
      raise exception 'La répartition doit correspondre exactement au solde non réparti (% FCFA).',family_balance.unallocated;
    end if;
    if sob_v+other_v=0 then raise exception 'Aucun solde non réparti à affecter.'; end if;
    perform set_config('comptoir.action','manager.allocate',true);
    insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,sobebra_delta,other_delta,created_by)
    values(coalesce(nullif(p->>'id','')::uuid,gen_random_uuid()),target,day,'family_allocation',0,0,0,0,note_v,sob_v,other_v,actor.id);
    return public.finish_command(p_id,p_command);
   elsif action in ('sheet.issue','sheet.create') then
     if actor.role not in ('admin','manager') then raise exception 'Action réservée au gérant ou à l’administrateur.'; end if;
     day:=public.valid_date(p->>'date');
    select attendance_starts_on into strict start_day from public.bar_settings where id=1;
    select * into employee from public.employees where id=(p->>'employeeId')::uuid;
    if not found or employee.approval_status<>'approved' or employee.hired_on>day
       or (employee.departed_on is not null and employee.departed_on<day) then
      raise exception 'Employée non approuvée ou non active à cette date.';
    end if;
      if day>=start_day and exists(select 1 from public.attendance_records a where a.employee_id=employee.id and a.date=day and a.status in ('rest','absent')) then
        raise exception 'Une fiche ne peut pas être créée pour une journée de repos ou d’absence.';
      end if;
      if action='sheet.issue' then
       target:=(p->>'id')::uuid;amount_v:=public.nat(p,'merchandiseValue');
      payload_sob:=coalesce(p->>'sobebraValue',p->>'sobebra');
      payload_other:=coalesce(p->>'otherValue',p->>'autresValue',p->>'other',p->>'autres');
      if payload_sob is not null or payload_other is not null then
         if payload_sob is null or payload_sob !~ '^\d+$' or payload_other is null or payload_other !~ '^\d+$' then
          raise exception 'Indiquez les montants Sobebra et Autres ensemble.';
        end if;
        sob_v:=payload_sob::bigint;other_v:=payload_other::bigint;
        if amount_v<=0 or sob_v+other_v<>amount_v then raise exception 'Les montants par famille doivent totaliser la marchandise prise.'; end if;
        if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
        if exists(select 1 from public.daily_sheets where employee_id=employee.id and date=day and status='validated' and collection_status='recorded' and manager_id=actor.id) then
          raise exception 'Le point de cette serveuse est déjà enregistré pour la journée.';
        end if;
        select * into manager_balance from public.manager_balances(actor.id);
        select * into family_balance from public.manager_family_balances(actor.id);
        if family_balance.unallocated<>0 then raise exception 'Répartissez d’abord le solde existant entre Sobebra et Autres.'; end if;
        if amount_v>manager_balance.merchandise then raise exception 'Le montant dépasse la marchandise encore disponible au comptoir.'; end if;
        if sob_v>family_balance.sobebra or other_v>family_balance.other then
          raise exception 'Le montant dépasse le solde disponible dans une famille de produits.';
        end if;
        perform set_config('comptoir.action','sheet.issue',true);
        insert into public.daily_sheets(id,date,employee_id,cash,momo,expense,expense_note,deposit,credit,client,note,shortage,created_by,shortage_basis,entry_mode,merchandise_value,manager_id,client_credits,collection_status,sobebra_value,other_value)
        values(target,day,employee.id,0,0,0,'',0,0,'','',0,actor.id,'amount','amount',amount_v,actor.id,'[]','pending',sob_v,other_v);
        insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,sheet_id,sobebra_delta,other_delta,created_by)
        values(actor.id,day,'sales',-amount_v,0,0,0,'Produits pris · '||employee.name,target,-sob_v,-other_v,actor.id);
        return public.finish_command(p_id,p_command);
      end if;
      if day>=start_day then
         select * into family_balance from public.manager_family_balances(actor.id);
         if family_balance.unallocated<>0 then raise exception 'Répartissez d’abord le solde existant entre Sobebra et Autres.'; end if;
         raise exception 'Indiquez les valeurs Sobebra et Autres pour contrôler les plafonds par famille.';
      end if;
    elsif action='sheet.create' and p->>'mode'='amount' and day>=start_day then
      raise exception 'Utilisez sheet.issue avec les valeurs Sobebra et Autres.';
    end if;
    return public.apply_command_pre_019(p_id,p_command);
   elsif action='day.close' then
     if actor.role not in ('admin','manager') then raise exception 'Action réservée au gérant ou à l’administrateur.'; end if;
     day:=public.valid_date(p->>'date');
     select attendance_starts_on into strict start_day from public.bar_settings where id=1;
     if day>=start_day then
       if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
       if jsonb_typeof(coalesce(p->'attendance','[]'::jsonb)) is distinct from 'array'
          or jsonb_array_length(coalesce(p->'attendance','[]'::jsonb))>500
          or (select count(distinct value->>'employeeId') from jsonb_array_elements(coalesce(p->'attendance','[]'::jsonb)) as a(value))<>jsonb_array_length(coalesce(p->'attendance','[]'::jsonb)) then
         raise exception 'Liste des présences invalide ou en double.';
       end if;
       perform set_config('comptoir.action','day.close',true);
       for row_v in select value from jsonb_array_elements(coalesce(p->'attendance','[]'::jsonb)) as a(value) loop
         target:=(row_v->>'employeeId')::uuid;status_v:=row_v->>'status';
         if status_v is null or status_v not in ('worked','rest','absent') then raise exception 'Statut de présence invalide.'; end if;
         select * into employee from public.employees where id=target for update;
         if not found or employee.approval_status<>'approved' or employee.approved_at is null or (employee.approved_at at time zone 'Africa/Porto-Novo')::date>day
            or employee.hired_on>day or (employee.departed_on is not null and employee.departed_on<day) then
           raise exception 'Employée non approuvée ou non active à cette date.';
         end if;
         if status_v='rest' and extract(dow from day)<>employee.rest_day then
           raise exception 'Le repos doit correspondre au jour de repos habituel de cette employée.';
         end if;
         select a.status into note_v from public.attendance_records a where a.employee_id=target and a.date=day;
         if found then
           if note_v<>status_v then raise exception 'Un autre compte a déjà enregistré une situation différente pour cette employée.'; end if;
         else
           insert into public.attendance_records(employee_id,date,status,note,created_by)
           values(target,day,status_v,trim(coalesce(row_v->>'note','')),actor.id)
           on conflict(employee_id,date) do nothing;
           select a.status into note_v from public.attendance_records a where a.employee_id=target and a.date=day;
           if note_v<>status_v then raise exception 'Un autre compte a déjà enregistré une situation différente pour cette employée.'; end if;
         end if;
       end loop;
        perform public.assert_daily_attendance(day);
      if exists(select 1 from public.daily_sheets s join public.attendance_records a on a.employee_id=s.employee_id and a.date=s.date
         where s.date=day and s.status='validated' and a.status<>'worked') then
        raise exception 'Une fiche ne peut pas être clôturée pour une journée de repos ou d’absence.';
      end if;
      if not exists(select 1 from public.daily_sheets where date=day and status='validated') then
        if jsonb_typeof(coalesce(p->'collections','[]'::jsonb)) is distinct from 'array' or jsonb_array_length(coalesce(p->'collections','[]'::jsonb))<>0 then
          raise exception 'Aucune prise ou recette à rapprocher pour cette journée.';
        end if;
        report:='[]'::jsonb;
        if p ? 'productTotals' then report:=public.prepare_daily_product_totals(day,p->'productTotals'); end if;
        note_v:=trim(coalesce(p->>'note',''));
        perform set_config('comptoir.action','day.close',true);
        insert into public.day_closures(date,note,product_totals) values(day,note_v,report);
        return public.finish_command(p_id,p_command);
      end if;
    end if;
    return public.apply_command_pre_019(p_id,p_command);
  end if;

  return public.apply_command_pre_019(p_id,p_command);
end $$;

revoke all on function public.apply_command(uuid,jsonb) from public,anon;
grant execute on function public.apply_command(uuid,jsonb) to authenticated;

do $rename_snapshot$
begin
  if to_regprocedure('public.get_snapshot_pre_019()') is null then
    alter function public.get_snapshot() rename to get_snapshot_pre_019;
  end if;
end $rename_snapshot$;
revoke all on function public.get_snapshot_pre_019() from public,anon,authenticated;
create or replace function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;role_v text;begin
  result:=public.get_snapshot_pre_019();
  role_v:=result#>>'{profile,role}';
  result:=jsonb_set(result,'{data,dailyControlVersion}','1'::jsonb);
  result:=jsonb_set(result,'{data,attendanceStartsOn}',to_jsonb((select attendance_starts_on from public.bar_settings where id=1)));
  result:=jsonb_set(result,'{data,employees}',coalesce((
      select jsonb_agg(item||jsonb_build_object('approvalStatus',e.approval_status,'approvedAt',e.approved_at,
        'attendanceFrom',case when e.approval_status='approved' then greatest((select attendance_starts_on from public.bar_settings where id=1),e.hired_on,(e.approved_at at time zone 'Africa/Porto-Novo')::date) end,
       'rejectionReason',case when role_v='admin' then e.rejection_reason end,
       'approvedBy',case when role_v='admin' then e.approved_by end,
      'approvalDecidedAt',e.approval_decided_at,'approvalDecidedBy',case when role_v='admin' then e.approval_decided_by end) order by e.created_at)
    from jsonb_array_elements(result#>'{data,employees}') item join public.employees e on e.id=(item->>'id')::uuid
    where role_v='admin' or e.approval_status='approved'),'[]'::jsonb));
  result:=jsonb_set(result,'{data,attendance}',coalesce((
    select jsonb_agg(jsonb_build_object('id',a.id,'employeeId',a.employee_id,'date',a.date,'status',a.status,
      'author',a.created_by,'note',a.note,'reason',case when a.corrected_at is not null then a.note end,
      'createdAt',a.created_at,'correctedAt',a.corrected_at) order by a.date,a.employee_id)
    from public.attendance_records a),'[]'::jsonb));
  result:=jsonb_set(result,'{data,sheets}',coalesce((
    select jsonb_agg(item||jsonb_build_object('sobebraValue',s.sobebra_value,'otherValue',s.other_value) order by s.date,s.created_at)
    from jsonb_array_elements(result#>'{data,sheets}') item join public.daily_sheets s on s.id=(item->>'id')::uuid),'[]'::jsonb));
  result:=jsonb_set(result,'{data,managerLedger}',coalesce((
    select jsonb_agg(item||jsonb_build_object('sobebraDelta',l.sobebra_delta,'otherDelta',l.other_delta) order by l.created_at,l.id)
    from jsonb_array_elements(result#>'{data,managerLedger}') item join public.manager_ledger l on l.id=(item->>'id')::uuid),'[]'::jsonb));
  result:=jsonb_set(result,'{data,managerFamilyBalances}',coalesce((
    select jsonb_agg(jsonb_build_object('managerId',p.id,'sobebra',f.sobebra,'other',f.other,'unallocated',f.unallocated,'merchandise',f.merchandise))
    from public.profiles p cross join lateral public.manager_family_balances(p.id) f
    where p.role='manager' and (role_v='admin' or p.id=(result#>>'{profile,id}')::uuid)
       or p.role='admin' and p.id=(result#>>'{profile,id}')::uuid),'[]'::jsonb));
  return result;
end $$;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.get_snapshot() to authenticated;

do $secure_tables$
declare table_v text;
begin
  foreach table_v in array array['attendance_records'] loop
    execute format('alter table public.%I enable row level security',table_v);
    execute format('revoke all on public.%I from public,anon,authenticated',table_v);
    execute format('drop policy if exists deny_direct_access on public.%I',table_v);
    execute format('create policy deny_direct_access on public.%I for all to anon,authenticated using(false) with check(false)',table_v);
  end loop;
end $secure_tables$;

revoke all on function public.apply_command(uuid,jsonb),public.get_snapshot(),public.manager_family_balances(uuid),public.classify_manager_ledger_family(),public.guard_attendance_change(),public.guard_approved_employee_record() from public,anon;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot() to authenticated;
notify pgrst,'reload schema';
commit;
