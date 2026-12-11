-- Direct end-of-service receipts, explicit shortages, and one family split per
-- manager/day. Earlier takes, payroll snapshots and ledger history stay intact.
begin;
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);
do $prerequisites$
begin
  if to_regclass('public.attendance_records') is null or to_regprocedure('public.manager_family_balances(uuid)') is null
     or to_regprocedure('public.apply_command_pre_019(uuid,jsonb)') is null then
    raise exception 'Installez les migrations 001 à 019 avant les points directs.';
  end if;
end $prerequisites$;

alter table public.bar_settings add column if not exists daily_receipt_starts_on date not null default public.local_day();
alter table public.daily_sheets add column if not exists entry_source text;
alter table public.daily_sheets drop constraint if exists daily_sheets_merchandise_value_check;
alter table public.daily_sheets add constraint daily_sheets_merchandise_value_check check(merchandise_value between 0 and 1000000000);
alter table public.daily_sheets add constraint daily_receipt_values_check check(entry_source is null or (
  entry_source='daily_receipt' and entry_mode='amount' and merchandise_value is not null
  and merchandise_value=cash+momo+shortage+credit and expense=0 and deposit=0
  and collection_status='recorded' and collection_sheet_id=id));
create unique index one_daily_receipt_per_employee on public.daily_sheets(employee_id,date)
  where status='validated' and entry_source='daily_receipt';

create table public.manager_daily_points (
  id uuid primary key,manager_id uuid not null references public.profiles(id) on delete restrict,
  date date not null,total bigint not null check(total between 0 and 1000000000),
  sobebra bigint not null check(sobebra>=0),other bigint not null check(other>=0),
  cash bigint not null check(cash>=0),momo bigint not null check(momo>=0),
  shortage bigint not null check(shortage>=0),credit bigint not null check(credit>=0),
  note text not null default '',created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),unique(manager_id,date),
  check(sobebra+other=total and cash+momo+shortage+credit=total)
);
alter table public.manager_daily_points enable row level security;
revoke all on public.manager_daily_points from public,anon,authenticated;
create policy deny_direct_access on public.manager_daily_points for all to anon,authenticated using(false) with check(false);
create trigger immutable_entry before update or delete on public.manager_daily_points for each row execute function public.forbid_mutation();
create trigger manager_daily_point_audit after insert on public.manager_daily_points for each row execute function public.capture_audit();

-- A replenishment after today's financial point is still new merchandise under
-- the manager's responsibility. It never modifies the already-validated point.
do $replenishment$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.apply_command_stock_v4(uuid,jsonb)'::regprocedure) into original;
  corrected:=replace(original,
    'if exists(select 1 from public.day_closures where date=day) then raise exception ''Journée déjà clôturée.''; end if;',
    'if (action<>''manager.entrust'' or day<(select daily_receipt_starts_on from public.bar_settings where id=1)) and exists(select 1 from public.day_closures where date=day) then raise exception ''Journée déjà clôturée.''; end if;');
  if corrected=original then raise exception 'Fonction de stock inattendue : remise après point non activée.'; end if;
  execute corrected;
end $replenishment$;
revoke all on function public.apply_command_stock_v4(uuid,jsonb) from public,anon,authenticated;

-- Client debt remains traceable through employee_id, but future payroll periods
-- may reserve only employee liabilities. Closed periods are never rewritten.
do $client_payroll$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.apply_command_payroll_v4(uuid,jsonb)'::regprocedure) into original;
  corrected:=replace(original,'where employee_id=period.employee_id and date<=period.ends_on and balance>0 order by date,id for update loop',
    'where employee_id=period.employee_id and kind<>''credit'' and date<=period.ends_on and balance>0 order by date,id for update loop');
  if corrected=original and position('kind<>''credit'' and date<=period.ends_on' in corrected)=0 then
    raise exception 'Fonction de paie inattendue : exclusion des dettes clients non appliquée.';
  end if;
  if corrected<>original then execute corrected; end if;
end $client_payroll$;
revoke all on function public.apply_command_payroll_v4(uuid,jsonb) from public,anon,authenticated;

