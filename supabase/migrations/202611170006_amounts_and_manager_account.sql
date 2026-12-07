-- Amount-only daily entry and manager custody. Apply after 001..005; no historical rewrite.
begin;
select pg_advisory_xact_lock(763412001);

alter table public.products add column stock_unit text not null default 'bottle' check(stock_unit in ('case','bottle'));
alter table public.daily_sheets add column entry_mode text not null default 'products' check(entry_mode in ('products','amount'));
alter table public.daily_sheets add column merchandise_value bigint check(merchandise_value between 1 and 1000000000);
alter table public.daily_sheets add column imported_value bigint check(imported_value between 0 and merchandise_value);
alter table public.daily_sheets add column manager_id uuid references public.profiles(id) on delete restrict;
alter table public.daily_sheets add column client_credits jsonb not null default '[]'::jsonb check(jsonb_typeof(client_credits)='array');
alter table public.daily_sheets add constraint amount_sheet_required check(entry_mode<>'amount' or (merchandise_value is not null and manager_id is not null and deposit=0));
alter table public.daily_sheets drop constraint daily_sheets_shortage_basis_check;
alter table public.daily_sheets add constraint daily_sheets_shortage_basis_check check(shortage_basis in ('sold','received','amount'));
create index sheets_manager_date_idx on public.daily_sheets(manager_id,date);

create table public.manager_ledger (
  id uuid primary key default gen_random_uuid(), manager_id uuid not null references public.profiles(id) on delete restrict,
  date date not null, kind text not null check(kind in ('entrust','sales','deposit','repayment','reversal')),
  merchandise_delta bigint not null, cash_delta bigint not null, momo_delta bigint not null, employee_debt bigint not null default 0,
  note text not null, sheet_id uuid references public.daily_sheets(id) on delete restrict,
  reversal_of uuid unique references public.manager_ledger(id) on delete restrict,
  lines jsonb not null default '[]'::jsonb check(jsonb_typeof(lines)='array'),
  created_by uuid not null references public.profiles(id) on delete restrict, created_at timestamptz not null default now()
);
create unique index manager_sheet_sale_unique on public.manager_ledger(sheet_id) where kind='sales';
create index manager_ledger_account_date_idx on public.manager_ledger(manager_id,date,created_at);
create index manager_ledger_creator_idx on public.manager_ledger(created_by);
create table public.manager_inventories (
  id uuid primary key default gen_random_uuid(), manager_id uuid not null references public.profiles(id) on delete restrict,
  date date not null, expected bigint not null check(expected>=0), actual bigint not null check(actual>=0),
  gap bigint not null check(gap=actual-expected), note text not null, created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now()
);
create index manager_inventories_manager_idx on public.manager_inventories(manager_id,date);
create index manager_inventories_creator_idx on public.manager_inventories(created_by);
alter table public.manager_ledger enable row level security;
alter table public.manager_inventories enable row level security;
revoke all on public.manager_ledger,public.manager_inventories from anon,authenticated;
create trigger audit_change after insert on public.manager_ledger for each row execute function public.capture_audit();
create trigger audit_change after insert on public.manager_inventories for each row execute function public.capture_audit();
create trigger immutable_entry before update or delete on public.manager_ledger for each row execute function public.forbid_mutation();
create trigger immutable_entry before update or delete on public.manager_inventories for each row execute function public.forbid_mutation();

create function public.manager_balances(p_manager uuid) returns table(merchandise bigint,cash bigint,momo bigint)
language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce(sum(merchandise_delta),0)::bigint,coalesce(sum(cash_delta),0)::bigint,coalesce(sum(momo_delta),0)::bigint
 from public.manager_ledger where manager_id=p_manager
$$;
revoke all on function public.manager_balances(uuid) from public,anon,authenticated;

