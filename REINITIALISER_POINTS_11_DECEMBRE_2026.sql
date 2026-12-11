-- Remise a zero des DEUX points constates le 11 decembre 2026 : ESTELLE et TAYO.
-- Compte concerne : admin (saoutesamirworou@gmail.com).
-- Supabase > SQL Editor > role postgres : executer TOUT le fichier.
-- Synchroniser puis fermer les saisies de l'application avant execution.
-- Les comptes, produits, stocks, approvisionnements et autres dates sont conserves.
-- Les journaux et recus de commandes sont conserves pour eviter un rejeu des anciennes saisies.
-- Les lignes retirees sont archivees dans audit_log.old_value avant suppression.
-- Le script s'arrete si un point a ete valide, rembourse, utilise en paie ou modifie.

do $reset_points_11_decembre$
declare
  target_day constant date := date '2026-12-11';
  target_manager constant uuid := 'a2063920-42bb-4054-ac2f-49a88d9d0d16';
  sheet_ids constant uuid[] := array[
    '1273e8b2-45ec-48d9-86d8-60f66d5fb8a1'::uuid,
    '3791e2ed-03bd-43ca-a052-b271388c255f'::uuid
  ];
  employee_ids uuid[];
  debt_ids uuid[];
  trigger_states jsonb;
  saved_rows jsonb;
  item jsonb;
  affected bigint;