create or replace function public.check_debt_limit(employee uuid,value bigint,kind text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare settings public.bar_settings%rowtype;outstanding bigint;
begin
  if kind='credit' then return; end if;
  select * into strict settings from public.bar_settings where id=1;
  select coalesce(sum(d.balance),0) into outstanding from public.debts d where d.employee_id=employee and d.kind<>'credit';
  if outstanding+value>settings.debt_limit then raise exception 'Le plafond de dette de cette serveuse est dépassé.'; end if;
  if kind='advance' then
    select coalesce(sum(d.balance),0) into outstanding from public.debts d where d.employee_id=employee and d.kind='advance';
    if outstanding+value>settings.advance_limit then raise exception 'Le plafond des avances est dépassé.'; end if;
  end if;
end $$;
revoke all on function public.check_debt_limit(uuid,bigint,text) from public,anon,authenticated;

-- Include attendance in new immutable payslip versions, preserving old versions.
do $payslip_attendance$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.make_payslip(uuid,text)'::regprocedure) into original;
  corrected:=replace(original,'''debts'',coalesce(',
    '''attendance'',coalesce((select jsonb_agg(jsonb_build_object(''id'',a.id,''employeeId'',a.employee_id,''date'',a.date,''status'',a.status,''createdAt'',a.created_at) order by a.date) from public.attendance_records a where a.employee_id=period.employee_id and a.date between period.starts_on and period.ends_on),''[]''),''debts'',coalesce(');
  if position('''attendance''' in corrected)=0 then raise exception 'Fonction de bulletin inattendue : présences non ajoutées.'; end if;
  execute corrected;
end $payslip_attendance$;
revoke all on function public.make_payslip(uuid,text) from public,anon,authenticated;

alter function public.apply_command(uuid,jsonb) rename to apply_command_pre_020;
revoke all on function public.apply_command_pre_020(uuid,jsonb) from public,anon,authenticated;
create function public.apply_command(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  action text:=p_command->>'type';p jsonb:=p_command->'payload';actor public.profiles%rowtype;
  day date;start_day date;employee public.employees%rowtype;target uuid;manager_id_v uuid;status_v text;
  cash_v bigint;momo_v bigint;shortage_v bigint;credit_v bigint:=0;total_v bigint;other_v bigint;sob_v bigint;
  credits_v jsonb;client_v jsonb;clients_v jsonb:='[]'::jsonb;client_name text;client_contact text;client_amount bigint;
  client_note text:='';note_v text;family_v record;missing_v text;point_cash bigint;point_momo bigint;point_shortage bigint;point_credit bigint;
begin
  if action not in ('day.employee','day.finalize') then
    -- Legacy pending takes can still be reconciled. New controlled days use the
    -- direct receipt path, which requires every employee and a final family split.
    if action in ('sheet.issue','sheet.create','day.close','manager.deposit') then
      if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
      day:=public.valid_date(p->>'date');
      select daily_receipt_starts_on into start_day from public.bar_settings where id=1;
      if day>=start_day and action in ('sheet.issue','sheet.create') then
        raise exception 'Enregistrez directement le cash, le Momo et le manquant dans le point de la serveuse.';
      end if;
      if day>=start_day and action='day.close' and (
        exists(select 1 from public.daily_sheets where date=day and status='validated' and entry_source='daily_receipt')
        or not exists(select 1 from public.daily_sheets where date=day and status='validated')) then
        raise exception 'Renseignez chaque serveuse puis validez les autres produits dans le point de la journée.';
      end if;
      if action='manager.deposit' and exists(select 1 from public.daily_sheets s where s.status='validated' and s.entry_source='daily_receipt'
        and s.manager_id=case when (select role from public.profiles where id=auth.uid())='manager' then auth.uid() else nullif(p->>'managerId','')::uuid end and s.date<=day
        and not exists(select 1 from public.manager_daily_points q where q.manager_id=s.manager_id and q.date=s.date)) then
        raise exception 'Validez le point et la répartition des familles avant le dépôt au promoteur.';
      end if;
    end if;
    return public.apply_command_pre_020(p_id,p_command);
  end if;
  if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
  select * into strict actor from public.profiles where id=auth.uid();
  if actor.role not in ('admin','manager') then raise exception 'Action réservée au gérant ou à l’administrateur.'; end if;
  day:=public.valid_date(p->>'date');target:=(p->>'id')::uuid;
  select daily_receipt_starts_on into start_day from public.bar_settings where id=1;
  if day<start_day then raise exception 'La saisie directe des points n’existait pas à cette date.'; end if;
  if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
  if exists(select 1 from public.daily_sheets where date=day and status='validated' and collection_status='pending') then
    raise exception 'Terminez les anciennes prises en attente avant la saisie directe de cette journée.';
  end if;
  if action='day.employee' then
    if exists(select 1 from public.manager_daily_points where manager_id=actor.id and date=day) then raise exception 'Le point de ce compte gérant est déjà validé.'; end if;
    select * into employee from public.employees where id=(p->>'employeeId')::uuid for update;
    if not found or employee.approval_status<>'approved' or employee.hired_on>day or employee.approved_at is null
       or (employee.approved_at at time zone 'Africa/Porto-Novo')::date>day or employee.departed_on<day then
      raise exception 'Cette serveuse n’est pas dans l’effectif approuvé à cette date.';
    end if;
    if exists(select 1 from public.daily_sheets where employee_id=employee.id and date=day and status='validated') then
      raise exception 'Le point de cette serveuse est déjà enregistré pour la journée.';
    end if;
    if exists(select 1 from public.pay_periods where employee_id=employee.id and status='closed' and day between starts_on and ends_on) then
      raise exception 'Période de paie déjà clôturée : une correction de paie est nécessaire.';
    end if;
    status_v:=p->>'status';
    if status_v is null or status_v not in ('worked','rest','absent') then raise exception 'Choisissez une situation pour cette serveuse.'; end if;
    cash_v:=public.nat(p,'cash');momo_v:=public.nat(p,'momo');shortage_v:=public.nat(p,'shortage');
    credits_v:=coalesce(p->'clientCredits','[]'::jsonb);
    if jsonb_typeof(credits_v) is distinct from 'array' or jsonb_array_length(credits_v)>20 then raise exception 'Liste des dettes clients invalide.'; end if;
    for client_v in select value from jsonb_array_elements(credits_v) loop
      client_amount:=public.nat(client_v,'amount');client_name:=trim(coalesce(client_v->>'client',''));client_contact:=trim(coalesce(client_v->>'contact',''));
      if client_amount<=0 or length(client_name) not between 2 and 150 or length(client_contact) not between 3 and 80 then
        raise exception 'Indiquez le nom, le numéro et le montant de chaque dette client.';
      end if;
      credit_v:=credit_v+client_amount;
      clients_v:=clients_v||jsonb_build_array(jsonb_build_object('client',client_name,'contact',client_contact,'amount',client_amount));
      client_note:=concat_ws(' ; ',nullif(client_note,''),client_name||' · '||client_contact);
    end loop;
    total_v:=cash_v+momo_v+shortage_v+credit_v;
    if total_v>1000000000 then raise exception 'Le total déclaré dépasse le maximum autorisé.'; end if;
    if credit_v>0 and not (select credit_allowed from public.bar_settings where id=1) then raise exception 'Les ventes à crédit sont désactivées.'; end if;
    if status_v<>'worked' and total_v<>0 then raise exception 'Une serveuse au repos ou absente ne peut pas avoir de montants.'; end if;
    select status into note_v from public.attendance_records where employee_id=employee.id and date=day;
    if found then
      if note_v<>status_v then raise exception 'Cette présence est déjà enregistrée. Une correction administrateur est nécessaire.'; end if;
    else
      insert into public.attendance_records(employee_id,date,status,created_by) values(employee.id,day,status_v,actor.id);
    end if;
    if status_v='worked' then
      insert into public.daily_sheets(id,date,employee_id,cash,momo,expense,expense_note,deposit,credit,client,note,shortage,created_by,
        shortage_basis,entry_mode,merchandise_value,manager_id,client_credits,collection_status,collection_sheet_id,entry_source)
      values(target,day,employee.id,cash_v,momo_v,0,'',0,credit_v,client_note,'',shortage_v,actor.id,
        'amount','amount',total_v,actor.id,clients_v,'recorded',target,'daily_receipt');
      if shortage_v>0 then insert into public.debts(employee_id,date,kind,amount,balance,note,sheet_id)
        values(employee.id,day,'shortage',shortage_v,shortage_v,'Manquant de la fiche du '||day,target); end if;
      for client_v in select value from jsonb_array_elements(clients_v) loop
        insert into public.debts(employee_id,date,kind,amount,balance,note,sheet_id)
        values(employee.id,day,'credit',(client_v->>'amount')::bigint,(client_v->>'amount')::bigint,(client_v->>'client')||' · '||(client_v->>'contact'),target);
      end loop;
      insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,sheet_id,created_by)
      values(actor.id,day,'collection',0,cash_v,momo_v,shortage_v+credit_v,'Point de la serveuse · '||employee.name,target,actor.id);
    end if;
  else
    manager_id_v:=(p->>'managerId')::uuid;
    if manager_id_v is null or (actor.role<>'admin' and manager_id_v<>actor.id) then raise exception 'Ce point appartient à un autre compte gérant.'; end if;
    if not exists(select 1 from public.profiles where id=manager_id_v and role in ('admin','manager')) then raise exception 'Compte gérant introuvable.'; end if;
    if exists(select 1 from public.manager_daily_points where manager_id=manager_id_v and date=day) then raise exception 'Le point de ce compte gérant est déjà validé.'; end if;
    select string_agg(e.name,', ' order by e.name) into missing_v from public.employees e
      left join public.attendance_records a on a.employee_id=e.id and a.date=day
      where e.approval_status='approved' and e.hired_on<=day and (e.approved_at at time zone 'Africa/Porto-Novo')::date<=day and (e.departed_on is null or e.departed_on>=day)
        and (a.id is null or (a.status='worked' and not exists(select 1 from public.daily_sheets s where s.employee_id=e.id and s.date=day and s.status='validated' and s.collection_status='recorded')));
    if missing_v is not null then raise exception 'Renseignez le point de chaque serveuse : %.',missing_v; end if;
    perform public.assert_daily_attendance(day);
    select coalesce(sum(merchandise_value),0),coalesce(sum(cash),0),coalesce(sum(momo),0),coalesce(sum(shortage),0),coalesce(sum(credit),0)
      into total_v,point_cash,point_momo,point_shortage,point_credit from public.daily_sheets
      where manager_id=manager_id_v and date=day and status='validated' and entry_source='daily_receipt';
    if total_v>1000000000 then raise exception 'Le total de la journée dépasse le maximum autorisé.'; end if;
    other_v:=public.nat(p,'other');sob_v:=total_v-other_v;
    if sob_v<0 then raise exception 'Le montant des autres produits dépasse le total de la journée.'; end if;
    select * into family_v from public.manager_family_balances(manager_id_v);
    if total_v>family_v.merchandise then raise exception 'Le total de la journée dépasse la marchandise confiée au gérant.'; end if;
    if total_v>0 and family_v.unallocated<>0 then raise exception 'L’administrateur doit répartir le solde initial entre Sobebra et Autres produits.'; end if;
    if sob_v>family_v.sobebra or other_v>family_v.other then raise exception 'Le montant dépasse la marchandise disponible dans une famille.'; end if;
    note_v:=trim(coalesce(p->>'note',''));if length(note_v)>1000 then raise exception 'Observation trop longue.'; end if;
    insert into public.manager_daily_points(id,manager_id,date,total,sobebra,other,cash,momo,shortage,credit,note,created_by)
    values(target,manager_id_v,day,total_v,sob_v,other_v,point_cash,point_momo,point_shortage,point_credit,note_v,actor.id);
    if total_v>0 then
      insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,sobebra_delta,other_delta,cash_delta,momo_delta,employee_debt,note,created_by)
      values(manager_id_v,day,'sales',-total_v,-sob_v,-other_v,0,0,0,'Point de la journée · Sobebra '||sob_v||' FCFA · Autres produits '||other_v||' FCFA',actor.id);
    end if;
    if not exists(select 1 from public.daily_sheets s where s.date=day and s.status='validated' and s.entry_source='daily_receipt'
      and not exists(select 1 from public.manager_daily_points q where q.date=day and q.manager_id=s.manager_id)) then
      insert into public.day_closures(date,note,product_totals) values(day,note_v,'[]'::jsonb);
    end if;
  end if;
  return public.finish_command(p_id,p_command);
end $$;
revoke all on function public.apply_command(uuid,jsonb) from public,anon;
grant execute on function public.apply_command(uuid,jsonb) to authenticated;

alter function public.get_snapshot() rename to get_snapshot_pre_020;
revoke all on function public.get_snapshot_pre_020() from public,anon,authenticated;
create function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
  result:=public.get_snapshot_pre_020();
  result:=jsonb_set(result,'{data,dailyReceiptVersion}','1'::jsonb);
  result:=jsonb_set(result,'{data,dailyReceiptStartsOn}',to_jsonb((select daily_receipt_starts_on from public.bar_settings where id=1)));
  result:=jsonb_set(result,'{data,sheets}',coalesce((select jsonb_agg(item||jsonb_build_object('entrySource',s.entry_source) order by s.date,s.created_at,s.id)
    from jsonb_array_elements(result#>'{data,sheets}') item join public.daily_sheets s on s.id=(item->>'id')::uuid),'[]'::jsonb));
  result:=jsonb_set(result,'{data,dailyManagerPoints}',coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'managerId',q.manager_id,'date',q.date,'total',q.total,
    'sobebra',q.sobebra,'other',q.other,'cash',q.cash,'momo',q.momo,'shortage',q.shortage,'credit',q.credit,'note',q.note,'createdAt',q.created_at) order by q.date,q.created_at,q.id)
    from public.manager_daily_points q where result#>>'{profile,role}'='admin' or q.manager_id=auth.uid()),'[]'::jsonb));
  return result;
end $$;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.get_snapshot() to authenticated;
notify pgrst,'reload schema';
commit;