alter function public.apply_command(uuid,jsonb) rename to apply_command_legacy_v2;
revoke all on function public.apply_command_legacy_v2(uuid,jsonb) from public,anon,authenticated;
create function public.apply_command(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
<<amount_command>>
declare
 actor public.profiles%rowtype; settings public.bar_settings%rowtype; previous public.command_receipts%rowtype;
 action text:=p_command->>'type'; p jsonb:=p_command->'payload'; mid uuid; target uuid; day date; note text;
 product public.products%rowtype; emp public.employees%rowtype; sheet public.daily_sheets%rowtype; debt public.debts%rowtype; entry public.manager_ledger%rowtype;
 balance record; line jsonb; clients jsonb:='[]'; lines jsonb:='[]'; client_total bigint:=0; client_note text:='';
  taken bigint; cash_value bigint; momo_value bigint; expense_value bigint; missing bigint; imported bigint; quantity bigint; stock_quantity bigint; price_value bigint; entrusted_total bigint:=0; paid bigint;
begin
 perform pg_advisory_xact_lock(763412001);
 perform public.require_secure_session(true);
 select * into strict actor from public.profiles where id=auth.uid();
 if p_id is null or jsonb_typeof(p) is distinct from 'object' or pg_column_size(p_command)>65536 then raise exception 'Commande invalide ou trop volumineuse.'; end if;
 select * into previous from public.command_receipts where id=p_id;
 if found then
   if previous.user_id<>actor.id or previous.command<>p_command then raise exception 'Identifiant de commande déjà utilisé.'; end if;
   return jsonb_build_object('ok',true,'replayed',true);
 end if;
 if action in ('product.create','stock.supply','stock.inventory','manager.entrust','manager.reverse') and actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.'; end if;
 select * into strict settings from public.bar_settings where id=1;
 perform set_config('comptoir.action',action,true);
 note:=trim(coalesce(p->>'note',''));

 if action='sheet.create' then
   if p->>'mode' is distinct from 'amount' then raise exception 'Cette fiche provient d’une ancienne version. Ressaisissez les montants avec la nouvelle fiche.'; end if;
   target:=(p->>'id')::uuid; day:=public.valid_date(p->>'date');
   mid:=case when actor.role='manager' then actor.id else (p->>'managerId')::uuid end;
   if not exists(select 1 from public.profiles where id=mid and role='manager') then raise exception 'Sélectionnez un compte gérant actif.'; end if;
   select * into emp from public.employees where id=(p->>'employeeId')::uuid;
   if not found or emp.status<>'active' or emp.hired_on>day then raise exception 'Serveuse non active à cette date.'; end if;
    if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
    if exists(select 1 from public.daily_sheets where employee_id=emp.id and date=day and status='validated') then raise exception 'Une fiche existe déjà pour cette serveuse et cette date.'; end if;
   taken:=public.nat(p,'merchandiseValue'); cash_value:=public.nat(p,'cash'); momo_value:=public.nat(p,'momo'); expense_value:=public.nat(p,'expense');
   if taken=0 then raise exception 'Indiquez le montant de marchandise prise.'; end if;
   if coalesce(p->>'importedValue','')<>'' then imported:=public.nat(p,'importedValue'); if imported>taken then raise exception 'La part importée dépasse la marchandise prise.'; end if; end if;
   if public.nat(p,'deposit')<>0 then raise exception 'Les dépôts sont enregistrés dans le compte du gérant.'; end if;
   if jsonb_typeof(p->'clientCredits') is distinct from 'array' or jsonb_array_length(p->'clientCredits')>20 then raise exception 'Liste des clients à crédit invalide.'; end if;
    for line in select j.value from jsonb_array_elements(p->'clientCredits') as j(value) loop
     paid:=public.nat(line,'amount');
     if paid=0 or length(trim(coalesce(line->>'client','')))<2 or length(line->>'client')>150 or length(coalesce(line->>'contact',''))>80 then raise exception 'Identifiez chaque client et son montant dû.'; end if;
     client_total:=client_total+paid;
     if client_total>1000000000 then raise exception 'Le total des crédits est trop élevé.'; end if;
     clients:=clients||jsonb_build_array(jsonb_build_object('client',trim(line->>'client'),'contact',trim(coalesce(line->>'contact','')),'amount',paid));
     client_note:=concat_ws(' ; ',nullif(client_note,''),trim(line->>'client')||' · '||coalesce(line->>'contact',''));
   end loop;
   missing:=taken-cash_value-momo_value-expense_value-client_total;
    if missing<0 then raise exception 'Le total remis et justifié dépasse la marchandise prise.'; end if;
    if expense_value>0 and length(trim(coalesce(p->>'expenseNote','')))<3 then raise exception 'Justifiez les dépenses.'; end if;
   if client_total>0 then
     if not settings.credit_allowed then raise exception 'Les ventes à crédit sont désactivées.'; end if;
     perform public.check_debt_limit(emp.id,client_total,'credit');
   end if;
   select * into balance from public.manager_balances(mid);
   if balance.merchandise<taken then raise exception 'Le montant dépasse la marchandise encore disponible au comptoir.'; end if;
   insert into public.daily_sheets(id,date,employee_id,cash,momo,expense,expense_note,deposit,credit,client,note,shortage,created_by,shortage_basis,entry_mode,merchandise_value,imported_value,manager_id,client_credits)
   values(target,day,emp.id,cash_value,momo_value,expense_value,trim(coalesce(p->>'expenseNote','')),0,client_total,client_note,note,missing,actor.id,'amount','amount',taken,imported,mid,clients);
   insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,sheet_id,created_by)
   values(mid,day,'sales',-taken,cash_value,momo_value,missing+client_total,'Fiche de '||emp.name,target,actor.id);
   if missing>0 then insert into public.debts(employee_id,date,kind,amount,balance,note,sheet_id) values(emp.id,day,'shortage',missing,missing,'Manquant de la fiche du '||day,target); end if;
    for line in select j.value from jsonb_array_elements(clients) as j(value) loop
      insert into public.debts(employee_id,date,kind,amount,balance,note,sheet_id) values(emp.id,day,'credit',(line->>'amount')::bigint,(line->>'amount')::bigint,(line->>'client')||' · '||coalesce(line->>'contact',''),target);
   end loop;
  elsif action='manager.entrust' then
    target:=(p->>'id')::uuid;mid:=(p->>'managerId')::uuid;day:=public.valid_date(p->>'date');
    if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
   if not exists(select 1 from public.profiles where id=mid and role='manager') then raise exception 'Sélectionnez un compte gérant actif.'; end if;
   if length(note)<3 or jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') not between 1 and 100 then raise exception 'Produits et référence de remise obligatoires.'; end if;
   if (select count(distinct item->>'productId') from jsonb_array_elements(p->'lines') item)<>jsonb_array_length(p->'lines') then raise exception 'Un produit apparaît plusieurs fois.'; end if;
    for line in select j.value from jsonb_array_elements(p->'lines') as j(value) loop
     select * into product from public.products where id=(line->>'productId')::uuid for update;
     if not found then raise exception 'Produit introuvable.'; end if;
     quantity:=public.nat(line,'quantity',100000); if quantity=0 then raise exception 'Quantité supérieure à zéro requise.'; end if;
     stock_quantity:=quantity*case when product.stock_unit='case' then 1 else product.pack end;
     price_value:=product.price*case when product.stock_unit='case' then 1 else product.pack end;
     if stock_quantity>product.stock then raise exception 'Stock insuffisant : %.',product.name; end if;
      entrusted_total:=entrusted_total+quantity*price_value; if entrusted_total>1000000000 then raise exception 'Valeur confiée trop élevée.'; end if;
     update public.products set stock=stock-stock_quantity where id=product.id;
     insert into public.stock_movements(date,product_id,quantity,type,note) values(day,product.id,-stock_quantity,'issue','Confié au gérant · '||note);
     lines:=lines||jsonb_build_array(jsonb_build_object('productId',product.id,'quantity',quantity,'price',price_value,'stockUnit','case'));
   end loop;
    insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,note,lines,created_by) values(target,mid,day,'entrust',entrusted_total,0,0,note,lines,actor.id);
  elsif action='manager.deposit' then
    target:=(p->>'id')::uuid;mid:=case when actor.role='manager' then actor.id else (p->>'managerId')::uuid end;day:=public.valid_date(p->>'date');paid:=public.nat(p,'amount');
    if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
   if paid=0 or length(note)<3 or coalesce(p->>'method','') not in ('cash','momo') then raise exception 'Montant, mode et référence de dépôt obligatoires.'; end if;
   if not exists(select 1 from public.profiles where id=mid and role='manager') then raise exception 'Compte gérant introuvable.'; end if;
   select * into balance from public.manager_balances(mid);
   if paid>(case when p->>'method'='cash' then balance.cash else balance.momo end) then raise exception 'Le dépôt dépasse les fonds enregistrés pour ce mode de paiement.'; end if;
   insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,note,created_by) values(target,mid,day,'deposit',0,case when p->>'method'='cash' then -paid else 0 end,case when p->>'method'='momo' then -paid else 0 end,note,actor.id);
  elsif action='manager.inventory' then
    target:=(p->>'id')::uuid;mid:=case when actor.role='manager' then actor.id else (p->>'managerId')::uuid end;day:=public.valid_date(p->>'date');paid:=public.nat(p,'actual');
    if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
   if length(note)<3 or not exists(select 1 from public.profiles where id=mid and role='manager') then raise exception 'Compte et motif de comptage obligatoires.'; end if;
   select * into balance from public.manager_balances(mid);
   insert into public.manager_inventories(id,manager_id,date,expected,actual,gap,note,created_by) values(target,mid,day,balance.merchandise,paid,paid-balance.merchandise,note,actor.id);
 elsif action='manager.reverse' then
   select * into entry from public.manager_ledger where id=(p->>'id')::uuid;
   note:=trim(coalesce(p->>'reason',''));
    if not found or entry.kind not in ('entrust','deposit') or length(note)<5 then raise exception 'Opération ou motif d’annulation invalide.'; end if;
    if exists(select 1 from public.manager_ledger where reversal_of=entry.id) then raise exception 'Opération déjà annulée.'; end if;
    if exists(select 1 from public.day_closures where date=entry.date) then raise exception 'La journée de cette opération est clôturée.'; end if;
   select * into balance from public.manager_balances(entry.manager_id);
   if balance.merchandise<entry.merchandise_delta then raise exception 'Marchandise déjà consommée : régularisation nécessaire.'; end if;
   if entry.kind='entrust' then
      for line in select j.value from jsonb_array_elements(entry.lines) as j(value) loop
       select * into strict product from public.products where id=(line->>'productId')::uuid for update;
       quantity:=(line->>'quantity')::bigint*case when product.stock_unit='case' then 1 else product.pack end;
       update public.products set stock=stock+quantity where id=product.id;
       insert into public.stock_movements(date,product_id,quantity,type,note) values(public.local_day(),product.id,quantity,'reversal',note);
     end loop;
   end if;
   insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,note,reversal_of,created_by) values(entry.manager_id,public.local_day(),'reversal',-entry.merchandise_delta,-entry.cash_delta,-entry.momo_delta,note,entry.id,actor.id);
 elsif action='sheet.reverse' then
   select * into sheet from public.daily_sheets where id=(p->>'id')::uuid;
    if sheet.entry_mode is distinct from 'amount' then return public.apply_command_legacy_v2(p_id,p_command); end if;
    if actor.role='manager' and sheet.manager_id<>actor.id then raise exception 'Cette fiche appartient à un autre compte gérant.'; end if;
   note:=trim(coalesce(p->>'reason',''));
   if sheet.status<>'validated' or length(note)<5 then raise exception 'Fiche annulée ou motif insuffisant.'; end if;
   if exists(select 1 from public.day_closures where date=sheet.date) then raise exception 'Journée clôturée : annulation impossible.'; end if;
    if exists(select 1 from public.debts d where d.sheet_id=sheet.id and d.balance<>d.amount) then raise exception 'Cette fiche comporte déjà un règlement.'; end if;
   select * into strict entry from public.manager_ledger where sheet_id=sheet.id and kind='sales';
   select * into balance from public.manager_balances(entry.manager_id);
   if balance.cash<entry.cash_delta or balance.momo<entry.momo_delta then raise exception 'Des fonds ont déjà été déposés : régularisation nécessaire.'; end if;
    update public.daily_sheets set status='reversed',reversal_reason=amount_command.note where id=sheet.id;
   insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,reversal_of,sheet_id,created_by) values(entry.manager_id,public.local_day(),'reversal',-entry.merchandise_delta,-entry.cash_delta,-entry.momo_delta,-entry.employee_debt,note,entry.id,sheet.id,actor.id);
    for debt in select d.* from public.debts d where d.sheet_id=sheet.id and d.balance>0 loop
     insert into public.settlements(debt_id,amount,date,method,note) values(debt.id,debt.balance,public.local_day(),'reversal',note);
     update public.debts set balance=0 where id=debt.id;
   end loop;
 elsif action='day.close' then
   -- The historical validation already verifies all old sheets. Check amount-mode rows here.
   day:=public.valid_date(p->>'date');
   if exists(select 1 from public.daily_sheets where date=day and status='validated' and entry_mode='amount' and merchandise_value<>cash+momo+expense+credit+shortage) then raise exception 'Un écart reste à expliquer.'; end if;
   return public.apply_command_legacy_v2(p_id,p_command);
 elsif action='debt.settle' then
   select * into debt from public.debts where id=(p->>'id')::uuid;
    select * into sheet from public.daily_sheets where id=debt.sheet_id;
    if sheet.entry_mode='amount' and actor.role='manager' and sheet.manager_id<>actor.id then raise exception 'Cette dette appartient à un autre compte gérant.'; end if;
   perform public.apply_command_legacy_v2(p_id,p_command);
   if sheet.entry_mode='amount' then
     paid:=public.nat(p,'amount');
     insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,created_by) values(sheet.manager_id,public.valid_date(p->>'date'),'repayment',0,case when p->>'method'='cash' then paid else 0 end,case when p->>'method'='momo' then paid else 0 end,-paid,'Remboursement · '||debt.note,actor.id);
   end if;
   return jsonb_build_object('ok',true,'replayed',false);
 elsif action='product.create' then
   if p->>'stockUnit' is distinct from 'case' then raise exception 'Les nouveaux prix doivent être définis par casier / carton.'; end if;
   perform public.apply_command_legacy_v2(p_id,p_command);
   update public.products set stock_unit='case' where id=(p->>'id')::uuid;
   return jsonb_build_object('ok',true,'replayed',false);
 else return public.apply_command_legacy_v2(p_id,p_command);
 end if;
 insert into public.command_receipts(id,user_id,command) values(p_id,actor.id,p_command);
 update public.sync_events set changed_at=clock_timestamp() where id=1;
 return jsonb_build_object('ok',true,'replayed',false);
