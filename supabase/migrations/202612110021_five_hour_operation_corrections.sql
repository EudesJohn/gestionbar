-- Five-hour correction journal. Original commands, revisions and audit history
-- are retained. A correction rebuilds the subsequent commands atomically so
-- stock, receipts, attendance, debts, family balances and payroll stay aligned.
begin;
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

create table public.operation_records (
  id uuid primary key,
  position bigint generated always as identity unique,
  author uuid not null references public.profiles(id) on delete restrict,
  command jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  parent_deadline timestamptz,
  version integer not null default 1 check(version>0),
  deleted boolean not null default false
);
create table public.operation_changes (
  sequence bigint generated always as identity primary key,
  operation_id uuid not null references public.operation_records(id) on delete restrict,
  revision integer not null,
  table_name text not null,
  row_key jsonb not null,
  old_value jsonb,
  new_value jsonb
);
create index operation_changes_revision on public.operation_changes(operation_id,revision,sequence);
create table public.operation_revisions (
  id uuid primary key default gen_random_uuid(),
  operation_id uuid not null references public.operation_records(id) on delete restrict,
  version integer not null,
  author uuid not null references public.profiles(id) on delete restrict,
  changed_at timestamptz not null default clock_timestamp(),
  reason text not null,
  before_command jsonb not null,
  after_command jsonb,
  unique(operation_id,version)
);
create table public.operation_documents (
  id uuid primary key default gen_random_uuid(),
  operation_id uuid not null references public.operation_records(id) on delete restrict,
  original_id uuid not null, revision integer not null, original_row jsonb not null,
  archived_at timestamptz not null default clock_timestamp(), unique(operation_id,revision,original_id)
);
-- This context is writable only by trusted functions, never by a client GUC.
-- Its transaction ID prevents a previous request's context from being reused.
create table public.operation_runtime (
  id integer primary key check(id=1), transaction_id bigint not null,
  operation_id uuid, revision integer, actor uuid, effective_at timestamptz,
  mode text not null check(mode in ('capture','rollback')), replay boolean not null,
  uuid_counter integer not null default 0
);
do $$ declare t text; begin
  foreach t in array array['operation_records','operation_changes','operation_revisions','operation_runtime','operation_documents'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('create policy deny_direct_access on public.%I for all to anon,authenticated using(false) with check(false)',t);
  end loop;
end $$;

create function public.operation_mode() returns text language sql security definer set search_path=public,pg_temp as $$
  select mode from public.operation_runtime where id=1 and transaction_id=txid_current()
$$;
create function public.operation_time() returns timestamptz language sql security definer set search_path=public,pg_temp as $$
  select coalesce((select effective_at from public.operation_runtime where id=1 and transaction_id=txid_current()),clock_timestamp())
$$;
create function public.operation_day() returns date language sql security definer set search_path=public,pg_temp as $$
  select (public.operation_time() at time zone 'Africa/Porto-Novo')::date
$$;
create function public.operation_actor() returns uuid language sql security definer set search_path=public,pg_temp as $$
  select coalesce((select actor from public.operation_runtime where id=1 and transaction_id=txid_current()),auth.uid())
$$;
create function public.operation_uuid() returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare context public.operation_runtime%rowtype;
begin
  update public.operation_runtime set uuid_counter=uuid_counter+1 where id=1 and transaction_id=txid_current() and mode='capture' returning * into context;
  if not found then return gen_random_uuid(); end if;
  return md5(context.operation_id::text||':'||context.uuid_counter::text)::uuid;
end $$;

-- Normal requests keep the existing session and idempotency checks. Only the
-- private replay context can re-evaluate a previously accepted business command.
alter function public.prepare_command(uuid,jsonb) rename to prepare_command_pre_021;
create function public.prepare_command(p_id uuid,p_command jsonb) returns boolean
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if exists(select 1 from public.operation_runtime where id=1 and transaction_id=txid_current() and mode='capture' and replay and operation_id=p_id) then
    perform set_config('comptoir.action',p_command->>'type',true);return false;
  end if;
  return public.prepare_command_pre_021(p_id,p_command);
end $$;
alter function public.finish_command(uuid,jsonb) rename to finish_command_pre_021;
create function public.finish_command(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if exists(select 1 from public.operation_runtime where id=1 and transaction_id=txid_current() and mode='capture' and replay and operation_id=p_id) then
    return jsonb_build_object('ok',true,'replayed',false);
  end if;
  return public.finish_command_pre_021(p_id,p_command);
end $$;

create function public.operation_is_editable(action text) returns boolean language sql immutable set search_path=public,pg_temp as $$
  select action=any(array['day.employee','attendance.record','sheet.issue','sheet.create','day.finalize','day.close','day.products',
    'manager.entrust','manager.allocate','manager.family.allocate','manager.deposit','manager.inventory',
    'stock.supply','stock.inventory','inventory.record','debt.create','debt.settle','punishment.propose','absence.create',
    'payroll.close','payroll.payment','payroll.correct','payroll.pay'])
$$;
create function public.operation_manager_allowed(action text) returns boolean language sql immutable set search_path=public,pg_temp as $$
  select action=any(array['day.employee','attendance.record','sheet.issue','sheet.create','day.finalize','day.close','day.products',
    'manager.deposit','manager.inventory','debt.create','debt.settle','punishment.propose'])
$$;
create function public.operation_label(action text) returns text language sql immutable set search_path=public,pg_temp as $$
  select case action when 'day.employee' then 'point individuel' when 'attendance.record' then 'présence'
    when 'day.finalize' then 'point de la journée' when 'day.close' then 'point de la journée' when 'day.products' then 'rapport produits'
    when 'sheet.issue' then 'prise de produits' when 'sheet.create' then 'fiche journalière'
    when 'manager.entrust' then 'marchandise confiée' when 'manager.allocate' then 'répartition du stock' when 'manager.deposit' then 'dépôt au promoteur' when 'manager.inventory' then 'inventaire en valeur'
    when 'stock.supply' then 'livraison' when 'inventory.record' then 'inventaire physique' when 'debt.create' then 'dette ou avance' when 'debt.settle' then 'remboursement'
    when 'payroll.close' then 'validation de paie' when 'payroll.payment' then 'versement de salaire' when 'payroll.correct' then 'correction de paie'
    when 'punishment.validate' then 'validation de punition' when 'punishment.cancel' then 'annulation de punition' when 'absence.create' then 'absence' else 'saisie ultérieure' end
$$;

create function public.capture_operation_change() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare context public.operation_runtime%rowtype;row_v jsonb;key_v jsonb;
begin
  select * into context from public.operation_runtime where id=1 and transaction_id=txid_current() and mode='capture';
  if not found then return null; end if;
  row_v:=case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;
  select jsonb_object_agg(a.attname,row_v->a.attname) into key_v
    from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey)
    where i.indrelid=tg_relid and i.indisprimary;
  if key_v is null then raise exception 'Journal sans clé primaire : %.',tg_table_name; end if;
  insert into public.operation_changes(operation_id,revision,table_name,row_key,old_value,new_value)
    values(context.operation_id,context.revision,tg_table_name,key_v,
      case when tg_op<>'INSERT' then to_jsonb(old) end,case when tg_op<>'DELETE' then to_jsonb(new) end);
  return null;
end $$;

-- All generated identifiers and business timestamps are stable during replay.
-- Existing original rows are left untouched by installation.
do $handlers$
declare r record;definition text;t text;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and (p.proname='apply_command' or p.proname like 'apply_command_%' or p.proname in ('make_payslip','settle_pay_reservations')) loop
    definition:=pg_get_functiondef(r.oid);
    definition:=replace(definition,'gen_random_uuid()','public.operation_uuid()');
    definition:=replace(definition,'clock_timestamp()','public.operation_time()');
    definition:=replace(definition,'public.local_day()','public.operation_day()');
    definition:=replace(definition,'auth.uid()','public.operation_actor()');
    definition:=replace(definition,'select * into previous from public.command_receipts where id=p_id;',
      'select * into previous from public.command_receipts where id=p_id and not exists(select 1 from public.operation_runtime where id=1 and transaction_id=txid_current() and replay);');
    definition:=replace(definition,'insert into public.command_receipts(id,user_id,command) values(p_id,actor.id,p_command);',
      'if not exists(select 1 from public.operation_runtime where id=1 and transaction_id=txid_current() and replay) then insert into public.command_receipts(id,user_id,command) values(p_id,actor.id,p_command); end if;');
    execute definition;
  end loop;
  foreach t in array array['daily_sheets','sale_lines','stock_movements','debts','settlements','payrolls','day_closures',
    'manager_ledger','manager_inventories','stock_receipts','inventory_sessions','punishments','unpaid_absences',
    'pay_periods','debt_recoveries','pay_adjustments','salary_payments','payslips','pay_corrections','stock_reversals','attendance_records','manager_daily_points'] loop
    if exists(select 1 from information_schema.columns where table_schema='public' and table_name=t and column_name='id' and column_default is not null) then
      execute format('alter table public.%I alter column id set default public.operation_uuid()',t);
    end if;
    if exists(select 1 from information_schema.columns where table_schema='public' and table_name=t and column_name='created_at') then
      execute format('alter table public.%I alter column created_at set default public.operation_time()',t);
    end if;
  end loop;
  alter table public.stock_movements alter column recorded_at set default public.operation_time();
  alter table public.day_closures alter column closed_at set default public.operation_time();
end $handlers$;

-- Only trusted rollback bypasses immutable business guards. Public callers and
-- direct table writes retain their original protections, including RLS.
do $guards$
declare name_v text;definition text;
begin
  foreach name_v in array array['forbid_mutation','guard_validated_sheet','guard_daily_product_report','guard_attendance_change',
    'guard_approved_employee_record','guard_pay_period','guard_punishment','classify_manager_ledger_family'] loop
    select pg_get_functiondef(to_regprocedure('public.'||name_v||'()')) into definition;
    if definition is not null then
      definition:=regexp_replace(definition,'\mbegin\M',
        'begin if public.operation_mode()=''rollback'' then if tg_op=''DELETE'' then return old; else return new; end if; end if;','i');
      execute definition;
    end if;
  end loop;
  select pg_get_functiondef('public.capture_audit()'::regprocedure) into definition;
  definition:=regexp_replace(definition,'\mbegin\M',
    'begin if exists(select 1 from public.operation_runtime where id=1 and transaction_id=txid_current() and (mode=''rollback'' or replay)) then if tg_op=''DELETE'' then return old; else return new; end if; end if;','i');
  execute definition;
  select pg_get_functiondef('public.revoke_changed_role_sessions()'::regprocedure) into definition;
  definition:=regexp_replace(definition,'\mbegin\M',
    'begin if exists(select 1 from public.operation_runtime where id=1 and transaction_id=txid_current() and (mode=''rollback'' or replay)) then return new; end if;','i');
  execute definition;
end $guards$;

do $journal_triggers$
declare t text;
begin
  foreach t in array array['profiles','bar_settings','employees','products','daily_sheets','sale_lines','stock_movements','debts','settlements',
    'payrolls','payroll_allocations','day_closures','manager_ledger','manager_inventories','stock_receipts','inventory_sessions',
    'inventory_lines','inventory_baselines','punishments','unpaid_absences','pay_periods','pay_reservations','debt_recoveries',
    'pay_adjustments','pay_adjustment_allocations','salary_payments','payslips','pay_corrections','stock_reversals','attendance_records','manager_daily_points'] loop
    execute format('create trigger operation_change after insert or update or delete on public.%I for each row execute function public.capture_operation_change()',t);
  end loop;
end $journal_triggers$;

create function public.undo_operation(p_id uuid,p_revision integer) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.operation_changes%rowtype;current_v jsonb;merged jsonb;changed jsonb;assignments text;
begin
  if public.operation_mode() is distinct from 'rollback' then raise exception 'Contexte de correction invalide.'; end if;
  for c in select * from public.operation_changes where operation_id=p_id and revision=p_revision order by sequence desc loop
    execute format('select to_jsonb(t) from public.%I t where to_jsonb(t) @> $1',c.table_name) into current_v using c.row_key;
    if c.old_value is null then
      if current_v is distinct from c.new_value then raise exception 'Une donnée liée a changé hors du journal. Actualisez et vérifiez les opérations liées avant la correction.'; end if;
      if c.table_name='payslips' then
        insert into public.operation_documents(operation_id,revision,original_id,original_row) values(p_id,p_revision,(current_v->>'id')::uuid,current_v) on conflict do nothing;
      end if;
      execute format('delete from public.%I t where to_jsonb(t) @> $1',c.table_name) using c.row_key;
    elsif c.new_value is null then
      if current_v is not null then raise exception 'Une donnée supprimée a été recréée. Actualisez avant la correction.'; end if;
      execute format('insert into public.%I select * from jsonb_populate_record(null::public.%I,$1)',c.table_name,c.table_name) using c.old_value;
    else
      select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) into changed from jsonb_each(c.new_value) where value is distinct from c.old_value->key;
      if current_v is null or not current_v @> changed then raise exception 'Une donnée liée a changé hors du journal. Actualisez avant la correction.'; end if;
      select coalesce(jsonb_object_agg(key,c.old_value->key),'{}'::jsonb),string_agg(format('%I=r.%I',key,key),',') into merged,assignments from jsonb_each(changed);
      if assignments is not null then
        execute format('update public.%I t set %s from jsonb_populate_record(null::public.%I,$1) r where to_jsonb(t) @> $2',c.table_name,assignments,c.table_name) using current_v||merged,c.row_key;
      end if;
    end if;
  end loop;
