-- Record repeated product takes during the day, then reconcile one daily total
-- per server at the Point de la journee. Cash, expenses, credits and shortage
-- are saved only during that daily point. Existing records remain intact.
begin;
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regprocedure('public.priced_amount(bigint,bigint,integer)') is null
     or to_regprocedure('public.apply_command(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null then
    raise exception 'Installez les migrations 001 a 017 avant le point de la journee.';
  end if;
end $prerequisites$;

-- One employee may collect merchandise several times in a day. Each take is
-- still a separate immutable daily_sheets row with its own manager ledger line.
drop index if exists public.one_active_sheet_per_employee_date;
alter table public.daily_sheets add column if not exists collection_status text not null default 'recorded'
  check(collection_status in ('pending','recorded'));
alter table public.daily_sheets add column if not exists collection_sheet_id uuid references public.daily_sheets(id) on delete restrict;
create index if not exists sheets_collection_idx on public.daily_sheets(collection_sheet_id);
create unique index if not exists manager_sheet_collection_unique on public.manager_ledger(sheet_id) where kind='collection';
alter table public.manager_ledger drop constraint if exists manager_ledger_kind_check;
alter table public.manager_ledger add constraint manager_ledger_kind_check
  check(kind in ('entrust','sales','collection','deposit','repayment','reversal'));

create or replace function public.guard_validated_sheet() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
  if old.status='validated' and new.status='validated'
     and old.collection_status='pending' and new.collection_status='recorded'
     and current_setting('comptoir.action',true)='day.close'
      and new.collection_sheet_id is not null
      and (to_jsonb(old)-array['cash','momo','expense','expense_note','credit','client','client_credits','shortage','collection_status','collection_sheet_id'])
        is not distinct from
          (to_jsonb(new)-array['cash','momo','expense','expense_note','credit','client','client_credits','shortage','collection_status','collection_sheet_id']) then
    return new;
  end if;
   if old.collection_sheet_id is not null then raise exception 'Le point de cette prise est déjà enregistré : une régularisation est nécessaire.'; end if;
   if old.status<>'validated' or new.status<>'reversed' or length(trim(coalesce(new.reversal_reason,'')))<5
     or (to_jsonb(old)-'status'-'reversal_reason') is distinct from (to_jsonb(new)-'status'-'reversal_reason') then
    raise exception 'Fiche validée : seule une prise enregistrée ou une annulation motivée est autorisée.';
  end if;
  return new;
end $$;
revoke all on function public.guard_validated_sheet() from public,anon,authenticated;

-- An empty daily product report can be completed once after the financial point.
-- Neither the closed date nor the financial records can be edited this way.
create or replace function public.guard_daily_product_report() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
 if tg_op='UPDATE' and current_setting('comptoir.action',true)='day.products'
    and jsonb_array_length(old.product_totals)=0 and jsonb_array_length(new.product_totals)>0
    and (to_jsonb(old)-'product_totals') is not distinct from (to_jsonb(new)-'product_totals') then return new; end if;
 raise exception 'Écriture validée : modification ou suppression interdite.';
end $$;
revoke all on function public.guard_daily_product_report() from public,anon,authenticated;
drop trigger if exists immutable_entry on public.day_closures;
create trigger immutable_entry before update or delete on public.day_closures for each row execute function public.guard_daily_product_report();

-- Deposits and value counts remain available after the financial point, which
-- is when the manager has actually received the money to deposit.
do $after_point_operations$
declare original text;corrected text;
begin
 select pg_get_functiondef('public.apply_command_v3(uuid,jsonb)'::regprocedure) into original;
 corrected:=replace(original,
  'if exists(select 1 from public.day_closures where date=day) then raise exception ''Journée déjà clôturée.''; end if;',
  'if action not in (''manager.deposit'',''manager.inventory'') and exists(select 1 from public.day_closures where date=day) then raise exception ''Journée déjà clôturée.''; end if;');
 if corrected is distinct from original then execute corrected; end if;
end $after_point_operations$;
revoke all on function public.apply_command_v3(uuid,jsonb) from public,anon,authenticated;

-- Add a receipt tag to queued commands through the same idempotent server path.
do $wrap_command$
begin
 if to_regprocedure('public.apply_command_pre_018(uuid,jsonb)') is null then
   alter function public.apply_command(uuid,jsonb) rename to apply_command_pre_018;
 end if;
end $wrap_command$;
revoke all on function public.apply_command_pre_018(uuid,jsonb) from public,anon,authenticated;
create or replace function public.apply_command(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
 action text:=p_command->>'type';p jsonb:=p_command->'payload';actor public.profiles%rowtype;
  target uuid;employee public.employees%rowtype;day date;amount_v bigint;balance record;manager_id_v uuid;
 row_v jsonb;employee_id_v uuid;cash_v bigint;momo_v bigint;expense_v bigint;credit_v bigint;shortage_v bigint;
 expense_note_v text;credits_v jsonb;client_note_v text;client_v jsonb;client_line jsonb;rep public.daily_sheets%rowtype;
  report jsonb:='[]'::jsonb;note_v text;missing_count bigint;
begin
  if action in ('sheet.issue','day.close','day.products') then
    if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
    select * into strict actor from public.profiles where id=auth.uid();
    if actor.role not in ('admin','manager') then raise exception 'Action réservée au gérant ou à l’administrateur.'; end if;
  end if;
  if action='day.products' then
    day:=public.valid_date(p->>'date');
    if not exists(select 1 from public.day_closures where date=day) then raise exception 'Enregistrez le point de la journée avant de compléter le rapport produits.'; end if;
    if exists(select 1 from public.day_closures where date=day and jsonb_array_length(product_totals)>0) then raise exception 'Le rapport produits de cette journée est déjà enregistré.'; end if;
    if actor.role<>'admin' and not exists(select 1 from public.daily_sheets where date=day and status='validated' and manager_id=actor.id) then raise exception 'Cette journée appartient à un autre compte gérant.'; end if;
    report:=public.prepare_daily_product_totals(day,p->'productTotals');
    if jsonb_array_length(report)=0 then raise exception 'Indiquez les quantités vendues.'; end if;
    update public.day_closures set product_totals=report where date=day;
    return public.finish_command(p_id,p_command);
  end if;
  if action='sheet.issue' then
   target:=(p->>'id')::uuid;day:=public.valid_date(p->>'date');employee_id_v:=(p->>'employeeId')::uuid;amount_v:=public.nat(p,'merchandiseValue');
   if amount_v<=0 then raise exception 'Indiquez le montant total des produits pris.'; end if;
   select * into employee from public.employees where id=employee_id_v;
   if not found or employee.hired_on>day or (employee.departed_on is not null and employee.departed_on<day) then raise exception 'Serveuse non active à cette date.'; end if;
   if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
    if exists(select 1 from public.daily_sheets where employee_id=employee.id and date=day and status='validated' and collection_status='recorded' and manager_id=actor.id) then
     raise exception 'Le point de cette serveuse est déjà enregistré pour la journée.';
   end if;
   select * into balance from public.manager_balances(actor.id);
   if balance.merchandise<amount_v then raise exception 'Le montant dépasse la marchandise encore disponible au comptoir.'; end if;
   insert into public.daily_sheets(id,date,employee_id,cash,momo,expense,expense_note,deposit,credit,client,note,shortage,created_by,shortage_basis,entry_mode,merchandise_value,manager_id,client_credits,collection_status)
   values(target,day,employee.id,0,0,0,'',0,0,'','',0,actor.id,'amount','amount',amount_v,actor.id,'[]','pending');
   insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,sheet_id,created_by)
   values(actor.id,day,'sales',-amount_v,0,0,0,'Produits pris · '||employee.name,target,actor.id);
   return public.finish_command(p_id,p_command);
 end if;

  if action='day.close' then
    if jsonb_typeof(coalesce(p->'collections','[]'::jsonb)) is distinct from 'array' or jsonb_array_length(coalesce(p->'collections','[]'::jsonb))>100 then raise exception 'Liste du point de la journée invalide.'; end if;
    if (select count(distinct (x.value->>'employeeId',coalesce(x.value->>'managerId',actor.id::text))) from jsonb_array_elements(coalesce(p->'collections','[]'::jsonb)) as x(value))<>jsonb_array_length(coalesce(p->'collections','[]'::jsonb)) then raise exception 'Une serveuse apparaît plusieurs fois pour le même gérant dans le point de la journée.'; end if;
    day:=public.valid_date(p->>'date');
    if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
    for row_v in select value from jsonb_array_elements(coalesce(p->'collections','[]'::jsonb)) loop
      employee_id_v:=(row_v->>'employeeId')::uuid;
      manager_id_v:=coalesce((row_v->>'managerId')::uuid,actor.id);
      if actor.role<>'admin' and manager_id_v<>actor.id then raise exception 'Ce point appartient à un autre compte gérant.'; end if;
      select * into rep from public.daily_sheets where employee_id=employee_id_v and date=day and status='validated' and collection_status='pending'
        and manager_id=manager_id_v order by created_at,id limit 1 for update;
      if not found then raise exception 'Aucune prise de marchandise en attente pour cette serveuse.'; end if;
      select coalesce(sum(merchandise_value),0) into amount_v from public.daily_sheets where employee_id=employee_id_v and date=day and status='validated' and collection_status='pending' and manager_id=manager_id_v;
     cash_v:=public.nat(row_v,'cash');momo_v:=public.nat(row_v,'momo');expense_v:=public.nat(row_v,'expense');
     expense_note_v:=trim(coalesce(row_v->>'expenseNote',''));
     if expense_v>0 and length(expense_note_v)<3 then raise exception 'Justifiez les dépenses de %.',(select name from public.employees where id=employee_id_v); end if;
     credits_v:=coalesce(row_v->'clientCredits','[]'::jsonb);
     if jsonb_typeof(credits_v) is distinct from 'array' or jsonb_array_length(credits_v)>20 then raise exception 'Liste des crédits clients invalide.'; end if;
     credit_v:=0;client_v:='[]'::jsonb;client_note_v:='';
     for client_line in select value from jsonb_array_elements(credits_v) loop
       declare client_amount bigint;client_name text;client_contact text;
       begin
         client_amount:=public.nat(client_line,'amount');client_name:=trim(coalesce(client_line->>'client',''));client_contact:=trim(coalesce(client_line->>'contact',''));
         if client_amount<=0 or length(client_name)<2 or length(client_name)>150 or length(client_contact)>80 then raise exception 'Identifiez chaque client et le montant dû.'; end if;
          credit_v:=credit_v+client_amount;
          if credit_v>1000000000 then raise exception 'Le total des crédits est trop élevé.'; end if;
         client_v:=client_v||jsonb_build_array(jsonb_build_object('client',client_name,'contact',client_contact,'amount',client_amount));
         client_note_v:=concat_ws(' ; ',nullif(client_note_v,''),client_name||case when client_contact<>'' then ' · '||client_contact else '' end);
       end;
     end loop;
     if credit_v>0 then
       if not (select credit_allowed from public.bar_settings where id=1) then raise exception 'Les ventes à crédit sont désactivées.'; end if;
       perform public.check_debt_limit(employee_id_v,credit_v,'credit');
     end if;
     shortage_v:=amount_v-cash_v-momo_v-expense_v-credit_v;
     if shortage_v<0 then raise exception 'Le total rapporté et justifié dépasse les produits pris par cette serveuse.'; end if;
     update public.daily_sheets set
       cash=case when id=rep.id then cash_v else 0 end,
       momo=case when id=rep.id then momo_v else 0 end,
       expense=case when id=rep.id then expense_v else 0 end,
       expense_note=case when id=rep.id then expense_note_v else '' end,
       credit=case when id=rep.id then credit_v else 0 end,
       client=case when id=rep.id then client_note_v else '' end,
       client_credits=case when id=rep.id then client_v else '[]'::jsonb end,
       shortage=case when id=rep.id then shortage_v else 0 end,
        collection_status='recorded',collection_sheet_id=rep.id
      where employee_id=employee_id_v and date=day and status='validated' and collection_status='pending' and manager_id=manager_id_v;
      if shortage_v>0 then insert into public.debts(employee_id,date,kind,amount,balance,note,sheet_id) values(employee_id_v,day,'shortage',shortage_v,shortage_v,'Manquant de la fiche du '||day,rep.id); end if;
     for client_line in select value from jsonb_array_elements(client_v) loop
        insert into public.debts(employee_id,date,kind,amount,balance,note,sheet_id) values(employee_id_v,day,'credit',(client_line->>'amount')::bigint,(client_line->>'amount')::bigint,(client_line->>'client')||case when coalesce(client_line->>'contact','')<>'' then ' · '||(client_line->>'contact') else '' end,rep.id);
     end loop;
     insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,sheet_id,created_by)
       values(rep.manager_id,day,'collection',0,cash_v,momo_v,shortage_v+credit_v,'Point de la journée · '||(select name from public.employees where id=employee_id_v),rep.id,actor.id);
   end loop;
   if exists(select 1 from public.daily_sheets where date=day and status='validated' and collection_status='pending' and (actor.role='admin' or manager_id=actor.id)) then
     raise exception 'Renseignez le point de chaque serveuse avant de clôturer la journée.';
   end if;
    -- A manager may save their own point while another account is still working.
    if exists(select 1 from public.daily_sheets where date=day and status='validated' and collection_status='pending') then
      if p ? 'productTotals' then raise exception 'Attendez les points des autres gérants avant de valider le rapport produits.'; end if;
      return public.finish_command(p_id,p_command);
    end if;
    if not exists(select 1 from public.daily_sheets where date=day and status='validated') then raise exception 'Aucune fiche à clôturer.'; end if;
    -- Financial amounts for repeated takes live once on their common point row.
    if exists(
      select 1 from public.daily_sheets s where s.date=day and s.status='validated'
      group by coalesce(s.collection_sheet_id,s.id)
      having sum(s.cash+s.momo+s.expense+s.credit+s.shortage)<>sum(case when s.entry_mode='amount' then s.merchandise_value else
        coalesce((select sum(case when s.shortage_basis='received' then public.priced_amount(l.received,l.price,l.price_quantity) else coalesce(l.sale_amount,public.priced_amount(l.sold,l.price,l.price_quantity)) end) from public.sale_lines l where l.sheet_id=s.id),0) end)
    ) then raise exception 'Un écart reste à expliquer.'; end if;
    note_v:=trim(coalesce(p->>'note',''));
    select count(*) into missing_count from public.employees e where e.hired_on<=day and (e.departed_on is null or e.departed_on>day)
      and e.rest_day<>extract(dow from day) and not exists(select 1 from public.daily_sheets s where s.employee_id=e.id and s.date=day and s.status='validated');
    if missing_count>0 and length(note_v)<5 then raise exception 'Expliquez les absences dans le rappel avant de clôturer.'; end if;
    if p ? 'productTotals' then report:=public.prepare_daily_product_totals(day,p->'productTotals'); end if;
    insert into public.day_closures(date,note,product_totals) values(day,note_v,report);
    return public.finish_command(p_id,p_command);
 end if;
 return public.apply_command_pre_018(p_id,p_command);