end $$;
grant execute on function public.apply_command(uuid,jsonb) to authenticated;
revoke all on function public.apply_command(uuid,jsonb) from public,anon;

alter function public.get_snapshot() rename to get_snapshot_legacy_v2;
revoke all on function public.get_snapshot_legacy_v2() from public,anon,authenticated;
create function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb; actor public.profiles%rowtype; item jsonb; rows jsonb:='[]';
begin
 result:=public.get_snapshot_legacy_v2();
 select * into strict actor from public.profiles where id=auth.uid();
 result:=jsonb_set(result,'{data,calculationVersion}','3');
 for item in select value from jsonb_array_elements(result#>'{data,products}') loop
   item:=item||jsonb_build_object('stockUnit',(select stock_unit from public.products where id=(item->>'id')::uuid));
   if actor.role<>'admin' then item:=item||jsonb_build_object('cost',0); end if;
   rows:=rows||jsonb_build_array(item);
 end loop;
 result:=jsonb_set(result,'{data,products}',rows);rows:='[]';
 for item in select value from jsonb_array_elements(result#>'{data,sheets}') loop
   item:=item||(select jsonb_build_object('mode',entry_mode,'merchandiseValue',merchandise_value,'importedValue',imported_value,'managerId',manager_id,'clientCredits',client_credits,'shortageBasis',shortage_basis) from public.daily_sheets where id=(item->>'id')::uuid);
   if actor.role<>'admin' then item:=jsonb_set(item,'{lines}',coalesce((select jsonb_agg(line||jsonb_build_object('cost',0)) from jsonb_array_elements(item->'lines') line),'[]')); end if;
   rows:=rows||jsonb_build_array(item);
 end loop;
 result:=jsonb_set(result,'{data,sheets}',rows);
 -- Audit snapshots contain old/new data and are not part of a manager's response.
 if actor.role<>'admin' then result:=jsonb_set(result,'{data,audit}','[]'); end if;
 result:=jsonb_set(result,'{data,managerLedger}',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'managerId',l.manager_id,'date',l.date,'kind',l.kind,'merchandiseDelta',l.merchandise_delta,'cashDelta',l.cash_delta,'momoDelta',l.momo_delta,'employeeDebt',l.employee_debt,'note',l.note,'sheetId',l.sheet_id,'reversalOf',l.reversal_of,'lines',l.lines) order by l.created_at,l.id) from public.manager_ledger l where actor.role='admin' or l.manager_id=actor.id),'[]'));
 result:=jsonb_set(result,'{data,managerInventories}',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'managerId',i.manager_id,'date',i.date,'expected',i.expected,'actual',i.actual,'gap',i.gap,'note',i.note) order by i.created_at) from public.manager_inventories i where actor.role='admin' or i.manager_id=actor.id),'[]'));
 return result;
end $$;
grant execute on function public.get_snapshot() to authenticated;
revoke all on function public.get_snapshot() from public,anon;
notify pgrst,'reload schema';
commit;