end $$;

alter function public.apply_command(uuid,jsonb) rename to apply_command_pre_021;
create function public.apply_command(p_id uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare actor public.profiles%rowtype;entry public.operation_records%rowtype;r public.operation_records%rowtype;
  action text:=p_command->>'type';payload jsonb:=p_command->'payload';reason_v text;before_v jsonb;replacement jsonb;
  result jsonb;cutoff timestamptz;target_time timestamptz;target_table text;target_id uuid;
begin
  if public.prepare_command_pre_021(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
  select * into strict actor from public.profiles where id=auth.uid();
  if action in ('operation.edit','operation.delete') then
    select * into entry from public.operation_records where id=(payload->>'id')::uuid for update;
    if not found or entry.deleted or not public.operation_is_editable(entry.command->>'type') then raise exception 'Opération introuvable, supprimée ou non modifiable.'; end if;
    if actor.role<>'admin' and (actor.role<>'manager' or entry.author<>actor.id or not public.operation_manager_allowed(entry.command->>'type')) then raise exception 'Votre rôle ne permet pas de corriger cette opération.'; end if;
    if actor.role='manager' and entry.command->>'type'='punishment.propose' and exists(select 1 from public.punishments where id=(entry.command#>>'{payload,id}')::uuid and status<>'proposed') then raise exception 'Cette punition a été traitée : sa correction est réservée à l’administrateur.'; end if;
    cutoff:=least(entry.created_at+interval '5 hours',entry.parent_deadline);
    if clock_timestamp()>=cutoff then raise exception 'Délai de 5 heures dépassé : modification et suppression verrouillées depuis le %. Le délai part de l’enregistrement initial.',to_char(cutoff at time zone 'Africa/Porto-Novo','DD/MM/YYYY HH24:MI:SS'); end if;
    if public.nat(payload,'version')<>entry.version then raise exception 'Cette opération a déjà changé. Actualisez avant de la corriger.'; end if;
    reason_v:=trim(coalesce(payload->>'reason',''));if length(reason_v) not between 5 and 500 then raise exception 'Indiquez un motif de correction de 5 à 500 caractères.'; end if;
    before_v:=entry.command;
    if action='operation.edit' then
      if jsonb_typeof(payload->'payload') is distinct from 'object' then raise exception 'Saisie corrigée invalide.'; end if;
      replacement:=jsonb_build_object('type',entry.command->>'type','payload',payload->'payload');
      if replacement#>'{payload,id}' is distinct from entry.command#>'{payload,id}' then raise exception 'L’identité d’une opération ne peut pas être modifiée.'; end if;
    end if;
    insert into public.operation_runtime values(1,txid_current(),null,null,actor.id,clock_timestamp(),'rollback',true,0)
      on conflict(id) do update set transaction_id=excluded.transaction_id,mode='rollback',replay=true,operation_id=null,actor=excluded.actor,effective_at=excluded.effective_at,uuid_counter=0;
    -- Reverse subsequent writes in dependency order, then re-evaluate every
    -- accepted command with its own author, original time and stable IDs.
    for r in select * from public.operation_records where position>=entry.position and not deleted order by position desc loop
      perform public.undo_operation(r.id,r.version);
    end loop;
    update public.operation_records set command=coalesce(replacement,command),version=version+1,deleted=action='operation.delete' where id=entry.id;
    if action='operation.delete' and entry.command->>'type'='punishment.propose' then
      -- Approval/cancellation are lifecycle steps of this same sanction. The
      -- dependent payroll is still replayed and validated in the usual way.
      update public.operation_records set deleted=true,version=version+1 where position>entry.position and not deleted
        and command->>'type' in ('punishment.validate','punishment.cancel') and command#>'{payload,id}'=entry.command#>'{payload,id}';
    end if;
    for r in select * from public.operation_records where position>=entry.position and not deleted order by position loop
      if r.id<>entry.id then update public.operation_records set version=version+1 where id=r.id returning * into r; end if;
      update public.operation_runtime set operation_id=r.id,revision=r.version,actor=r.author,effective_at=r.created_at,mode='capture',replay=true,uuid_counter=0 where id=1;
      begin
        perform public.apply_command_pre_021(r.id,r.command);
      exception when others then
        raise exception 'Correction impossible : une opération liée (%) doit être vérifiée. %',public.operation_label(r.command->>'type'),sqlerrm;
      end;
    end loop;
    delete from public.operation_runtime where id=1;
    insert into public.operation_revisions(operation_id,version,author,reason,before_command,after_command)
      values(entry.id,entry.version+1,actor.id,reason_v,before_v,replacement);
    insert into public.audit_log(actor,user_id,action,detail,old_value,new_value)
      values(actor.name,actor.id,action,reason_v,before_v,replacement);
    return public.finish_command_pre_021(p_id,p_command);
  end if;

  -- Older reversal endpoints must obey the same deadline; retaining an old
  -- client never grants an administrator an exception to the five-hour rule.
  if action in ('sheet.reverse','manager.reverse','stock.receipt.reverse','inventory.reverse','punishment.cancel','attendance.correct','payroll.correct','day.products') then
    target_table:=case action when 'sheet.reverse' then 'daily_sheets' when 'manager.reverse' then 'manager_ledger'
      when 'stock.receipt.reverse' then 'stock_receipts' when 'inventory.reverse' then 'inventory_sessions'
      when 'punishment.cancel' then 'punishments' when 'attendance.correct' then 'attendance_records'
      when 'payroll.correct' then 'pay_periods' else 'day_closures' end;
    if action='day.products' then select closed_at into target_time from public.day_closures where date=public.valid_date(payload->>'date');
    elsif action='attendance.correct' and payload ? 'employeeId' then select created_at into target_time from public.attendance_records where employee_id=(payload->>'employeeId')::uuid and date=public.valid_date(payload->>'date');
    elsif action='payroll.correct' then select closed_at into target_time from public.pay_periods where id=(payload->>'id')::uuid;
    else execute format('select created_at from public.%I where id=$1',target_table) into target_time using (payload->>'id')::uuid;
    end if;
    if target_time is not null and clock_timestamp()>=target_time+interval '5 hours' then raise exception 'Délai de 5 heures dépassé : modification et suppression verrouillées. Le délai part de l’enregistrement initial.'; end if;
  end if;
  insert into public.operation_records(id,author,command,parent_deadline) values(p_id,actor.id,p_command,
    case when action in ('payroll.correct','day.products') then target_time+interval '5 hours' end) returning * into entry;
  insert into public.operation_runtime values(1,txid_current(),entry.id,1,actor.id,entry.created_at,'capture',false,0)
    on conflict(id) do update set transaction_id=excluded.transaction_id,operation_id=excluded.operation_id,revision=1,actor=excluded.actor,effective_at=excluded.effective_at,mode='capture',replay=false,uuid_counter=0;
  result:=public.apply_command_pre_021(p_id,p_command);
  delete from public.operation_runtime where id=1;
  return result;
end $$;

alter function public.get_snapshot() rename to get_snapshot_pre_021;
create function public.get_snapshot() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;admin_v boolean;
begin
  result:=public.get_snapshot_pre_021();admin_v:=result#>>'{profile,role}'='admin';
  result:=jsonb_set(result,'{data,correctionVersion}','1'::jsonb);
  result:=jsonb_set(result,'{data,payslipArchives}',case when admin_v then coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'number',r->>'number','periodId',r->>'period_id',
    'reason','Avant correction · '||(r->>'reason'),'createdAt',r->'created_at','snapshot',r->'snapshot','archived',true) order by d.archived_at,d.id)
    from public.operation_documents d cross join lateral (select d.original_row r) original),'[]'::jsonb) else '[]'::jsonb end);
  result:=jsonb_set(result,'{data,operations}',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'author',r.author,'command',r.command,'createdAt',r.created_at,'expiresAt',least(r.created_at+interval '5 hours',r.parent_deadline),'version',r.version,'deleted',r.deleted,
    'revisions',coalesce((select jsonb_agg(jsonb_build_object('version',v.version,'author',v.author,'changedAt',v.changed_at,'reason',v.reason,'before',v.before_command,'after',v.after_command) order by v.version) from public.operation_revisions v where v.operation_id=r.id),'[]'::jsonb)) order by r.position desc)
    from public.operation_records r where public.operation_is_editable(r.command->>'type') and (admin_v or r.author=auth.uid() and public.operation_manager_allowed(r.command->>'type'))),'[]'::jsonb));
  return result;
end $$;

do $permissions$
declare r record;
begin
  for r in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
    and (p.proname like 'operation_%' or p.proname in ('capture_operation_change','undo_operation','prepare_command','prepare_command_pre_021','finish_command','finish_command_pre_021')
      or p.proname like 'apply_command%' or p.proname like 'get_snapshot%'
      or p.proname in ('make_payslip','settle_pay_reservations','forbid_mutation','guard_validated_sheet','guard_daily_product_report','guard_attendance_change','guard_approved_employee_record','guard_pay_period','guard_punishment','classify_manager_ledger_family','capture_audit')) loop
    execute format('revoke all on function %s from public,anon,authenticated',r.signature);
  end loop;
end $permissions$;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot() to authenticated;
notify pgrst,'reload schema';
commit;