end $$;
revoke all on function public.apply_command(uuid,jsonb) from public,anon;
grant execute on function public.apply_command(uuid,jsonb) to authenticated;

-- Expose the collection status, plus the feature flag, without changing access
-- to financial history or the existing role-based redaction rules.
do $wrap_snapshot$
begin
 if to_regprocedure('public.get_snapshot_pre_018()') is null then
   alter function public.get_snapshot() rename to get_snapshot_pre_018;
 end if;
end $wrap_snapshot$;
revoke all on function public.get_snapshot_pre_018() from public,anon,authenticated;
create or replace function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;item jsonb;rows jsonb:='[]'::jsonb;
begin
  result:=public.get_snapshot_pre_018();
  for item in select value from jsonb_array_elements(result#>'{data,sheets}') loop
    item:=item||(select jsonb_build_object('collectionStatus',collection_status,'collectionSheetId',collection_sheet_id) from public.daily_sheets where id=(item->>'id')::uuid);
    rows:=rows||jsonb_build_array(item);
  end loop;
  result:=jsonb_set(result,'{data,sheets}',rows);
  result:=jsonb_set(result,'{data,dailyCollectionVersion}','1'::jsonb);
  return result;
end $$;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.get_snapshot() to authenticated;

notify pgrst,'reload schema';
select 'Mise a jour SQL 018 point de la journee terminee' as resultat,
 public.priced_amount(3,1000,3)=1000 as tarif_trois_bouteilles_ok,
 public.priced_amount(6,1000,3)=2000 as tarif_six_bouteilles_ok;
commit;