begin
  if current_user not in ('postgres','supabase_admin') then
    raise exception 'Executer dans Supabase SQL Editor avec le role postgres.';
  end if;
  perform set_config('lock_timeout','15s',true);
  perform pg_advisory_xact_lock(763412001);
  lock table public.daily_sheets, public.debts, public.manager_ledger,
    public.attendance_records in share row exclusive mode;

  if not exists(select 1 from public.profiles where id=target_manager and name='admin') then
    raise exception 'Le compte attendu a change. Verification necessaire.';
  end if;
  if exists(select 1 from public.day_closures where date=target_day)
     or exists(select 1 from public.manager_daily_points where date=target_day) then
    raise exception 'Un point de journee est deja valide : ne pas effacer ces ecritures.';
  end if;
  if (select count(*) from public.daily_sheets where date=target_day)<>2
     or (select count(*) from public.daily_sheets where id=any(sheet_ids) and date=target_day
       and manager_id=target_manager and created_by=target_manager and entry_source='daily_receipt'
       and status='validated' and collection_status='recorded' and collection_sheet_id=id)<>2 then
    raise exception 'Les deux saisies attendues ne correspondent plus a la base. Aucune suppression.';
  end if;
  if (select sum(cash) from public.daily_sheets where id=any(sheet_ids))<>310000
     or (select sum(momo) from public.daily_sheets where id=any(sheet_ids))<>100000
     or (select sum(shortage) from public.daily_sheets where id=any(sheet_ids))<>1491
     or (select sum(credit) from public.daily_sheets where id=any(sheet_ids))<>0
     or (select sum(merchandise_value) from public.daily_sheets where id=any(sheet_ids))<>411491 then
    raise exception 'Les montants ont change. Aucune suppression.';
  end if;
  select array_agg(distinct employee_id) into employee_ids from public.daily_sheets where id=any(sheet_ids);
  select coalesce(array_agg(id),'{}'::uuid[]) into debt_ids from public.debts where sheet_id=any(sheet_ids);

  if exists(select 1 from public.sale_lines where sheet_id=any(sheet_ids))
     or exists(select 1 from public.stock_movements where sheet_id=any(sheet_ids)) then
    raise exception 'Des quantites de stock sont liees aux fiches. Restauration de stock specifique necessaire.';
  end if;
  if exists(select 1 from public.daily_sheets where not(id=any(sheet_ids)) and collection_sheet_id=any(sheet_ids)) then
    raise exception 'Une autre fiche depend de ces points. Aucune suppression.';
  end if;
  if exists(select 1 from public.debts where id=any(debt_ids) and balance<>amount)
     or exists(select 1 from public.settlements where debt_id=any(debt_ids))
     or exists(select 1 from public.payroll_allocations where debt_id=any(debt_ids))
     or exists(select 1 from public.pay_reservations where debt_id=any(debt_ids))
     or exists(select 1 from public.debt_recoveries where debt_id=any(debt_ids))
     or exists(select 1 from public.punishments where debt_id=any(debt_ids))
     or exists(select 1 from public.pay_periods where employee_id=any(employee_ids)
       and status='closed' and target_day between starts_on and ends_on) then
    raise exception 'Une dette ou presence est deja utilisee dans un remboursement ou une paie. Aucune suppression.';
  end if;
  if (select count(*) from public.manager_ledger where sheet_id=any(sheet_ids))<>2
     or exists(select 1 from public.manager_ledger where sheet_id=any(sheet_ids)
       and (kind<>'collection' or manager_id<>target_manager or date<>target_day
         or merchandise_delta<>0 or sobebra_delta<>0 or other_delta<>0))
     or (select sum(cash_delta) from public.manager_ledger where sheet_id=any(sheet_ids))<>310000
     or (select sum(momo_delta) from public.manager_ledger where sheet_id=any(sheet_ids))<>100000
     or exists(select 1 from public.manager_ledger where reversal_of in
       (select id from public.manager_ledger where sheet_id=any(sheet_ids)))
     or exists(select 1 from public.manager_ledger where manager_id=target_manager and date>=target_day and kind in ('deposit','repayment','reversal')) then
    raise exception 'Le compte a des operations dependantes ou inattendues. Aucune suppression.';
  end if;
  if (select count(*) from public.attendance_records where date=target_day and employee_id=any(employee_ids))<>2
     or exists(select 1 from public.attendance_records where date=target_day and employee_id=any(employee_ids)
       and (status<>'worked' or created_by<>target_manager or corrected_at is not null)) then
    raise exception 'Les presences attendues ont change. Aucune suppression.';
  end if;

  select jsonb_build_object(
    'date',target_day,'managerId',target_manager,
    'daily_sheets',(select jsonb_agg(to_jsonb(s)) from public.daily_sheets s where id=any(sheet_ids)),
    'debts',(select coalesce(jsonb_agg(to_jsonb(d)),'[]'::jsonb) from public.debts d where id=any(debt_ids)),
    'manager_ledger',(select jsonb_agg(to_jsonb(l)) from public.manager_ledger l where sheet_id=any(sheet_ids)),
    'attendance_records',(select jsonb_agg(to_jsonb(a)) from public.attendance_records a where date=target_day and employee_id=any(employee_ids))
  ) into saved_rows;
  insert into public.audit_log(actor,user_id,action,detail,old_value)
  values('Administration SQL',null,'admin.reset_daily_receipts',
    'Reinitialisation demandee des deux points du 11/12/2026, compte admin ; lignes archivees avant suppression.',saved_rows);

  -- Suspendre seulement les protections des quatre tables concernees, en gardant
  -- les contraintes de references et le journal d'audit actifs.
  select jsonb_agg(jsonb_build_object('relation',tgrelid::regclass::text,'name',tgname,'mode',tgenabled::text))
    into trigger_states from pg_trigger
    where not tgisinternal and tgrelid in ('public.daily_sheets'::regclass,'public.debts'::regclass,
      'public.manager_ledger'::regclass,'public.attendance_records'::regclass)
    and tgfoid in ('public.forbid_mutation()'::regprocedure,'public.guard_attendance_change()'::regprocedure);
  for item in select value from jsonb_array_elements(coalesce(trigger_states,'[]'::jsonb)) loop
    execute format('alter table %s disable trigger %I',item->>'relation',item->>'name');
  end loop;

  perform set_config('comptoir.action','admin.reset_daily_receipts',true);
  delete from public.manager_ledger where sheet_id=any(sheet_ids);
  delete from public.debts where id=any(debt_ids);
  delete from public.daily_sheets where id=any(sheet_ids);
  get diagnostics affected = row_count;
  if affected<>2 then raise exception 'Nombre de fiches inattendu : transaction annulee.'; end if;
  delete from public.attendance_records where date=target_day and employee_id=any(employee_ids);

  for item in select value from jsonb_array_elements(coalesce(trigger_states,'[]'::jsonb)) loop
    execute format('alter table %s %s trigger %I',item->>'relation',
      case item->>'mode' when 'D' then 'disable' when 'A' then 'enable always'
        when 'R' then 'enable replica' else 'enable' end,item->>'name');
  end loop;
  update public.sync_events set changed_at=clock_timestamp() where id=1;
  raise notice 'Termine : deux fiches du 11/12/2026 et leurs presences, dettes et encaissements lies retires. Stocks, comptes et autres dates conserves.';
end $reset_points_11_decembre$;
