-- COMPTOIR : livraison SQL complete, migrations 006 a 030.
-- Fichier genere par : npm run build:sql
-- Source de reference : supabase/migrations/*.sql. Ne pas modifier cette copie.
-- A executer integralement dans Supabase SQL Editor, avec le role postgres.
-- Prerequis : les migrations 001 a 005 du projet sont deja installees.
-- Les etapes deja reconnues sont conservees ; un etat partiel provoque un refus.
-- Toutes les etapes manquantes sont appliquees dans UNE transaction.
-- Aucun compte, mot de passe ou jeu de demonstration n'est ajoute.
-- La migration 007 conserve le reglage actuel du projet : MFA non obligatoire.
-- Avant execution : synchroniser les anciennes sessions et les fermer.

begin;
set local lock_timeout = '15s';
select pg_advisory_xact_lock(763412001);

do $prerequis$
declare missing text;
begin
  select string_agg(name, ', ') into missing
  from unnest(array['profiles','bar_settings','employees','products','daily_sheets','sale_lines','stock_movements','debts','settlements','payrolls','payroll_allocations','day_closures','audit_log','command_receipts','sync_events','security_sessions']) as expected(name)
  where to_regclass('public.' || name) is null;
  if missing is not null
     or to_regprocedure('public.authorize_admin_credentials_change(text)') is null
     or to_regprocedure('public.require_secure_session(boolean)') is null
     or to_regprocedure('public.guard_validated_sheet()') is null
     or to_regprocedure('public.apply_command(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null then
    raise exception 'Base incompatible : installer les migrations 001 a 005 du projet avant cette livraison. Objets absents : %.', coalesce(missing, 'fonctions des migrations de base');
  end if;
end $prerequis$;

-- 202611170006_amounts_and_manager_account.sql
do $etape_0006$
declare installed boolean[] := array[
    to_regclass('public.manager_ledger') is not null,
    to_regclass('public.manager_inventories') is not null,
    to_regprocedure('public.manager_balances(uuid)') is not null,
    to_regprocedure('public.apply_command_legacy_v2(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_legacy_v2()') is not null,
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.products') and attname='stock_unit' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.daily_sheets') and attname='entry_mode' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.daily_sheets') and attname='merchandise_value' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.daily_sheets') and attname='imported_value' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.daily_sheets') and attname='manager_id' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.daily_sheets') and attname='client_credits' and not attisdropped)
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202611170006_amounts_and_manager_account.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202611170006_amounts_and_manager_account.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0006$
-- Amount-only daily entry and manager custody. Apply after 001..005; no historical rewrite.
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
$migration_0006$;
    raise notice '202611170006_amounts_and_manager_account.sql : installee.';
  end if;
end $etape_0006$;

-- 202611170007_disable_mfa_temporarily.sql
do $etape_0007$
begin
  execute $migration_0007$
-- Temporarily disable mandatory TOTP/AAL2 enforcement.
-- Password authentication, role checks, session expiry, inactivity timeout,
-- revocation and audit logging remain active. Existing TOTP factors are kept
-- configured in Supabase Auth and are not deleted.
select pg_advisory_xact_lock(763412001);

create or replace function public.require_secure_session(p_touch boolean default false) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  claims jsonb := auth.jwt(); subject uuid := auth.uid(); sid uuid;
  auth_created timestamptz; deadline timestamptz; current_session public.security_sessions%rowtype;
begin
  if subject is null or not exists(select 1 from public.profiles where id=subject and role in ('admin','manager')) then
    raise exception using errcode='42501',message='Votre compte attend l’attribution d’un rôle par l’administrateur.';
  end if;
  begin sid := (claims->>'session_id')::uuid; exception when others then sid := null; end;
  if sid is null then raise exception using errcode='42501',message='SESSION_EXPIRED'; end if;
  select created_at,not_after into auth_created,deadline from auth.sessions where id=sid and user_id=subject;
  if not found or auth_created<now()-interval '8 hours' or (deadline is not null and deadline<=now()) then
    raise exception using errcode='42501',message='SESSION_EXPIRED';
  end if;
  insert into public.security_sessions(session_id,user_id) values(sid,subject) on conflict do nothing;
  select * into current_session from public.security_sessions where session_id=sid for update;
  if current_session.user_id<>subject or current_session.revoked_at is not null then
    raise exception using errcode='42501',message='SESSION_REVOKED';
  end if;
  if current_session.last_seen<now()-interval '15 minutes' then raise exception using errcode='42501',message='SESSION_EXPIRED'; end if;
  if p_touch then update public.security_sessions set last_seen=now() where session_id=sid; end if;
  return subject;
end $$;

create or replace function public.get_security_status() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare account public.profiles%rowtype;
begin
  select * into account from public.profiles where id=auth.uid();
  if not found or account.role not in ('admin','manager') then raise exception using errcode='42501',message='Votre compte attend l’attribution d’un rôle par l’administrateur.'; end if;
  return jsonb_build_object('securityVersion',1,'mfaRequired',false,'role',account.role,'idleMinutes',15,'sessionHours',8);
end $$;

revoke all on function public.require_secure_session(boolean),public.get_security_status() from public,anon,authenticated;
grant execute on function public.get_security_status() to authenticated;
notify pgrst,'reload schema';
$migration_0007$;
  raise notice '202611170007_disable_mfa_temporarily.sql : reglage du projet applique.';
end $etape_0007$;

-- 202612070008_products_bottles_inventory.sql
do $etape_0008$
declare installed boolean[] := array[
    to_regclass('public.legacy_product_units') is not null,
    to_regclass('public.legacy_movement_units') is not null,
    to_regclass('public.stock_receipts') is not null,
    to_regclass('public.inventory_sessions') is not null,
    to_regclass('public.inventory_lines') is not null,
    to_regclass('public.inventory_baselines') is not null,
    to_regprocedure('public.bottles(bigint,bigint,integer)') is not null,
    to_regprocedure('public.stock_parts(bigint,integer)') is not null,
    to_regprocedure('public.inventory_sold(bigint,bigint,bigint)') is not null,
    to_regprocedure('public.stock_value(bigint,bigint)') is not null,
    to_regprocedure('public.prepare_command(uuid,jsonb)') is not null,
    to_regprocedure('public.finish_command(uuid,jsonb)') is not null,
    to_regprocedure('public.apply_command_v3(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_v3()') is not null,
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.products') and attname='family' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.products') and attname='case_price' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.stock_movements') and attname='recorded_at' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.sale_lines') and attname='cases_sold' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.sale_lines') and attname='case_price' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.sale_lines') and attname='sale_amount' and not attisdropped)
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612070008_products_bottles_inventory.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612070008_products_bottles_inventory.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0008$
-- V4: physical stock for the whole bar, expressed in bottles / individual items.
-- Custody remains a financial transfer; it is never counted as a physical sale.
select pg_advisory_xact_lock(763412001);
select set_config('comptoir.action','migration.bottles',true);

create function public.bottles(p_cases bigint,p_bottles bigint,p_pack integer default 24)
returns bigint language plpgsql immutable set search_path=public,pg_temp as $$
begin
 if p_cases is null or p_bottles is null or p_pack is null or p_cases<0 or p_bottles<0 or p_pack not between 1 and 1000 then raise exception 'Quantités ou conditionnement invalides.'; end if;
 if p_cases*p_pack+p_bottles>1000000000 then raise exception 'Quantité trop élevée.'; end if;
 return p_cases*p_pack+p_bottles;
end $$;
create function public.stock_parts(p_quantity bigint,p_pack integer default 24)
returns jsonb language plpgsql immutable set search_path=public,pg_temp as $$
begin
 if p_quantity is null or p_quantity<0 or p_pack is null or p_pack not between 1 and 1000 then raise exception 'Quantité ou conditionnement invalide.'; end if;
 return jsonb_build_object('cases',p_quantity/p_pack,'bottles',p_quantity%p_pack);
end $$;
create function public.inventory_sold(p_opening bigint,p_supplies bigint,p_counted bigint)
returns bigint language plpgsql immutable set search_path=public,pg_temp as $$
begin
 if p_opening is null or p_supplies is null or p_counted is null or least(p_opening,p_supplies,p_counted)<0 or p_counted>p_opening+p_supplies then raise exception 'Le comptage dépasse le stock initial et les entrées. Vérifiez les approvisionnements.'; end if;
 return p_opening+p_supplies-p_counted;
end $$;
create function public.stock_value(p_quantity bigint,p_price bigint)
returns bigint language plpgsql immutable set search_path=public,pg_temp as $$
begin
 if p_quantity is null or p_price is null or least(p_quantity,p_price)<0 then raise exception 'Quantité ou prix invalide.'; end if;
 return p_quantity*p_price;
end $$;

-- Preserve the exact historical denomination, prices and movement quantities.
create table public.legacy_product_units (
 product_id uuid primary key references public.products(id) on delete restrict,
 factor integer not null check(factor>0), original jsonb not null
);
insert into public.legacy_product_units
select id,case when stock_unit='case' then case when pack>1 then pack when lower(name)~'(beaufort|béninoise|beninoise|légende|legende|blond|heineken|budweiser|desperado|savana)' then 24 else 1 end else 1 end,to_jsonb(p) from public.products p;
create table public.legacy_movement_units (
 movement_id uuid primary key references public.stock_movements(id) on delete restrict,
 quantity bigint not null
);
insert into public.legacy_movement_units select m.id,m.quantity*u.factor from public.stock_movements m join public.legacy_product_units u on u.product_id=m.product_id;
alter table public.products add column family text not null default 'other' check(family in ('sobebra','other'));
alter table public.products add column case_price bigint check(case_price between 1 and 1000000000000);
update public.products p set
 family=case when lower(p.name)~'(beaufort|béninoise|beninoise|légende|legende|blond|heineken|budweiser|desperado|savana)' then 'sobebra' else 'other' end,
 stock=p.stock*u.factor,cost=round(p.cost::numeric/u.factor)::bigint,price=greatest(1,round(p.price::numeric/u.factor)::bigint),
 case_price=case when lower(p.name)~'(beaufort|béninoise|beninoise|légende|legende|blond|heineken|budweiser|desperado|savana)' then case when p.stock_unit='case' then p.price else p.price*(case when p.pack>1 then p.pack else 24 end) end end,
 pack=case when lower(p.name)~'(beaufort|béninoise|beninoise|légende|legende|blond|heineken|budweiser|desperado|savana)' then case when p.pack>1 then p.pack else 24 end else 1 end,
 threshold=p.threshold*u.factor,stock_unit='bottle'
from public.legacy_product_units u where u.product_id=p.id;
alter table public.products add constraint product_family_pack check((family='other' and pack=1 and case_price is null) or (family='sobebra' and case_price is not null));
alter table public.products alter column pack set default 24;
alter table public.stock_movements add column recorded_at timestamptz not null default clock_timestamp();
alter table public.sale_lines add column cases_sold bigint not null default 0 check(cases_sold>=0);
alter table public.sale_lines add column case_price bigint;
alter table public.sale_lines add column sale_amount bigint check(sale_amount>=0);

create table public.stock_receipts (
 id uuid primary key default gen_random_uuid(),product_id uuid not null references public.products(id) on delete restrict,
 date date not null,quantity bigint not null check(quantity>0),purchase_amount bigint not null check(purchase_amount>=0),
 supplier text not null check(length(trim(supplier))>=2),reference text not null default '',cost bigint not null,price bigint not null,
 created_at timestamptz not null default clock_timestamp(),created_by uuid not null references public.profiles(id) on delete restrict
);
create index stock_receipts_product_idx on public.stock_receipts(product_id,created_at);
create table public.inventory_sessions (
 id uuid primary key,date date not null,kind text not null check(kind in ('initial','periodic')),note text not null check(length(trim(note))>=3),
 created_at timestamptz not null default clock_timestamp(),created_by uuid not null references public.profiles(id) on delete restrict
);
create table public.inventory_lines (
 inventory_id uuid not null references public.inventory_sessions(id) on delete restrict,product_id uuid not null references public.products(id) on delete restrict,
 opening bigint not null,supplies bigint not null,counted bigint not null check(counted>=0),sold bigint not null check(sold>=0),declared bigint not null check(declared>=0),gap bigint not null,
 cost bigint not null,price bigint not null,opening_at timestamptz not null,previous_stock bigint not null,baseline_quantity bigint not null,primary key(inventory_id,product_id),check(gap=sold-declared)
);
create index inventory_lines_product_idx on public.inventory_lines(product_id);
create table public.inventory_baselines (
 product_id uuid primary key references public.products(id) on delete restrict,quantity bigint not null check(quantity>=0),at timestamptz not null,
 inventory_id uuid references public.inventory_sessions(id) on delete restrict
);
insert into public.inventory_baselines(product_id,quantity,at) select id,stock,clock_timestamp() from public.products;

-- Shared transactional/idempotent command envelope, used by the following migrations.
create function public.prepare_command(p_id uuid,p_command jsonb) returns boolean
language plpgsql security definer set search_path=public,pg_temp as $$
declare previous public.command_receipts%rowtype;
begin
 perform pg_advisory_xact_lock(763412001); perform public.require_secure_session(true);
 if p_id is null or jsonb_typeof(p_command->'payload') is distinct from 'object' or nullif(p_command->>'type','') is null or pg_column_size(p_command)>65536 then raise exception 'Commande invalide ou trop volumineuse.'; end if;
 select * into previous from public.command_receipts where id=p_id;
 if found then
  if previous.user_id<>auth.uid() or previous.command<>p_command then raise exception 'Identifiant de commande déjà utilisé.'; end if;
  return true;
 end if;
 perform set_config('comptoir.action',p_command->>'type',true); return false;
end $$;
create function public.finish_command(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 insert into public.command_receipts(id,user_id,command) values(p_id,auth.uid(),p_command);
 update public.sync_events set changed_at=clock_timestamp() where id=1;
 return jsonb_build_object('ok',true,'replayed',false);
end $$;

alter function public.apply_command(uuid,jsonb) rename to apply_command_v3;
revoke all on function public.apply_command_v3(uuid,jsonb) from public,anon,authenticated;
create function public.apply_command(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare actor public.profiles%rowtype;p jsonb:=p_command->'payload';action text:=p_command->>'type';prod public.products%rowtype;emp public.employees%rowtype;
 baseline public.inventory_baselines%rowtype;sheet public.daily_sheets%rowtype;settings public.bar_settings%rowtype;
 item jsonb;target uuid;mid uuid;day date;stamp timestamptz;quantity bigint;actual bigint;opening bigint;supplied bigint;declared bigint;sold bigint;amount bigint;total bigint:=0;
 cash_v bigint;momo_v bigint;expense_v bigint;credit_v bigint;missing bigint;received_v bigint;cases_v bigint;family_v text;pack_v integer;note_v text;reason_v text;clients jsonb;lines_v jsonb:='[]';balance record;
begin
 if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
 select * into strict actor from public.profiles where id=auth.uid();
 if action in ('product.create','product.update','stock.supply','stock.inventory','inventory.record','manager.entrust','manager.reverse') and actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.'; end if;
 note_v:=trim(coalesce(p->>'note',''));
 if action in ('product.create','product.update') then
  family_v:=p->>'family';if family_v is null or family_v not in ('sobebra','other') then raise exception 'Choisissez la famille du produit dans la nouvelle fiche.'; end if;
  pack_v:=case when family_v='other' then 1 else public.nat(p,'pack',1000) end;
  if pack_v<1 then raise exception 'Conditionnement supérieur à zéro requis.'; end if;
  target:=(p->>'id')::uuid;
  if action='product.create' then
   quantity:=public.nat(p,'stock');
   insert into public.products(id,name,category,pack,cost,price,case_price,family,threshold,stock,stock_unit)
   values(target,trim(p->>'name'),p->>'category',pack_v,public.nat(p,'cost'),public.nat(p,'price'),case when family_v='sobebra' then public.nat(p,'casePrice',1000000000000) end,family_v,public.nat(p,'threshold'),quantity,'bottle');
   stamp:=clock_timestamp();insert into public.inventory_baselines(product_id,quantity,at) values(target,quantity,stamp);
   if quantity>0 then insert into public.stock_movements(date,product_id,quantity,type,note,recorded_at) values(public.local_day(),target,quantity,'supply','Stock initial à la création',stamp); end if;
  else
   update public.products set name=trim(p->>'name'),category=p->>'category',pack=pack_v,cost=public.nat(p,'cost'),price=public.nat(p,'price'),case_price=case when family_v='sobebra' then public.nat(p,'casePrice',1000000000000) end,family=family_v,threshold=public.nat(p,'threshold') where id=target;
   if not found then raise exception 'Produit introuvable.'; end if;
  end if;
 elsif action='stock.supply' then
  select * into prod from public.products where id=(p->>'productId')::uuid for update;if not found then raise exception 'Produit introuvable.'; end if;
  day:=public.valid_date(p->>'date');quantity:=public.nat(p,'quantity');if quantity=0 then raise exception 'Quantité supérieure à zéro requise.'; end if;
  if length(trim(coalesce(p->>'supplier',note_v)))<2 then raise exception 'Fournisseur obligatoire.'; end if;
  stamp:=clock_timestamp();
  amount:=case when p ? 'purchaseAmount' then public.nat(p,'purchaseAmount',1000000000000) else quantity*prod.cost end;
  insert into public.stock_receipts(id,product_id,date,quantity,purchase_amount,supplier,reference,cost,price,created_at,created_by)
  values(coalesce(nullif(p->>'id','')::uuid,gen_random_uuid()),prod.id,day,quantity,amount,trim(coalesce(p->>'supplier',note_v)),coalesce(p->>'reference',''),prod.cost,prod.price,stamp,actor.id);
  update public.products set stock=stock+quantity where id=prod.id;
  insert into public.stock_movements(date,product_id,quantity,type,note,recorded_at) values(day,prod.id,quantity,'supply',coalesce(nullif(note_v,''),p->>'supplier'),stamp);
 elsif action in ('inventory.record','stock.inventory') then
  if action='stock.inventory' then p:=p||jsonb_build_object('id',gen_random_uuid(),'kind','periodic','lines',jsonb_build_array(jsonb_build_object('productId',p->>'productId','actual',p->'actual'))); end if;
  target:=(p->>'id')::uuid;day:=public.valid_date(p->>'date');stamp:=clock_timestamp();
  if length(note_v)<3 or coalesce(p->>'kind','') not in ('initial','periodic') or jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') not between 1 and 100 then raise exception 'Comptage et motif obligatoires (100 produits maximum).'; end if;
  if (select count(distinct x->>'productId') from jsonb_array_elements(p->'lines') x)<>jsonb_array_length(p->'lines') then raise exception 'Un produit apparaît plusieurs fois.'; end if;
  insert into public.inventory_sessions(id,date,kind,note,created_at,created_by) values(target,day,p->>'kind',note_v,stamp,actor.id);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into prod from public.products where id=(item->>'productId')::uuid for update;if not found then raise exception 'Produit introuvable.'; end if;
   select * into strict baseline from public.inventory_baselines where product_id=prod.id;
   if day<(baseline.at at time zone 'Africa/Porto-Novo')::date then raise exception 'Le comptage doit être postérieur au précédent inventaire.'; end if;
   actual:=public.nat(item,'actual');opening:=baseline.quantity;supplied:=0;declared:=0;sold:=0;
   if p->>'kind'='initial' then
    if exists(select 1 from public.inventory_lines il join public.inventory_sessions i on i.id=il.inventory_id where il.product_id=prod.id and i.kind='initial') then raise exception 'Stock initial déjà compté : utilisez un inventaire périodique.'; end if;
    opening:=actual;
   else
    select coalesce(sum(m.quantity),0) into supplied from public.stock_movements m where m.product_id=prod.id and m.type='supply' and m.recorded_at>baseline.at and m.recorded_at<=stamp;
    select coalesce(sum(l.sold),0) into declared from public.sale_lines l join public.daily_sheets s on s.id=l.sheet_id where l.product_id=prod.id and s.status='validated' and s.created_at>baseline.at and s.created_at<=stamp;
    sold:=public.inventory_sold(opening,supplied,actual);
   end if;
   insert into public.inventory_lines values(target,prod.id,opening,supplied,actual,sold,declared,sold-declared,prod.cost,prod.price,baseline.at,prod.stock,baseline.quantity);
   insert into public.stock_movements(date,product_id,quantity,type,note,recorded_at) values(day,prod.id,actual-prod.stock,'inventory',note_v,stamp);
   update public.products set stock=actual where id=prod.id;
   update public.inventory_baselines set quantity=actual,at=stamp,inventory_id=target where product_id=prod.id;
  end loop;
 elsif action='manager.entrust' then
  target:=(p->>'id')::uuid;mid:=(p->>'managerId')::uuid;day:=public.valid_date(p->>'date');
  if not exists(select 1 from public.profiles where id=mid and role='manager') then raise exception 'Sélectionnez un compte gérant actif.'; end if;
  if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
  if length(note_v)<3 or jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') not between 1 and 100 then raise exception 'Produits et référence obligatoires.'; end if;
  if (select count(distinct x->>'productId') from jsonb_array_elements(p->'lines') x)<>jsonb_array_length(p->'lines') then raise exception 'Un produit apparaît plusieurs fois.'; end if;
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into prod from public.products where id=(item->>'productId')::uuid;if not found then raise exception 'Produit introuvable.'; end if;
   quantity:=public.nat(item,'quantity');if quantity=0 or quantity>prod.stock then raise exception 'Quantité nulle ou stock insuffisant : %.',prod.name; end if;
   amount:=case when prod.family='sobebra' then (quantity/prod.pack)*prod.case_price+(quantity%prod.pack)*prod.price else quantity*prod.price end;
   total:=total+amount;lines_v:=lines_v||jsonb_build_array(jsonb_build_object('productId',prod.id,'quantity',quantity,'price',prod.price,'stockUnit','bottle'));
  end loop;
  insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,note,lines,created_by) values(target,mid,day,'entrust',total,0,0,note_v,lines_v,actor.id);
 elsif action='manager.reverse' then
  -- V4 custody never removes physical stock. Delegate after removing legacy stock compensation.
  declare entry public.manager_ledger%rowtype;begin
   select * into entry from public.manager_ledger where id=(p->>'id')::uuid;
   reason_v:=trim(coalesce(p->>'reason',''));
   if not found or entry.kind not in ('entrust','deposit') or length(reason_v)<5 then raise exception 'Opération ou motif invalide.'; end if;
   if exists(select 1 from public.manager_ledger where reversal_of=entry.id) then raise exception 'Opération déjà annulée.'; end if;
   if exists(select 1 from public.day_closures where date=entry.date) then raise exception 'Journée clôturée.'; end if;
   select * into balance from public.manager_balances(entry.manager_id);
   if balance.merchandise<entry.merchandise_delta then raise exception 'Marchandise déjà consommée : régularisation nécessaire.'; end if;
   insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,note,reversal_of,created_by) values(entry.manager_id,public.local_day(),'reversal',-entry.merchandise_delta,-entry.cash_delta,-entry.momo_delta,reason_v,entry.id,actor.id);
  end;
 elsif action='sheet.create' and p->>'mode'='products' then
  target:=(p->>'id')::uuid;day:=public.valid_date(p->>'date');mid:=case when actor.role='manager' then actor.id else nullif(p->>'managerId','')::uuid end;
  select * into emp from public.employees where id=(p->>'employeeId')::uuid;
  if not found or day<emp.hired_on or (emp.departed_on is not null and day>emp.departed_on) then raise exception 'Serveuse non active à cette date.'; end if;
  if mid is not null and not exists(select 1 from public.profiles where id=mid and role='manager') then raise exception 'Compte gérant invalide.'; end if;
  if exists(select 1 from public.day_closures where date=day) then raise exception 'Journée déjà clôturée.'; end if;
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') not between 1 and 100 then raise exception 'Ajoutez au moins un produit.'; end if;
  if (select count(distinct x->>'productId') from jsonb_array_elements(p->'lines') x)<>jsonb_array_length(p->'lines') then raise exception 'Un produit apparaît plusieurs fois.'; end if;
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into prod from public.products where id=(item->>'productId')::uuid for update;if not found then raise exception 'Produit introuvable.'; end if;
   received_v:=public.nat(item,'received',100000);sold:=public.nat(item,'sold',100000);cases_v:=case when item ? 'casesSold' then public.nat(item,'casesSold',100000) else 0 end;
   if received_v=0 or sold>received_v or received_v>prod.stock or cases_v*prod.pack>sold or (prod.family='other' and cases_v<>0) then raise exception 'Quantités incohérentes ou stock insuffisant : %.',prod.name; end if;
   total:=total+case when prod.family='sobebra' then cases_v*prod.case_price+(sold-cases_v*prod.pack)*prod.price else sold*prod.price end;
  end loop;
  if total>1000000000 then raise exception 'Valeur de fiche trop élevée.'; end if;
  select * into strict settings from public.bar_settings where id=1;
  cash_v:=public.nat(p,'cash');momo_v:=public.nat(p,'momo');expense_v:=public.nat(p,'expense');credit_v:=public.nat(p,'credit');missing:=total-cash_v-momo_v-expense_v-credit_v;
  if public.nat(p,'deposit')<>0 then raise exception 'Les dépôts se saisissent dans le compte du gérant.'; end if;
  if missing<0 then raise exception 'Le total déclaré dépasse les ventes.'; end if;
  if credit_v>0 then if not settings.credit_allowed then raise exception 'Les ventes à crédit sont désactivées.'; end if;perform public.check_debt_limit(emp.id,credit_v,'credit'); end if;
  if mid is not null then select * into balance from public.manager_balances(mid);if balance.merchandise<total then raise exception 'Confiez d’abord la marchandise au compte du gérant.'; end if;end if;
  stamp:=clock_timestamp();
  insert into public.daily_sheets(id,date,employee_id,cash,momo,expense,expense_note,deposit,credit,client,note,shortage,created_by,shortage_basis,entry_mode,manager_id,created_at)
  values(target,day,emp.id,cash_v,momo_v,expense_v,trim(coalesce(p->>'expenseNote','')),0,credit_v,trim(coalesce(p->>'client','')),note_v,missing,actor.id,'sold','products',mid,stamp);
  for item in select value from jsonb_array_elements(p->'lines') loop
   select * into strict prod from public.products where id=(item->>'productId')::uuid;
   sold:=public.nat(item,'sold',100000);cases_v:=case when item ? 'casesSold' then public.nat(item,'casesSold',100000) else 0 end;
   amount:=case when prod.family='sobebra' then cases_v*prod.case_price+(sold-cases_v*prod.pack)*prod.price else sold*prod.price end;
   insert into public.sale_lines(sheet_id,product_id,received,sold,price,cost,cases_sold,case_price,sale_amount) values(target,prod.id,public.nat(item,'received',100000),sold,prod.price,prod.cost,cases_v,prod.case_price,amount);
   update public.products set stock=stock-sold where id=prod.id;
   if sold>0 then insert into public.stock_movements(date,product_id,quantity,type,note,sheet_id,recorded_at) values(day,prod.id,-sold,'issue',emp.name,target,stamp);end if;
  end loop;
  if mid is not null then insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,sheet_id,created_by) values(mid,day,'sales',-total,cash_v,momo_v,missing+credit_v,'Fiche de '||emp.name,target,actor.id);end if;
  if missing>0 then insert into public.debts(employee_id,date,kind,amount,balance,note,sheet_id) values(emp.id,day,'shortage',missing,missing,'Manquant de la fiche du '||day,target);end if;
  if credit_v>0 then insert into public.debts(employee_id,date,kind,amount,balance,note,sheet_id) values(emp.id,day,'credit',credit_v,credit_v,p->>'client',target);end if;
 elsif action='sheet.reverse' then
  select * into sheet from public.daily_sheets where id=(p->>'id')::uuid;
  if sheet.entry_mode<>'products' or not exists(select 1 from public.sale_lines where sheet_id=sheet.id and sale_amount is not null) then return public.apply_command_v3(p_id,p_command);end if;
  reason_v:=trim(coalesce(p->>'reason',''));
  if sheet.status<>'validated' or length(reason_v)<5 then raise exception 'Fiche annulée ou motif insuffisant.';end if;
  if actor.role='manager' and sheet.manager_id is distinct from actor.id then raise exception 'Cette fiche appartient à un autre compte gérant.';end if;
  if exists(select 1 from public.day_closures where date=sheet.date) then raise exception 'Journée clôturée.';end if;
  if exists(select 1 from public.debts where sheet_id=sheet.id and balance<>amount) then raise exception 'Cette fiche comporte déjà un règlement.';end if;
  if exists(select 1 from public.inventory_lines il join public.inventory_sessions i on i.id=il.inventory_id join public.sale_lines l on l.product_id=il.product_id where l.sheet_id=sheet.id and i.kind='periodic' and sheet.created_at>il.opening_at and sheet.created_at<=i.created_at) then raise exception 'Fiche déjà rapprochée dans un inventaire : enregistrez une régularisation.';end if;
  if sheet.manager_id is not null then
   select * into balance from public.manager_balances(sheet.manager_id);if balance.cash<sheet.cash or balance.momo<sheet.momo then raise exception 'Des fonds ont déjà été déposés : régularisation nécessaire.';end if;
   insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,sheet_id,reversal_of,created_by)
   select manager_id,public.local_day(),'reversal',-merchandise_delta,-cash_delta,-momo_delta,-employee_debt,reason_v,sheet.id,id,actor.id from public.manager_ledger where sheet_id=sheet.id and kind='sales';
  end if;
  update public.daily_sheets set status='reversed',reversal_reason=reason_v where id=sheet.id;
  for item in select to_jsonb(l) from public.sale_lines l where sheet_id=sheet.id loop
   quantity:=(item->>'sold')::bigint;update public.products set stock=stock+quantity where id=(item->>'product_id')::uuid;
   if quantity>0 then insert into public.stock_movements(date,product_id,quantity,type,note,sheet_id) values(public.local_day(),(item->>'product_id')::uuid,quantity,'reversal',reason_v,sheet.id);end if;
  end loop;
  insert into public.settlements(debt_id,amount,date,method,note) select id,balance,public.local_day(),'reversal',reason_v from public.debts where sheet_id=sheet.id and balance>0;
  update public.debts set balance=0 where sheet_id=sheet.id;
 else return public.apply_command_v3(p_id,p_command);
 end if;
 return public.finish_command(p_id,p_command);
end $$;

alter function public.get_snapshot() rename to get_snapshot_v3;
revoke all on function public.get_snapshot_v3() from public,anon,authenticated;
create function public.get_snapshot() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;is_admin boolean;
begin
 result:=public.get_snapshot_v3();is_admin:=result#>>'{profile,role}'='admin';
 result:=jsonb_set(result,'{data,featureVersion}','4');
 result:=jsonb_set(result,'{data,products}',coalesce((select jsonb_agg(item||jsonb_build_object('family',p.family,'casePrice',p.case_price)) from jsonb_array_elements(result#>'{data,products}') item join public.products p on p.id=(item->>'id')::uuid),'[]'));
 result:=jsonb_set(result,'{data,movements}',coalesce((select jsonb_agg(item||jsonb_build_object('quantity',coalesce(u.quantity,m.quantity),'recordedAt',m.recorded_at)) from jsonb_array_elements(result#>'{data,movements}') item join public.stock_movements m on m.id=(item->>'id')::uuid left join public.legacy_movement_units u on u.movement_id=m.id),'[]'));
 result:=jsonb_set(result,'{data,sheets}',coalesce((select jsonb_agg(item||jsonb_build_object('lines',coalesce((select jsonb_agg(jsonb_build_object('productId',l.product_id,'received',l.received,'sold',l.sold,'price',l.price,'cost',case when is_admin then l.cost else 0 end,'casesSold',l.cases_sold,'casePrice',l.case_price,'amount',l.sale_amount)) from public.sale_lines l where l.sheet_id=(item->>'id')::uuid),'[]'))) from jsonb_array_elements(result#>'{data,sheets}') item),'[]'));
 result:=jsonb_set(result,'{data,stockReceipts}',case when is_admin then coalesce((select jsonb_agg(jsonb_build_object('id',id,'productId',product_id,'date',date,'quantity',quantity,'purchaseAmount',purchase_amount,'supplier',supplier,'reference',reference,'cost',cost,'price',price,'createdAt',created_at) order by created_at) from public.stock_receipts),'[]') else '[]'::jsonb end);
 result:=jsonb_set(result,'{data,inventories}',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'date',i.date,'kind',i.kind,'note',i.note,'createdAt',i.created_at,'lines',coalesce((select jsonb_agg(jsonb_build_object('productId',l.product_id,'opening',l.opening,'supplies',l.supplies,'counted',l.counted,'sold',l.sold,'declared',l.declared,'gap',l.gap,'cost',case when is_admin then l.cost else 0 end,'price',l.price,'openingAt',l.opening_at,'previousStock',l.previous_stock,'baselineQuantity',l.baseline_quantity)) from public.inventory_lines l where l.inventory_id=i.id),'[]')) order by i.created_at) from public.inventory_sessions i),'[]'));
 result:=jsonb_set(result,'{data,inventoryBaselines}',coalesce((select jsonb_agg(jsonb_build_object('productId',product_id,'quantity',quantity,'at',at)) from public.inventory_baselines),'[]'));
 return result;
end $$;

do $$ declare t text;begin
 foreach t in array array['legacy_product_units','legacy_movement_units','stock_receipts','inventory_sessions','inventory_lines','inventory_baselines'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('create policy deny_direct_access on public.%I for all to anon,authenticated using(false) with check(false)',t);
  execute format('create trigger audit_change after insert or update on public.%I for each row execute function public.capture_audit()',t);
  if t='inventory_baselines' then execute format('create trigger no_deletion before delete on public.%I for each row execute function public.forbid_mutation()',t);
  else execute format('create trigger immutable_entry before update or delete on public.%I for each row execute function public.forbid_mutation()',t);end if;
 end loop;
end $$;
revoke all on function public.prepare_command(uuid,jsonb),public.finish_command(uuid,jsonb),public.apply_command(uuid,jsonb),public.get_snapshot(),public.bottles(bigint,bigint,integer),public.stock_parts(bigint,integer),public.inventory_sold(bigint,bigint,bigint),public.stock_value(bigint,bigint) from public,anon,authenticated;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot(),public.bottles(bigint,bigint,integer),public.stock_parts(bigint,integer),public.inventory_sold(bigint,bigint,bigint),public.stock_value(bigint,bigint) to authenticated;
notify pgrst,'reload schema';
$migration_0008$;
    raise notice '202612070008_products_bottles_inventory.sql : installee.';
  end if;
end $etape_0008$;

-- 202612070009_sales_statistics.sql
do $etape_0009$
declare installed boolean[] := array[
    to_regclass('public.product_sales_daily') is not null,
    to_regprocedure('public.product_gain(bigint,bigint,bigint)') is not null,
    to_regprocedure('public.sales_statistics(date,date,text)') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612070009_sales_statistics.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612070009_sales_statistics.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0009$
create function public.product_gain(p_quantity bigint,p_cost bigint,p_price bigint) returns bigint
language sql immutable set search_path=public,pg_temp as $$ select (p_price-p_cost)*p_quantity $$;
-- Actual revenue uses the saved case price when a whole case was sold.
create view public.product_sales_daily with (security_barrier=true) as
select s.date,l.product_id,p.family,sum(l.sold)::bigint as bottles,
 sum(coalesce(l.sale_amount,l.sold*l.price))::bigint as sales,
 sum(coalesce(l.sale_amount,l.sold*l.price)-l.sold*l.cost)::bigint as gain
from public.daily_sheets s join public.sale_lines l on l.sheet_id=s.id join public.products p on p.id=l.product_id
where s.status='validated' group by s.date,l.product_id,p.family;
revoke all on public.product_sales_daily from public,anon,authenticated;
create function public.sales_statistics(p_from date,p_to date,p_family text default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
 perform public.require_secure_session(false);
 if not exists(select 1 from public.profiles where id=auth.uid() and role='admin') then raise exception 'Action réservée à l’administrateur.';end if;
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>365 or (p_family is not null and p_family not in ('sobebra','other')) then raise exception 'Période ou famille invalide.';end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.units desc,r.sales desc,r.name),'[]') into result from (
  select p.id,p.name,p.family,coalesce(sum(d.bottles),0)::bigint units,coalesce(sum(d.sales),0)::bigint sales,coalesce(sum(d.gain),0)::bigint gain
  from public.products p left join public.product_sales_daily d on d.product_id=p.id and d.date between p_from and p_to
  where p_family is null or p.family=p_family group by p.id
 ) r;
 return jsonb_build_object('products',result,'units',(select coalesce(sum((x->>'units')::bigint),0) from jsonb_array_elements(result) x),
 'gain',(select coalesce(sum((x->>'gain')::bigint),0) from jsonb_array_elements(result) x),
 'undetailedSheets',(select count(*) from public.daily_sheets where status='validated' and entry_mode='amount' and date between p_from and p_to));
end $$;
-- Daily closure must reconcile saved case-sale amounts, including case discounts.
do $$ declare definition text;begin
 select pg_get_functiondef('public.apply_command_legacy_v2(uuid,jsonb)'::regprocedure) into definition;
 definition:=replace(definition,'sum((case when s.shortage_basis=''received'' then l.received else l.sold end)*l.price)',
 'sum(case when s.shortage_basis=''received'' then l.received*l.price else coalesce(l.sale_amount,l.sold*l.price) end)');
 execute definition;
end $$;
revoke all on function public.product_gain(bigint,bigint,bigint),public.sales_statistics(date,date,text) from public,anon,authenticated;
grant execute on function public.product_gain(bigint,bigint,bigint),public.sales_statistics(date,date,text) to authenticated;
notify pgrst,'reload schema';
$migration_0009$;
    raise notice '202612070009_sales_statistics.sql : installee.';
  end if;
end $etape_0009$;

-- 202612070010_punishments.sql
do $etape_0010$
declare installed boolean[] := array[
    to_regclass('public.punishments') is not null,
    to_regprocedure('public.guard_punishment()') is not null,
    to_regprocedure('public.apply_command_stock_v4(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_stock_v4()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612070010_punishments.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612070010_punishments.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0010$
select pg_advisory_xact_lock(763412001);
create table public.punishments (
 id uuid primary key,employee_id uuid not null references public.employees(id) on delete restrict,date date not null,
 kind text not null check(kind in ('warning','fine','suspension')),reason text not null check(length(trim(reason))>=3),
 amount bigint not null check(amount between 0 and 1000000000),month text not null check(month~'^\d{4}-(0[1-9]|1[0-2])$'),starts_on date,ends_on date,
 status text not null default 'proposed' check(status in ('proposed','validated','cancelled')),
 author uuid not null references public.profiles(id) on delete restrict,created_at timestamptz not null default clock_timestamp(),
 validated_by uuid references public.profiles(id) on delete restrict,validated_at timestamptz,
 cancellation_reason text,cancelled_by uuid references public.profiles(id) on delete restrict,cancelled_at timestamptz,
 debt_id uuid unique references public.debts(id) on delete restrict,
 check((kind='fine' and amount>0) or (kind<>'fine' and amount=0)),
 check(kind<>'suspension' or (starts_on is not null and ends_on>=starts_on and ends_on-starts_on<366)),
 check(status<>'cancelled' or length(trim(cancellation_reason))>=5)
);
create index punishments_employee_idx on public.punishments(employee_id,month,status);
create function public.guard_punishment() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if (to_jsonb(old)-array['status','validated_by','validated_at','cancellation_reason','cancelled_by','cancelled_at','debt_id']) is distinct from
    (to_jsonb(new)-array['status','validated_by','validated_at','cancellation_reason','cancelled_by','cancelled_at','debt_id']) or
    not ((old.status='proposed' and new.status='validated' and new.validated_by is not null and new.validated_at is not null) or
         (old.status in ('proposed','validated') and new.status='cancelled' and length(trim(new.cancellation_reason))>=5)) then raise exception 'Punition : seule une validation ou annulation motivée est autorisée.';end if;
 return new;
end $$;
create trigger guard_update before update on public.punishments for each row execute function public.guard_punishment();
create trigger no_deletion before delete on public.punishments for each row execute function public.forbid_mutation();
create trigger audit_change after insert or update on public.punishments for each row execute function public.capture_audit();
alter table public.punishments enable row level security;
revoke all on public.punishments from public,anon,authenticated;
create policy deny_direct_access on public.punishments for all to anon,authenticated using(false) with check(false);

alter function public.apply_command(uuid,jsonb) rename to apply_command_stock_v4;
revoke all on function public.apply_command_stock_v4(uuid,jsonb) from public,anon,authenticated;
create function public.apply_command(p_id uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare p jsonb:=p_command->'payload';action text:=p_command->>'type';actor public.profiles%rowtype;pun public.punishments%rowtype;debt_v public.debts%rowtype;debt_id_v uuid;
begin
 if action not in ('punishment.propose','punishment.validate','punishment.cancel') then return public.apply_command_stock_v4(p_id,p_command);end if;
 if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true);end if;
 select * into strict actor from public.profiles where id=auth.uid();
 if action<>'punishment.propose' and actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.';end if;
 if action='punishment.propose' then
  insert into public.punishments(id,employee_id,date,kind,reason,amount,month,starts_on,ends_on,author)
  values((p->>'id')::uuid,(p->>'employeeId')::uuid,public.valid_date(p->>'date'),p->>'kind',trim(p->>'reason'),public.nat(p,'amount'),p->>'month',nullif(p->>'startsOn','')::date,nullif(p->>'endsOn','')::date,actor.id);
 else
  select * into pun from public.punishments where id=(p->>'id')::uuid for update;if not found then raise exception 'Punition introuvable.';end if;
  if action='punishment.validate' then
   if pun.status<>'proposed' then raise exception 'Punition déjà traitée.';end if;
   if pun.kind='fine' then
    debt_id_v:=gen_random_uuid();insert into public.debts(id,employee_id,date,kind,amount,balance,note) values(debt_id_v,pun.employee_id,(pun.month||'-01')::date,'other',pun.amount,pun.amount,'Amende validée : '||pun.reason);
   end if;
   update public.punishments set status='validated',validated_by=actor.id,validated_at=clock_timestamp(),debt_id=debt_id_v where id=pun.id;
  else
   if pun.status='cancelled' or length(trim(coalesce(p->>'reason','')))<5 then raise exception 'Annulation déjà faite ou motif insuffisant.';end if;
   if pun.debt_id is not null then
    select * into strict debt_v from public.debts where id=pun.debt_id for update;
    if debt_v.balance>0 then insert into public.settlements(debt_id,amount,date,method,note) values(debt_v.id,debt_v.balance,public.local_day(),'reversal',trim(p->>'reason'));update public.debts set balance=0 where id=debt_v.id;end if;
   end if;
   update public.punishments set status='cancelled',cancelled_by=actor.id,cancelled_at=clock_timestamp(),cancellation_reason=trim(p->>'reason') where id=pun.id;
  end if;
 end if;
 return public.finish_command(p_id,p_command);
end $$;
alter function public.get_snapshot() rename to get_snapshot_stock_v4;
revoke all on function public.get_snapshot_stock_v4() from public,anon,authenticated;
create function public.get_snapshot() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;begin
 result:=public.get_snapshot_stock_v4();
 result:=jsonb_set(result,'{data,punishments}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'employeeId',employee_id,'date',date,'kind',kind,'reason',reason,'amount',amount,'month',month,'startsOn',starts_on,'endsOn',ends_on,'status',status,'author',author,'createdAt',created_at,'validatedBy',validated_by,'validatedAt',validated_at,'cancelledBy',cancelled_by,'cancelledAt',cancelled_at,'cancellationReason',cancellation_reason,'debtId',debt_id) order by created_at) from public.punishments),'[]'));
 return result;
end $$;
revoke all on function public.guard_punishment(),public.apply_command(uuid,jsonb),public.get_snapshot() from public,anon,authenticated;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot() to authenticated;
notify pgrst,'reload schema';
$migration_0010$;
    raise notice '202612070010_punishments.sql : installee.';
  end if;
end $etape_0010$;

-- 202612070011_pay_periods_and_payslips.sql
do $etape_0011$
declare installed boolean[] := array[
    to_regclass('public.unpaid_absences') is not null,
    to_regclass('public.pay_periods') is not null,
    to_regclass('public.pay_reservations') is not null,
    to_regclass('public.debt_recoveries') is not null,
    to_regclass('public.pay_adjustments') is not null,
    to_regclass('public.pay_adjustment_allocations') is not null,
    to_regclass('public.salary_payments') is not null,
    to_regclass('public.payslips') is not null,
    to_regclass('public.pay_corrections') is not null,
    to_regclass('public.payslip_numbers') is not null,
    to_regprocedure('public.next_pay_month(uuid,text)') is not null,
    to_regprocedure('public.period_salary(bigint,date,date,boolean,integer)') is not null,
    to_regprocedure('public.payroll_net(bigint,bigint,bigint,integer,bigint)') is not null,
    to_regprocedure('public.pay_period_json(uuid)') is not null,
    to_regprocedure('public.effective_pay_net(uuid)') is not null,
    to_regprocedure('public.make_payslip(uuid,text)') is not null,
    to_regprocedure('public.settle_pay_reservations(uuid)') is not null,
    to_regprocedure('public.guard_pay_period()') is not null,
    to_regprocedure('public.apply_command_punishments_v4(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_punishments_v4()') is not null,
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.bar_settings') and attname='payment_delay_days' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.employees') and attname='payment_delay_days' and not attisdropped)
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612070011_pay_periods_and_payslips.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612070011_pay_periods_and_payslips.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0011$
select pg_advisory_xact_lock(763412001);
alter table public.bar_settings add column payment_delay_days integer not null default 5 check(payment_delay_days between 0 and 90);
alter table public.employees add column payment_delay_days integer check(payment_delay_days between 0 and 90);
create table public.unpaid_absences (
 id uuid primary key,employee_id uuid not null references public.employees(id) on delete restrict,
 starts_on date not null,ends_on date not null,reason text not null check(length(trim(reason))>=3),
 created_by uuid not null references public.profiles(id) on delete restrict,created_at timestamptz not null default clock_timestamp(),check(ends_on>=starts_on and ends_on-starts_on<366)
);
create table public.pay_periods (
 id uuid primary key,employee_id uuid not null references public.employees(id) on delete restrict,month text not null check(month~'^\d{4}-(0[1-9]|1[0-2])$'),
 starts_on date not null,ends_on date not null,scheduled_on date not null,delay_days integer not null check(delay_days between 0 and 90),
 status text not null default 'open' check(status in ('open','closed')),monthly_salary bigint not null check(monthly_salary>0),
 base bigint not null default 0,bonus bigint not null default 0,days_worked integer not null default 0,unpaid_days integer not null default 0,suspension_days integer not null default 0,
 deductions bigint not null default 0,adjustments bigint not null default 0,net bigint not null default 0 check(net>=0),closed_at timestamptz,
 created_by uuid not null references public.profiles(id) on delete restrict,created_at timestamptz not null default clock_timestamp(),
 unique(employee_id,month),check(ends_on>=starts_on),check(scheduled_on=ends_on+delay_days),check(deductions between 0 and base)
);
create table public.pay_reservations (
 period_id uuid not null references public.pay_periods(id) on delete restrict,debt_id uuid not null references public.debts(id) on delete restrict,
 amount bigint not null check(amount>0),repaid_externally bigint not null default 0,settled bigint not null default 0,recovered_after_payment bigint not null default 0,
 primary key(period_id,debt_id),check(repaid_externally>=0 and settled>=0 and repaid_externally+settled<=amount),check(recovered_after_payment between 0 and settled)
);
create index pay_reservations_debt_idx on public.pay_reservations(debt_id);
create table public.debt_recoveries (
 id uuid primary key default gen_random_uuid(),debt_id uuid not null references public.debts(id) on delete restrict,
 period_id uuid not null references public.pay_periods(id) on delete restrict,amount bigint not null check(amount>0),
 date date not null,method text not null check(method in ('cash','momo')),note text not null,created_at timestamptz not null default clock_timestamp(),created_by uuid not null references public.profiles(id) on delete restrict
);
create table public.pay_adjustments (
 id uuid primary key default gen_random_uuid(),employee_id uuid not null references public.employees(id) on delete restrict,
 month text not null check(month~'^\d{4}-(0[1-9]|1[0-2])$'),amount bigint not null check(amount<>0),reason text not null,
 source_id uuid not null,origin_period_id uuid references public.pay_periods(id) on delete restrict,created_at timestamptz not null default clock_timestamp(),
 unique(source_id,origin_period_id)
);
create table public.pay_adjustment_allocations (
 adjustment_id uuid primary key references public.pay_adjustments(id) on delete restrict,period_id uuid not null references public.pay_periods(id) on delete restrict
);
create table public.salary_payments (
 id uuid primary key,period_id uuid not null references public.pay_periods(id) on delete restrict,amount bigint not null check(amount>0),
 date date not null,method text not null check(method in ('cash','momo')),author uuid not null references public.profiles(id) on delete restrict,
 created_at timestamptz not null default clock_timestamp()
);
create index salary_payments_period_idx on public.salary_payments(period_id);
create table public.payslips (
 id uuid primary key default gen_random_uuid(),number text not null unique,period_id uuid not null references public.pay_periods(id) on delete restrict,
 previous_slip_id uuid unique references public.payslips(id) on delete restrict,reason text not null,snapshot jsonb not null,
 created_at timestamptz not null default clock_timestamp(),created_by uuid not null references public.profiles(id) on delete restrict
);
create index payslips_period_idx on public.payslips(period_id,created_at);
create sequence public.payslip_numbers;
revoke all on sequence public.payslip_numbers from public,anon,authenticated;
create table public.pay_corrections (
 id uuid primary key default gen_random_uuid(),period_id uuid not null references public.pay_periods(id) on delete restrict,
 previous_slip_id uuid not null references public.payslips(id) on delete restrict,reversal_amount bigint not null,replacement_amount bigint not null check(replacement_amount>=0),
 reason text not null check(length(trim(reason))>=5),created_at timestamptz not null default clock_timestamp(),created_by uuid not null references public.profiles(id) on delete restrict
);

create function public.next_pay_month(p_employee uuid,p_after text) returns text language sql stable security definer set search_path=public,pg_temp as $$
 select to_char(greatest((p_after||'-01')::date+interval '1 month',coalesce((select max((month||'-01')::date)+interval '1 month' from public.pay_periods where employee_id=p_employee and status='closed'),(p_after||'-01')::date+interval '1 month')),'YYYY-MM')
$$;
create function public.period_salary(p_monthly bigint,p_from date,p_to date,p_full_month boolean,p_unpaid integer default 0) returns bigint
language plpgsql immutable set search_path=public,pg_temp as $$
declare days integer;begin
 if p_monthly is null or p_monthly<0 or p_from is null or p_to is null or p_to<p_from or p_unpaid is null or p_unpaid<0 then raise exception 'Période ou salaire invalide.';end if;
 days:=greatest(0,p_to-p_from+1-p_unpaid);
 return greatest(0,least(p_monthly,case when p_full_month then p_monthly-(p_monthly*p_unpaid+29)/30 else p_monthly*days/30 end));
end $$;
create function public.payroll_net(p_base bigint,p_bonus bigint,p_debts bigint,p_cap integer,p_adjustment bigint default 0) returns jsonb
language plpgsql immutable set search_path=public,pg_temp as $$
declare deduction bigint;begin
 if least(p_base,p_bonus,p_debts)<0 or p_cap not between 0 and 100 then raise exception 'Salaire ou retenue invalide.';end if;
 deduction:=least(p_debts,p_base*p_cap/100);
 return jsonb_build_object('deductions',deduction,'net',greatest(0,p_base+p_bonus-deduction+p_adjustment));
end $$;
create function public.pay_period_json(p_id uuid) returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('id',p.id,'employeeId',p.employee_id,'month',p.month,'startsOn',p.starts_on,'endsOn',p.ends_on,'scheduledOn',p.scheduled_on,'delayDays',p.delay_days,'status',p.status,
 'monthlySalary',p.monthly_salary,'base',p.base,'bonus',p.bonus,'daysWorked',p.days_worked,'unpaidDays',p.unpaid_days,'suspensionDays',p.suspension_days,'deductions',p.deductions,'adjustments',p.adjustments,'net',p.net,'closedAt',p.closed_at,
 'reservations',coalesce((select jsonb_agg(jsonb_build_object('debtId',r.debt_id,'amount',r.amount,'repaidExternally',r.repaid_externally,'settled',r.settled,'recoveredAfterPayment',r.recovered_after_payment,'kind',case when exists(select 1 from public.punishments where debt_id=r.debt_id) then 'fine' else d.kind end,'note',d.note) order by d.date,d.id) from public.pay_reservations r join public.debts d on d.id=r.debt_id where r.period_id=p.id),'[]'),
 'adjustmentIds',coalesce((select jsonb_agg(adjustment_id) from public.pay_adjustment_allocations where period_id=p.id),'[]')) from public.pay_periods p where p.id=p_id
$$;
create function public.effective_pay_net(p_id uuid) returns bigint language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce((select replacement_amount from public.pay_corrections where period_id=p_id order by created_at desc,id desc limit 1),(select net from public.pay_periods where id=p_id))
$$;
create function public.make_payslip(p_id uuid,p_reason text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare period public.pay_periods%rowtype;previous uuid;paid bigint;actual date;net_v bigint;content jsonb;begin
 select * into strict period from public.pay_periods where id=p_id;
 select id into previous from public.payslips where period_id=p_id order by created_at desc,id desc limit 1;
 select coalesce(sum(amount),0),max(date) into paid,actual from public.salary_payments where period_id=p_id;
 net_v:=public.effective_pay_net(p_id);
 content:=jsonb_build_object('employee',(select jsonb_build_object('id',id,'name',name,'phone',phone,'sponsor',sponsor,'hiredOn',hired_on,'salary',period.monthly_salary,'status',status,'departedOn',departed_on,'color',color,'restDay',rest_day) from public.employees where id=period.employee_id),
 'organization',(select jsonb_build_object('barName',bar_name,'location',location) from public.bar_settings where id=1),
 'punishments',coalesce((select jsonb_agg(jsonb_build_object('id',id,'employeeId',employee_id,'date',date,'kind',kind,'reason',reason,'amount',amount,'month',month,'status',status,'author',author,'createdAt',created_at,'startsOn',starts_on,'endsOn',ends_on)) from public.punishments where employee_id=period.employee_id and status='validated' and (month=period.month or (kind='suspension' and starts_on<=period.ends_on and ends_on>=period.starts_on))),'[]'),
 'period',public.pay_period_json(p_id),'effectiveNet',net_v,'paid',paid,'remaining',greatest(0,net_v-paid),'actualPaidOn',actual,
 'payments',coalesce((select jsonb_agg(jsonb_build_object('id',id,'periodId',period_id,'amount',amount,'date',date,'method',method,'author',author) order by date,created_at) from public.salary_payments where period_id=p_id),'[]'),
 'sales',(select coalesce(sum(case when entry_mode='amount' then merchandise_value else (select sum(coalesce(l.sale_amount,l.sold*l.price)) from public.sale_lines l where l.sheet_id=s.id) end),0) from public.daily_sheets s where employee_id=period.employee_id and status='validated' and date between period.starts_on and period.ends_on),
 'cash',(select coalesce(sum(cash),0) from public.daily_sheets where employee_id=period.employee_id and status='validated' and date between period.starts_on and period.ends_on),
 'momo',(select coalesce(sum(momo),0) from public.daily_sheets where employee_id=period.employee_id and status='validated' and date between period.starts_on and period.ends_on),
 'debts',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'employeeId',employee_id,'date',date,'kind',kind,'amount',amount,'balance',balance,'note',note)) from public.debts d where employee_id=period.employee_id and balance>0),'[]'),
 'paidHistory',coalesce((select jsonb_agg(to_jsonb(h) order by h.date desc) from (
  select p.month as period,sum(s.amount)::bigint amount,max(s.date) date from public.pay_periods p join public.salary_payments s on s.period_id=p.id where p.employee_id=period.employee_id and p.id<>p_id group by p.id
  union all select month,net,paid_on from public.payrolls where employee_id=period.employee_id
 ) h),'[]'),
 'corrections',coalesce((select jsonb_agg(jsonb_build_object('id',id,'periodId',period_id,'previousSlipId',previous_slip_id,'reversalAmount',reversal_amount,'replacementAmount',replacement_amount,'reason',reason,'createdAt',created_at) order by created_at) from public.pay_corrections where period_id=p_id),'[]'),
 'adjustmentDetails',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'employeeId',employee_id,'month',month,'amount',amount,'reason',reason,'sourceId',source_id,'originPeriodId',origin_period_id)) from public.pay_adjustments a join public.pay_adjustment_allocations x on x.adjustment_id=a.id where x.period_id=p_id),'[]'));
 insert into public.payslips(number,period_id,previous_slip_id,reason,snapshot,created_by)
 values('PAIE-'||to_char(public.local_day(),'YYYY')||'-'||lpad(nextval('public.payslip_numbers')::text,7,'0'),p_id,previous,p_reason,content,auth.uid());
end $$;
create function public.settle_pay_reservations(p_id uuid) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.pay_reservations%rowtype;amount_v bigint;begin
 for r in select * from public.pay_reservations where period_id=p_id order by debt_id for update loop
  amount_v:=r.amount-r.repaid_externally-r.settled;
  if amount_v>0 then
   insert into public.settlements(debt_id,amount,date,method,note) values(r.debt_id,amount_v,public.local_day(),'payroll','Retenue de la période '||p_id);
   update public.debts set balance=balance-amount_v where id=r.debt_id;
   update public.pay_reservations set settled=settled+amount_v where period_id=p_id and debt_id=r.debt_id;
  end if;
 end loop;
end $$;
create function public.guard_pay_period() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if old.status='open' and new.status='open' and (to_jsonb(old)-array['ends_on','scheduled_on']) is not distinct from (to_jsonb(new)-array['ends_on','scheduled_on']) then return new;end if;
 if old.status<>'open' or new.status<>'closed' or (to_jsonb(old)-array['status','base','bonus','days_worked','unpaid_days','suspension_days','deductions','adjustments','net','closed_at']) is distinct from (to_jsonb(new)-array['status','base','bonus','days_worked','unpaid_days','suspension_days','deductions','adjustments','net','closed_at']) then raise exception 'Période validée : créez une correction liée au bulletin.';end if;
 return new;
end $$;
create trigger guard_update before update on public.pay_periods for each row execute function public.guard_pay_period();

alter function public.apply_command(uuid,jsonb) rename to apply_command_punishments_v4;
revoke all on function public.apply_command_punishments_v4(uuid,jsonb) from public,anon,authenticated;
create function public.apply_command(p_id uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare p jsonb:=p_command->'payload';action text:=p_command->>'type';actor public.profiles%rowtype;emp public.employees%rowtype;period public.pay_periods%rowtype;
 debt_v public.debts%rowtype;reservation public.pay_reservations%rowtype;pun public.punishments%rowtype;source_sheet public.daily_sheets%rowtype;
 target uuid;month_v text;start_v date;end_v date;delay_v integer;absence_v integer;suspension_v integer;days_v integer;base_v bigint;deduction_v bigint:=0;adjustment_v bigint;available bigint;remaining_v bigint;paid_v bigint;net_v bigint;reserved_v bigint;external_v bigint;amount_v bigint;old_net bigint;recoverable_v bigint;normal_v bigint;recovery_v bigint;previous uuid;event_id uuid:=gen_random_uuid();
begin
 if action not in ('employee.pay-delay','absence.create','payroll.open','payroll.close','payroll.payment','payroll.correct','payroll.pay','settings.update','debt.settle','punishment.validate','punishment.cancel','employee.salary','employee.depart') then return public.apply_command_punishments_v4(p_id,p_command);end if;
 if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true);end if;
 select * into strict actor from public.profiles where id=auth.uid();
 if action not in ('debt.settle','employee.depart') and actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.';end if;
 if action='payroll.pay' then raise exception 'Utilisez la période de paie et ses paiements partiels.';end if;
 if action='settings.update' then
  perform public.apply_command_punishments_v4(p_id,p_command);
  update public.bar_settings set payment_delay_days=case when p ? 'paymentDelayDays' then public.nat(p,'paymentDelayDays',90) else payment_delay_days end where id=1;
  return jsonb_build_object('ok',true,'replayed',false);
 elsif action='employee.depart' then
  start_v:=public.valid_date(p->>'date');
  if exists(select 1 from public.pay_periods where employee_id=(p->>'id')::uuid and status='closed' and ends_on>start_v) then raise exception 'Ce départ affecte une paie validée : une régularisation est nécessaire.';end if;
  if exists(select 1 from public.pay_periods where employee_id=(p->>'id')::uuid and status='open' and starts_on>start_v) then raise exception 'Le départ précède une période déjà ouverte.';end if;
  perform public.apply_command_punishments_v4(p_id,p_command);
  update public.pay_periods set ends_on=least(ends_on,start_v),scheduled_on=least(ends_on,start_v)+delay_days where employee_id=(p->>'id')::uuid and status='open';
  return jsonb_build_object('ok',true,'replayed',false);
 elsif action='employee.salary' then
  if exists(select 1 from public.pay_periods where employee_id=(p->>'id')::uuid and status='open') then raise exception 'Clôturez les périodes ouvertes avant de modifier le salaire.';end if;
  return public.apply_command_punishments_v4(p_id,p_command);
 elsif action='employee.pay-delay' then
  update public.employees set payment_delay_days=case when p->>'days' is null then null else public.nat(p,'days',90) end where id=(p->>'id')::uuid;
  if not found then raise exception 'Serveuse introuvable.';end if;
 elsif action='absence.create' then
  start_v:=(p->>'startsOn')::date;end_v:=(p->>'endsOn')::date;
  if exists(select 1 from public.pay_periods where employee_id=(p->>'employeeId')::uuid and status='closed' and starts_on<=end_v and ends_on>=start_v) then raise exception 'Période déjà clôturée : créez une correction de paie.';end if;
  insert into public.unpaid_absences(id,employee_id,starts_on,ends_on,reason,created_by) values((p->>'id')::uuid,(p->>'employeeId')::uuid,start_v,end_v,trim(p->>'reason'),actor.id);
 elsif action='payroll.open' then
  month_v:=p->>'month';if month_v is null or month_v!~'^\d{4}-(0[1-9]|1[0-2])$' or month_v>to_char(public.local_day(),'YYYY-MM') then raise exception 'Mois invalide.';end if;
  select * into emp from public.employees where id=(p->>'employeeId')::uuid;if not found or emp.salary<=0 then raise exception 'Définissez le salaire mensuel.';end if;
  if exists(select 1 from public.payrolls where employee_id=emp.id and month=month_v) then raise exception 'Ce mois possède déjà un paiement historique.';end if;
  start_v:=greatest((month_v||'-01')::date,emp.hired_on);end_v:=least(((month_v||'-01')::date+interval '1 month - 1 day')::date,coalesce(emp.departed_on,'infinity'::date));
  if start_v>end_v then raise exception 'Aucun jour de contrat dans ce mois.';end if;
  select coalesce(emp.payment_delay_days,payment_delay_days) into delay_v from public.bar_settings where id=1;
  insert into public.pay_periods(id,employee_id,month,starts_on,ends_on,scheduled_on,delay_days,monthly_salary,created_by) values((p->>'id')::uuid,emp.id,month_v,start_v,end_v,end_v+delay_v,delay_v,emp.salary,actor.id);
 elsif action='payroll.close' then
  target:=(p->>'id')::uuid;select * into period from public.pay_periods where id=target for update;
  if not found or period.status<>'open' then raise exception 'Période absente ou déjà clôturée.';end if;
  if period.ends_on>=public.local_day() then raise exception 'La période travaillée doit être terminée avant clôture.';end if;
  -- Unique calendar days prevent double deductions for overlapping absences/suspensions.
  select count(*) filter(where absent or suspended),count(*) filter(where suspended) into absence_v,suspension_v from (
   select exists(select 1 from public.unpaid_absences a where a.employee_id=period.employee_id and d::date between a.starts_on and a.ends_on) absent,
   exists(select 1 from public.punishments u where u.employee_id=period.employee_id and u.kind='suspension' and u.status='validated' and d::date between u.starts_on and u.ends_on) suspended
   from generate_series(period.starts_on::timestamp,period.ends_on::timestamp,interval '1 day') d
  ) x;
  days_v:=period.ends_on-period.starts_on+1-absence_v;
  base_v:=public.period_salary(period.monthly_salary,period.starts_on,period.ends_on,period.starts_on=(period.month||'-01')::date and period.ends_on=((period.month||'-01')::date+interval '1 month - 1 day')::date,absence_v);
  remaining_v:=base_v*(select deduction_cap from public.bar_settings where id=1)/100;
  for debt_v in select * from public.debts where employee_id=period.employee_id and date<=period.ends_on and balance>0 order by date,id for update loop
   select coalesce(sum(amount-repaid_externally-settled),0) into reserved_v from public.pay_reservations where debt_id=debt_v.id;
   available:=least(greatest(0,debt_v.balance-reserved_v),remaining_v);exit when remaining_v=0;
   if available>0 then insert into public.pay_reservations(period_id,debt_id,amount) values(target,debt_v.id,available);deduction_v:=deduction_v+available;remaining_v:=remaining_v-available;end if;
  end loop;
  insert into public.pay_adjustment_allocations select a.id,target from public.pay_adjustments a where a.employee_id=period.employee_id and a.month<=period.month and not exists(select 1 from public.pay_adjustment_allocations x where x.adjustment_id=a.id);
  select coalesce(sum(a.amount),0) into adjustment_v from public.pay_adjustments a join public.pay_adjustment_allocations x on x.adjustment_id=a.id where x.period_id=target;
  net_v:=greatest(0,base_v+public.nat(p,'bonus')-deduction_v+adjustment_v);
  update public.pay_periods set status='closed',base=base_v,bonus=public.nat(p,'bonus'),days_worked=days_v,unpaid_days=absence_v,suspension_days=suspension_v,deductions=deduction_v,adjustments=adjustment_v,net=net_v,closed_at=clock_timestamp() where id=target;
  if net_v=0 then perform public.settle_pay_reservations(target);end if;
  perform public.make_payslip(target,'Validation de la période');
 elsif action='payroll.payment' then
  target:=(p->>'periodId')::uuid;select * into period from public.pay_periods where id=target for update;
  if not found or period.status<>'closed' then raise exception 'Clôturez d’abord la période.';end if;
  start_v:=public.valid_date(p->>'date');
  if start_v<period.scheduled_on then raise exception 'Paiement prévu à partir du %.',period.scheduled_on;end if;
  select coalesce(sum(amount),0) into paid_v from public.salary_payments where period_id=target;
  amount_v:=public.nat(p,'amount');net_v:=public.effective_pay_net(target);
  if amount_v=0 or amount_v>net_v-paid_v then raise exception 'Le versement dépasse le reste dû.';end if;
  insert into public.salary_payments(id,period_id,amount,date,method,author) values((p->>'id')::uuid,target,amount_v,start_v,p->>'method',actor.id);
  if paid_v+amount_v=net_v then perform public.settle_pay_reservations(target);end if;
  perform public.make_payslip(target,'Paiement '||amount_v||' FCFA');
 elsif action='payroll.correct' then
  target:=(p->>'id')::uuid;select * into period from public.pay_periods where id=target for update;
  if not found or period.status<>'closed' or length(trim(coalesce(p->>'reason','')))<5 then raise exception 'Période validée et motif détaillé obligatoires.';end if;
  net_v:=public.nat(p,'net');select coalesce(sum(amount),0) into paid_v from public.salary_payments where period_id=target;
  if net_v<paid_v then raise exception 'Le net corrigé ne peut pas être inférieur aux versements déjà effectués.';end if;
  old_net:=public.effective_pay_net(target);select id into previous from public.payslips where period_id=target order by created_at desc,id desc limit 1;
  insert into public.pay_corrections(period_id,previous_slip_id,reversal_amount,replacement_amount,reason,created_by) values(target,previous,-old_net,net_v,trim(p->>'reason'),actor.id);
  if net_v=paid_v then perform public.settle_pay_reservations(target);end if;
  perform public.make_payslip(target,trim(p->>'reason'));
 elsif action='debt.settle' then
  select * into debt_v from public.debts where id=(p->>'id')::uuid for update;if not found then raise exception 'Dette introuvable.';end if;
  select * into source_sheet from public.daily_sheets where id=debt_v.sheet_id;
  if source_sheet.manager_id is not null and actor.role='manager' and source_sheet.manager_id<>actor.id then raise exception 'Cette dette appartient à un autre compte gérant.';end if;
  amount_v:=public.nat(p,'amount');start_v:=public.valid_date(p->>'date');
  select coalesce(sum(amount-repaid_externally-settled),0),coalesce(sum(settled-recovered_after_payment),0) into reserved_v,recoverable_v from public.pay_reservations where debt_id=debt_v.id;
  if amount_v=0 or amount_v>debt_v.balance+recoverable_v or start_v<debt_v.date or coalesce(p->>'method','') not in ('cash','momo') then raise exception 'Montant, date ou mode de remboursement invalide.';end if;
  normal_v:=least(amount_v,debt_v.balance);recovery_v:=amount_v-normal_v;
  external_v:=greatest(0,normal_v-greatest(0,debt_v.balance-reserved_v));
  if normal_v>0 then insert into public.settlements(debt_id,amount,date,method,note) values(debt_v.id,normal_v,start_v,p->>'method',coalesce(p->>'note',''));update public.debts set balance=balance-normal_v where id=debt_v.id;end if;
  if source_sheet.manager_id is not null then insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,created_by) values(source_sheet.manager_id,start_v,'repayment',0,case when p->>'method'='cash' then amount_v else 0 end,case when p->>'method'='momo' then amount_v else 0 end,-normal_v,'Remboursement : '||debt_v.note,actor.id);end if;
  for reservation in select * from public.pay_reservations where debt_id=debt_v.id and amount>repaid_externally+settled order by period_id for update loop
   exit when external_v=0;available:=least(external_v,reservation.amount-reservation.repaid_externally-reservation.settled);
   select * into strict period from public.pay_periods where id=reservation.period_id;
   update public.pay_reservations set repaid_externally=repaid_externally+available where period_id=reservation.period_id and debt_id=debt_v.id;
   insert into public.pay_adjustments(employee_id,month,amount,reason,source_id,origin_period_id) values(debt_v.employee_id,public.next_pay_month(debt_v.employee_id,period.month),available,'Dette remboursée après clôture : '||debt_v.note,p_id,period.id);
   external_v:=external_v-available;
  end loop;
  for reservation in select * from public.pay_reservations where debt_id=debt_v.id and settled>recovered_after_payment order by period_id for update loop
   exit when recovery_v=0;available:=least(recovery_v,reservation.settled-reservation.recovered_after_payment);select * into strict period from public.pay_periods where id=reservation.period_id;
   update public.pay_reservations set recovered_after_payment=recovered_after_payment+available where period_id=period.id and debt_id=debt_v.id;
   insert into public.debt_recoveries(debt_id,period_id,amount,date,method,note,created_by) values(debt_v.id,period.id,available,start_v,p->>'method',coalesce(p->>'note',''),actor.id);
   insert into public.pay_adjustments(employee_id,month,amount,reason,source_id,origin_period_id) values(debt_v.employee_id,public.next_pay_month(debt_v.employee_id,period.month),available,'Remboursement après retenue sur salaire : '||debt_v.note,p_id,period.id);
   recovery_v:=recovery_v-available;
  end loop;
 elsif action='punishment.validate' then
  select * into pun from public.punishments where id=(p->>'id')::uuid;
  if exists(select 1 from public.pay_periods where employee_id=pun.employee_id and status='closed' and ((pun.kind='suspension' and starts_on<=pun.ends_on and ends_on>=pun.starts_on) or month=pun.month)) then raise exception 'Période déjà clôturée : choisissez une période ouverte ou créez une correction de paie.';end if;
  return public.apply_command_punishments_v4(p_id,p_command);
 elsif action='punishment.cancel' then
  select * into pun from public.punishments where id=(p->>'id')::uuid;
  -- A fine already held or paid is restored through a following-period adjustment.
  if pun.debt_id is not null then
   for reservation in select * from public.pay_reservations where debt_id=pun.debt_id loop
    select * into strict period from public.pay_periods where id=reservation.period_id;
    available:=reservation.amount-reservation.repaid_externally-reservation.recovered_after_payment;
    if available>0 then insert into public.pay_adjustments(employee_id,month,amount,reason,source_id,origin_period_id) values(pun.employee_id,public.next_pay_month(pun.employee_id,period.month),available,'Amende annulée : '||pun.reason,event_id,period.id);end if;
    update public.pay_reservations set repaid_externally=amount-settled,recovered_after_payment=settled where period_id=reservation.period_id and debt_id=pun.debt_id;
   end loop;
  elsif pun.kind='suspension' and pun.status='validated' then
   for period in select * from public.pay_periods where employee_id=pun.employee_id and status='closed' and starts_on<=pun.ends_on and ends_on>=pun.starts_on loop
    select count(*) filter(where absent or suspended),count(*) filter(where absent or other_suspended) into absence_v,suspension_v from (
     select exists(select 1 from public.unpaid_absences a where a.employee_id=pun.employee_id and d::date between a.starts_on and a.ends_on) absent,
      exists(select 1 from public.punishments u where u.employee_id=pun.employee_id and u.kind='suspension' and u.status='validated' and d::date between u.starts_on and u.ends_on) suspended,
      exists(select 1 from public.punishments u where u.employee_id=pun.employee_id and u.id<>pun.id and u.kind='suspension' and u.status='validated' and d::date between u.starts_on and u.ends_on) other_suspended
     from generate_series(period.starts_on::timestamp,period.ends_on::timestamp,interval '1 day') d
    ) x;
    base_v:=public.period_salary(period.monthly_salary,period.starts_on,period.ends_on,period.starts_on=(period.month||'-01')::date and period.ends_on=((period.month||'-01')::date+interval '1 month - 1 day')::date,absence_v);
    available:=public.period_salary(period.monthly_salary,period.starts_on,period.ends_on,period.starts_on=(period.month||'-01')::date and period.ends_on=((period.month||'-01')::date+interval '1 month - 1 day')::date,suspension_v)-base_v;
    if available>0 then insert into public.pay_adjustments(employee_id,month,amount,reason,source_id,origin_period_id) values(pun.employee_id,public.next_pay_month(pun.employee_id,period.month),available,'Mise à pied annulée : '||pun.reason,event_id,period.id);end if;
   end loop;
  end if;
  return public.apply_command_punishments_v4(p_id,p_command);
 end if;
 return public.finish_command(p_id,p_command);
end $$;

alter function public.get_snapshot() rename to get_snapshot_punishments_v4;
revoke all on function public.get_snapshot_punishments_v4() from public,anon,authenticated;
create function public.get_snapshot() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;begin
 result:=public.get_snapshot_punishments_v4();
 result:=jsonb_set(result,'{data,settings,paymentDelayDays}',to_jsonb((select payment_delay_days from public.bar_settings where id=1)));
 result:=jsonb_set(result,'{data,employees}',coalesce((select jsonb_agg(item||jsonb_build_object('paymentDelayDays',e.payment_delay_days)) from jsonb_array_elements(result#>'{data,employees}') item join public.employees e on e.id=(item->>'id')::uuid),'[]'));
 result:=jsonb_set(result,'{data,absences}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'employeeId',employee_id,'startsOn',starts_on,'endsOn',ends_on,'reason',reason)) from public.unpaid_absences),'[]'));
 result:=jsonb_set(result,'{data,payPeriods}',coalesce((select jsonb_agg(public.pay_period_json(id) order by month,id) from public.pay_periods),'[]'));
 result:=jsonb_set(result,'{data,salaryPayments}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'periodId',period_id,'amount',amount,'date',date,'method',method,'author',author) order by created_at) from public.salary_payments),'[]'));
 result:=jsonb_set(result,'{data,debtRecoveries}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'debtId',debt_id,'periodId',period_id,'amount',amount,'date',date,'method',method,'note',note) order by created_at) from public.debt_recoveries),'[]'));
 result:=jsonb_set(result,'{data,payAdjustments}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'employeeId',employee_id,'month',month,'amount',amount,'reason',reason,'sourceId',source_id,'originPeriodId',origin_period_id)) from public.pay_adjustments),'[]'));
 result:=jsonb_set(result,'{data,payCorrections}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'periodId',period_id,'previousSlipId',previous_slip_id,'reversalAmount',reversal_amount,'replacementAmount',replacement_amount,'reason',reason,'createdAt',created_at) order by created_at) from public.pay_corrections),'[]'));
 result:=jsonb_set(result,'{data,payslips}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'number',number,'periodId',period_id,'previousSlipId',previous_slip_id,'reason',reason,'createdAt',created_at,'snapshot',snapshot) order by created_at) from public.payslips),'[]'));
 return result;
end $$;

do $$ declare t text;begin
 foreach t in array array['unpaid_absences','pay_periods','pay_reservations','pay_adjustments','pay_adjustment_allocations','salary_payments','payslips','pay_corrections','debt_recoveries'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('create policy deny_direct_access on public.%I for all to anon,authenticated using(false) with check(false)',t);
  execute format('create trigger audit_change after insert or update on public.%I for each row execute function public.capture_audit()',t);
  if t in ('pay_periods','pay_reservations') then execute format('create trigger no_deletion before delete on public.%I for each row execute function public.forbid_mutation()',t);
  else execute format('create trigger immutable_entry before update or delete on public.%I for each row execute function public.forbid_mutation()',t);end if;
 end loop;
end $$;
revoke all on function public.next_pay_month(uuid,text),public.period_salary(bigint,date,date,boolean,integer),public.payroll_net(bigint,bigint,bigint,integer,bigint),public.pay_period_json(uuid),public.effective_pay_net(uuid),public.make_payslip(uuid,text),public.settle_pay_reservations(uuid),public.guard_pay_period(),public.apply_command(uuid,jsonb),public.get_snapshot() from public,anon,authenticated;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot(),public.period_salary(bigint,date,date,boolean,integer),public.payroll_net(bigint,bigint,bigint,integer,bigint) to authenticated;
notify pgrst,'reload schema';
$migration_0011$;
    raise notice '202612070011_pay_periods_and_payslips.sql : installee.';
  end if;
end $etape_0011$;

-- 202612070012_stock_corrections.sql
do $etape_0012$
declare installed boolean[] := array[
    to_regclass('public.stock_reversals') is not null,
    to_regclass('public.inventory_sales_daily') is not null,
    to_regprocedure('public.inventory_statistics(date,date,text)') is not null,
    to_regprocedure('public.apply_command_payroll_v4(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_payroll_v4()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612070012_stock_corrections.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612070012_stock_corrections.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0012$
create table public.stock_reversals (
 id uuid primary key default gen_random_uuid(),receipt_id uuid unique references public.stock_receipts(id) on delete restrict,
 inventory_id uuid unique references public.inventory_sessions(id) on delete restrict,reason text not null check(length(trim(reason))>=5),
 date date not null default public.local_day(),created_at timestamptz not null default clock_timestamp(),created_by uuid not null references public.profiles(id) on delete restrict,
 check((receipt_id is null)<>(inventory_id is null))
);
alter table public.stock_reversals enable row level security;
revoke all on public.stock_reversals from public,anon,authenticated;
create policy deny_direct_access on public.stock_reversals for all to anon,authenticated using(false) with check(false);
create trigger audit_change after insert on public.stock_reversals for each row execute function public.capture_audit();
create trigger immutable_entry before update or delete on public.stock_reversals for each row execute function public.forbid_mutation();
create view public.inventory_sales_daily with(security_barrier=true) as
select i.date,l.product_id,p.family,sum(l.sold)::bigint bottles,sum(l.sold*l.price)::bigint sales,sum(public.product_gain(l.sold,l.cost,l.price))::bigint gain
from public.inventory_sessions i join public.inventory_lines l on l.inventory_id=i.id join public.products p on p.id=l.product_id
where i.kind='periodic' and not exists(select 1 from public.stock_reversals r where r.inventory_id=i.id)
group by i.date,l.product_id,p.family;
revoke all on public.inventory_sales_daily from public,anon,authenticated;
create function public.inventory_statistics(p_from date,p_to date,p_family text default null) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare rows_v jsonb;begin
 perform public.require_secure_session(false);
 if not exists(select 1 from public.profiles where id=auth.uid() and role='admin') then raise exception 'Action réservée à l’administrateur.';end if;
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>365 or (p_family is not null and p_family not in ('sobebra','other')) then raise exception 'Période ou famille invalide.';end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.units desc,r.sales desc,r.name),'[]') into rows_v from (
 select p.id,p.name,p.family,coalesce(sum(d.bottles),0)::bigint units,coalesce(sum(d.sales),0)::bigint sales,coalesce(sum(d.gain),0)::bigint gain
 from public.products p left join public.inventory_sales_daily d on d.product_id=p.id and d.date between p_from and p_to where p_family is null or p.family=p_family group by p.id) r;
 return jsonb_build_object('products',rows_v);
end $$;
alter function public.apply_command(uuid,jsonb) rename to apply_command_payroll_v4;
revoke all on function public.apply_command_payroll_v4(uuid,jsonb) from public,anon,authenticated;
create function public.apply_command(p_id uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare p jsonb:=p_command->'payload';action text:=p_command->>'type';receipt public.stock_receipts%rowtype;inv public.inventory_sessions%rowtype;l public.inventory_lines%rowtype;prod public.products%rowtype;baseline public.inventory_baselines%rowtype;previous uuid;delta bigint;reason_v text;
begin
 if action not in ('stock.receipt.reverse','inventory.reverse') then return public.apply_command_payroll_v4(p_id,p_command);end if;
 if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true);end if;
 if not exists(select 1 from public.profiles where id=auth.uid() and role='admin') then raise exception 'Action réservée à l’administrateur.';end if;
 reason_v:=trim(coalesce(p->>'reason',''));if length(reason_v)<5 then raise exception 'Motif détaillé obligatoire.';end if;
 if action='stock.receipt.reverse' then
  select * into receipt from public.stock_receipts where id=(p->>'id')::uuid;if not found then raise exception 'Livraison introuvable.';end if;
  if exists(select 1 from public.stock_reversals where receipt_id=receipt.id) then raise exception 'Livraison déjà annulée.';end if;
  select * into strict baseline from public.inventory_baselines where product_id=receipt.product_id;
  if receipt.created_at<=baseline.at then raise exception 'Livraison déjà incluse dans un comptage : annulez les comptages concernés en premier.';end if;
  select * into strict prod from public.products where id=receipt.product_id for update;
  if prod.stock<receipt.quantity then raise exception 'Stock insuffisant pour inverser cette livraison.';end if;
  update public.products set stock=stock-receipt.quantity where id=prod.id;
  insert into public.stock_movements(date,product_id,quantity,type,note) values(public.local_day(),prod.id,-receipt.quantity,'supply','Écriture inverse livraison : '||reason_v);
  insert into public.stock_reversals(receipt_id,reason,created_by) values(receipt.id,reason_v,auth.uid());
 else
  select * into inv from public.inventory_sessions where id=(p->>'id')::uuid;if not found then raise exception 'Inventaire introuvable.';end if;
  if exists(select 1 from public.stock_reversals where inventory_id=inv.id) then raise exception 'Inventaire déjà annulé.';end if;
  for l in select * from public.inventory_lines where inventory_id=inv.id order by product_id loop
   select * into strict baseline from public.inventory_baselines where product_id=l.product_id;
   if baseline.inventory_id is distinct from inv.id then raise exception 'Annulez les comptages plus récents avant celui-ci.';end if;
   select * into strict prod from public.products where id=l.product_id for update;delta:=l.previous_stock-l.counted;
   if prod.stock+delta<0 then raise exception 'Stock insuffisant pour inverser ce comptage.';end if;
   update public.products set stock=stock+delta where id=prod.id;
   insert into public.stock_movements(date,product_id,quantity,type,note) values(public.local_day(),prod.id,delta,'reversal','Écriture inverse inventaire : '||reason_v);
   select i.id into previous from public.inventory_sessions i join public.inventory_lines il on il.inventory_id=i.id where il.product_id=prod.id and i.created_at<inv.created_at and not exists(select 1 from public.stock_reversals r where r.inventory_id=i.id) order by i.created_at desc limit 1;
   update public.inventory_baselines set quantity=l.baseline_quantity,at=l.opening_at,inventory_id=previous where product_id=prod.id;
  end loop;
  insert into public.stock_reversals(inventory_id,reason,created_by) values(inv.id,reason_v,auth.uid());
 end if;
 return public.finish_command(p_id,p_command);
end $$;
alter function public.get_snapshot() rename to get_snapshot_payroll_v4;
revoke all on function public.get_snapshot_payroll_v4() from public,anon,authenticated;
create function public.get_snapshot() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;begin
 result:=public.get_snapshot_payroll_v4();
 result:=jsonb_set(result,'{data,stockReversals}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'receiptId',receipt_id,'inventoryId',inventory_id,'reason',reason,'date',date) order by created_at) from public.stock_reversals),'[]'));
 return result;
end $$;
-- Initial counts can be replaced only after the original count has been reversed.
do $$ declare def text;begin
 select pg_get_functiondef('public.apply_command_stock_v4(uuid,jsonb)'::regprocedure) into def;
 def:=replace(def,'i.kind=''initial'') then raise exception','i.kind=''initial'' and not exists(select 1 from public.stock_reversals r where r.inventory_id=i.id)) then raise exception');
 def:=replace(def,'and i.kind=''periodic'' and sheet.created_at>il.opening_at','and i.kind=''periodic'' and not exists(select 1 from public.stock_reversals r where r.inventory_id=i.id) and sheet.created_at>il.opening_at');
 execute def;
end $$;
revoke all on function public.apply_command(uuid,jsonb),public.get_snapshot(),public.inventory_statistics(date,date,text) from public,anon,authenticated;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot(),public.inventory_statistics(date,date,text) to authenticated;
notify pgrst,'reload schema';
$migration_0012$;
    raise notice '202612070012_stock_corrections.sql : installee.';
  end if;
end $etape_0012$;

-- 202612080013_live_qa_corrections.sql
do $etape_0013$
declare installed boolean[] := array[
    to_regprocedure('public.apply_command_pre_021(uuid,jsonb)') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612080013_live_qa_corrections.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612080013_live_qa_corrections.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0013$
-- Correct the production sheet reversal and preserve the prices of future custody entries.
-- Existing sheets, debts, ledger entries and audit records are never rewritten.
set local lock_timeout = '15s';
select pg_advisory_xact_lock(763412001);

do $corrections$
declare original text; corrected text;
begin
  if to_regprocedure('public.apply_command_stock_v4(uuid,jsonb)') is null
     or to_regclass('public.stock_reversals') is null then
    raise exception 'Installez les migrations 001 a 012 avant le correctif 013.';
  end if;
  select pg_get_functiondef('public.apply_command_stock_v4(uuid,jsonb)'::regprocedure) into original;
  corrected := replace(original,
    'from public.debts where sheet_id=sheet.id and balance<>amount',
    'from public.debts d where d.sheet_id=sheet.id and d.balance<>d.amount');
  corrected := replace(corrected,
    'select id,balance,public.local_day(),''reversal'',reason_v from public.debts where sheet_id=sheet.id and balance>0',
    'select d.id,d.balance,public.local_day(),''reversal'',reason_v from public.debts d where d.sheet_id=sheet.id and d.balance>0');
  corrected := replace(corrected,
    'jsonb_build_object(''productId'',prod.id,''quantity'',quantity,''price'',prod.price,''stockUnit'',''bottle'')',
    'jsonb_build_object(''productId'',prod.id,''quantity'',quantity,''price'',prod.price,''stockUnit'',''bottle'',''pack'',prod.pack,''casePrice'',prod.case_price,''amount'',amount)');
  if position('d.balance<>d.amount' in corrected)=0
     or position('select d.id,d.balance,public.local_day()' in corrected)=0
     or position('''pack'',prod.pack,''casePrice'',prod.case_price,''amount'',amount' in corrected)=0 then
    raise exception 'Fonction stock inattendue : aucun correctif partiel ne sera applique.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $corrections$;

revoke all on function public.apply_command_stock_v4(uuid,jsonb) from public,anon,authenticated;
notify pgrst,'reload schema';
select 'Correctif SQL 013 termine' as resultat;
$migration_0013$;
    raise notice '202612080013_live_qa_corrections.sql : installee.';
  end if;
end $etape_0013$;

-- 202612090014_daily_product_totals.sql
do $etape_0014$
declare installed boolean[] := array[
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.day_closures') and attname='product_totals' and not attisdropped),
    to_regprocedure('public.prepare_daily_product_totals(date,jsonb)') is not null,
    to_regprocedure('public.apply_command_before_014(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_before_014()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612090014_daily_product_totals.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612090014_daily_product_totals.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0014$
set local lock_timeout = '15s';
select pg_advisory_xact_lock(763412001);

alter table public.day_closures
 add column product_totals jsonb not null default '[]'::jsonb
 check (jsonb_typeof(product_totals)='array' and jsonb_array_length(product_totals)<=100);

create function public.prepare_daily_product_totals(p_date date,p_lines jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
 item jsonb;product public.products%rowtype;result jsonb:='[]'::jsonb;
 sold_v bigint;cases_v bigint;detail_sold bigint;detail_cases bigint;detail_amount bigint;detail_cost bigint;
 extra_sold bigint;extra_cases bigint;amount_v bigint;cost_v bigint;total_v bigint:=0;expected_v bigint;
begin
 if p_date is null or jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines)>100 then
  raise exception 'La date ou la liste des quantités du rapport est invalide.';
 end if;
 if (select count(distinct line->>'productId') from jsonb_array_elements(p_lines) line)<>jsonb_array_length(p_lines) then
  raise exception 'Une boisson apparaît plusieurs fois dans le rapport journalier.';
 end if;
 if exists(
  select 1 from public.sale_lines l join public.daily_sheets s on s.id=l.sheet_id
  where s.date=p_date and s.status='validated' and l.sold>0
    and not exists(select 1 from jsonb_array_elements(p_lines) item where item->>'productId'=l.product_id::text)
 ) then raise exception 'Le rapport doit inclure toutes les boissons déjà détaillées sur les fiches.'; end if;

 for item in select value from jsonb_array_elements(p_lines) loop
  select * into product from public.products where id=(item->>'productId')::uuid;
  if not found then raise exception 'Produit introuvable dans le rapport journalier.'; end if;
  sold_v:=public.nat(item,'sold',100000);
  cases_v:=case when item ? 'casesSold' then public.nat(item,'casesSold',100000) else 0 end;
  if cases_v*product.pack>sold_v or (product.family='other' and cases_v>0) then
   raise exception 'Vérifiez les bouteilles et les casiers vendus pour %.',product.name;
  end if;
  select coalesce(sum(l.sold),0),coalesce(sum(l.cases_sold),0),
    coalesce(sum(coalesce(l.sale_amount,l.sold*l.price)),0),coalesce(sum(l.sold*l.cost),0)
   into detail_sold,detail_cases,detail_amount,detail_cost
   from public.sale_lines l join public.daily_sheets s on s.id=l.sheet_id
   where s.date=p_date and s.status='validated' and l.product_id=product.id;
  if sold_v<detail_sold or cases_v<detail_cases then
   raise exception 'Le total vendu pour % ne peut pas être inférieur aux quantités déjà détaillées.',product.name;
  end if;
  extra_sold:=sold_v-detail_sold;extra_cases:=cases_v-detail_cases;
  amount_v:=detail_amount+case when product.family='sobebra'
    then extra_cases*product.case_price+(extra_sold-extra_cases*product.pack)*product.price
    else extra_sold*product.price end;
  cost_v:=detail_cost+extra_sold*product.cost;
  total_v:=total_v+amount_v;
  if sold_v>0 then
   result:=result||jsonb_build_array(jsonb_build_object(
    'productId',product.id,'name',product.name,'sold',sold_v,'casesSold',cases_v,
    'price',product.price,'cost',product.cost,'casePrice',product.case_price,
    'amount',amount_v,'costAmount',cost_v));
  end if;
 end loop;

 select coalesce(sum(case when s.entry_mode='amount' then s.merchandise_value
   else coalesce((select sum(coalesce(l.sale_amount,l.sold*l.price)) from public.sale_lines l where l.sheet_id=s.id),0) end),0)
  into expected_v from public.daily_sheets s where s.date=p_date and s.status='validated';
 if total_v<>expected_v then
  raise exception 'Les quantités saisies représentent % FCFA, alors que les fiches totalisent % FCFA. Ajustez les quantités de boissons ou de casiers.',total_v,expected_v;
 end if;
 return result;
end $$;
revoke all on function public.prepare_daily_product_totals(date,jsonb) from public,anon,authenticated;

-- Make the validated product totals part of the same immutable closure insert.
do $closure_writer$
declare original text;corrected text;old_insert text;new_insert text;
begin
 if to_regprocedure('public.apply_command_legacy_v2(uuid,jsonb)') is null then
  raise exception 'Fonction de clôture historique introuvable.';
 end if;
 select pg_get_functiondef('public.apply_command_legacy_v2(uuid,jsonb)'::regprocedure) into original;
 old_insert:='insert into public.day_closures(date,note) values(current_date_value,note_value);';
 new_insert:='insert into public.day_closures(date,note,product_totals) values(current_date_value,note_value,coalesce(nullif(current_setting(''comptoir.daily_product_totals'',true),''''),''[]'')::jsonb);';
 corrected:=replace(original,old_insert,new_insert);
 if corrected is not distinct from original and position(new_insert in original)=0 then
  raise exception 'Corps inattendu pour l''enregistrement de la clôture.';
 end if;
 if corrected is distinct from original then execute corrected; end if;
end $closure_writer$;

alter function public.apply_command(uuid,jsonb) rename to apply_command_before_014;
revoke all on function public.apply_command_before_014(uuid,jsonb) from public,anon,authenticated;
create function public.apply_command(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare action text:=p_command->>'type';p jsonb:=p_command->'payload';actor public.profiles%rowtype;report jsonb;
begin
 if action='day.close' and p ? 'productTotals' then
  perform pg_advisory_xact_lock(763412001);
  perform public.require_secure_session(true);
  select * into strict actor from public.profiles where id=auth.uid();
  if actor.role not in ('admin','manager') then raise exception 'Action réservée au gérant ou à l’administrateur.'; end if;
  report:=public.prepare_daily_product_totals(public.valid_date(p->>'date'),p->'productTotals');
  perform set_config('comptoir.daily_product_totals',report::text,true);
 end if;
 return public.apply_command_before_014(p_id,p_command);
end $$;
revoke all on function public.apply_command(uuid,jsonb) from public,anon;
grant execute on function public.apply_command(uuid,jsonb) to authenticated;

-- Return saved closure totals in snapshots so every report uses the same day-level source.
alter function public.get_snapshot() rename to get_snapshot_before_014;
revoke all on function public.get_snapshot_before_014() from public,anon,authenticated;
create function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;item jsonb;rows jsonb:='[]'::jsonb;
begin
 result:=public.get_snapshot_before_014();
 for item in select value from jsonb_array_elements(result#>'{data,closures}') loop
  item:=item||jsonb_build_object('productTotals',coalesce((select product_totals from public.day_closures where id=(item->>'id')::uuid),'[]'::jsonb));
  rows:=rows||jsonb_build_array(item);
 end loop;
 result:=jsonb_set(result,'{data,closures}',rows);
 result:=jsonb_set(result,'{data,dailyProductReportVersion}','1'::jsonb);
 return result;
end $$;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.get_snapshot() to authenticated;

-- Closed days with product totals replace their unassigned amount sheets in product statistics.
create or replace view public.product_sales_daily with (security_barrier=true) as
select s.date,l.product_id,p.family,sum(l.sold)::bigint as bottles,
 sum(coalesce(l.sale_amount,l.sold*l.price))::bigint as sales,
 sum(coalesce(l.sale_amount,l.sold*l.price)-l.sold*l.cost)::bigint as gain
from public.daily_sheets s join public.sale_lines l on l.sheet_id=s.id join public.products p on p.id=l.product_id
where s.status='validated' and not exists(
 select 1 from public.day_closures c where c.date=s.date and jsonb_array_length(c.product_totals)>0)
group by s.date,l.product_id,p.family
union all
select c.date,p.id,p.family,
 sum((item->>'sold')::bigint)::bigint as bottles,
 sum((item->>'amount')::bigint)::bigint as sales,
 sum((item->>'amount')::bigint-(item->>'costAmount')::bigint)::bigint as gain
from public.day_closures c cross join lateral jsonb_array_elements(c.product_totals) item
join public.products p on p.id=(item->>'productId')::uuid
where jsonb_array_length(c.product_totals)>0
group by c.date,p.id,p.family;
revoke all on public.product_sales_daily from public,anon,authenticated;
notify pgrst,'reload schema';
$migration_0014$;
    raise notice '202612090014_daily_product_totals.sql : installee.';
  end if;
end $etape_0014$;

-- 202612090015_daily_product_totals_fix.sql
do $etape_0015$
declare installed boolean[] := array[
    to_regprocedure('public.get_snapshot_pre_018()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612090015_daily_product_totals_fix.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612090015_daily_product_totals_fix.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0015$
-- Fix daily closure validation after migration 014 and keep purchase costs admin-only.
set local lock_timeout = '15s';
select pg_advisory_xact_lock(763412001);

do $daily_totals_fix$
declare original text; corrected text;
begin
  if to_regprocedure('public.prepare_daily_product_totals(date,jsonb)') is null then
    raise exception 'Installez la migration 014 avant ce correctif.';
  end if;
  select pg_get_functiondef('public.prepare_daily_product_totals(date,jsonb)'::regprocedure) into original;
  corrected := replace(original,
    'from jsonb_array_elements(p_lines) item where item->>''productId''=l.product_id::text',
    'from jsonb_array_elements(p_lines) as entered(value) where entered.value->>''productId''=l.product_id::text');
  if position('as entered(value) where entered.value->>''productId''=l.product_id::text' in corrected)=0 then
    raise exception 'Fonction de rapport inattendue : aucun correctif partiel applique.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $daily_totals_fix$;
revoke all on function public.prepare_daily_product_totals(date,jsonb) from public,anon,authenticated;

create or replace function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb; item jsonb; totals jsonb; rows jsonb:='[]'::jsonb;
begin
  result:=public.get_snapshot_before_014();
  for item in select value from jsonb_array_elements(result#>'{data,closures}') loop
    select product_totals into totals from public.day_closures where id=(item->>'id')::uuid;
    if result#>>'{profile,role}' is distinct from 'admin' then
      select coalesce(jsonb_agg(line.value||jsonb_build_object('cost',0,'costAmount',0)),'[]'::jsonb)
        into totals from jsonb_array_elements(coalesce(totals,'[]'::jsonb)) as line(value);
    end if;
    rows:=rows||jsonb_build_array(item||jsonb_build_object('productTotals',coalesce(totals,'[]'::jsonb)));
  end loop;
  result:=jsonb_set(result,'{data,closures}',rows);
  result:=jsonb_set(result,'{data,dailyProductReportVersion}','1'::jsonb);
  return result;
end $$;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.get_snapshot() to authenticated;
notify pgrst,'reload schema';
$migration_0015$;
    raise notice '202612090015_daily_product_totals_fix.sql : installee.';
  end if;
end $etape_0015$;

-- 202612100016_product_lot_prices.sql
do $etape_0016$
declare installed boolean[] := array[
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.products') and attname='price_quantity' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.sale_lines') and attname='price_quantity' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.inventory_lines') and attname='price_quantity' and not attisdropped),
    to_regprocedure('public.priced_amount(bigint,bigint,integer)') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612100016_product_lot_prices.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612100016_product_lot_prices.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0016$
-- Price a bottle or any lot without storing a rounded fractional unit price.
-- Existing prices and immutable history retain a price quantity of one.
set local lock_timeout = '15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regprocedure('public.prepare_daily_product_totals(date,jsonb)') is null
     or to_regprocedure('public.apply_command_stock_v4(uuid,jsonb)') is null then
    raise exception 'Installez les migrations 001 a 015 avant la mise a jour des prix par lot.';
  end if;
end $prerequisites$;

alter table public.products add column if not exists price_quantity integer not null default 1 check(price_quantity between 1 and 1000);
alter table public.sale_lines add column if not exists price_quantity integer not null default 1 check(price_quantity between 1 and 1000);
alter table public.stock_receipts add column if not exists price_quantity integer not null default 1 check(price_quantity between 1 and 1000);
alter table public.inventory_lines add column if not exists price_quantity integer not null default 1 check(price_quantity between 1 and 1000);

create or replace function public.priced_amount(p_quantity bigint,p_price bigint,p_price_quantity integer default 1)
returns bigint language plpgsql immutable set search_path=public,pg_temp as $$
begin
  if p_quantity is null or p_price is null or p_price_quantity is null
     or p_quantity<0 or p_price<0 or p_price_quantity not between 1 and 1000 then
    raise exception 'Prix ou quantité du tarif invalide.';
  end if;
  -- Numeric arithmetic avoids both integer overflow and intermediate rounding.
  return round(p_quantity::numeric*p_price/p_price_quantity)::bigint;
end $$;
revoke all on function public.priced_amount(bigint,bigint,integer) from public,anon;
grant execute on function public.priced_amount(bigint,bigint,integer) to authenticated;

-- Extend the existing command handler, preserving permissions, audit, receipts,
-- stock checks and reversals. Refuse an unexpected definition atomically.
do $command_prices$
declare original text;corrected text;pair text[];
begin
  select pg_get_functiondef('public.apply_command_stock_v4(uuid,jsonb)'::regprocedure) into original;
  corrected:=original;
  foreach pair slice 1 in array array[
    array['insert into public.products(id,name,category,pack,cost,price,case_price,family,threshold,stock,stock_unit)',
          'insert into public.products(id,name,category,pack,cost,price,case_price,family,threshold,stock,stock_unit,price_quantity)'],
    array['public.nat(p,''threshold''),quantity,''bottle'');',
          'public.nat(p,''threshold''),quantity,''bottle'',case when p ? ''priceQuantity'' then public.nat(p,''priceQuantity'',1000) else 1 end);'],
    array['family=family_v,threshold=public.nat(p,''threshold'') where id=target;',
          'family=family_v,threshold=public.nat(p,''threshold''),price_quantity=case when p ? ''priceQuantity'' then public.nat(p,''priceQuantity'',1000) else price_quantity end where id=target;'],
    array['reference,cost,price,created_at,created_by)', 'reference,cost,price,created_at,created_by,price_quantity)'],
    array['prod.cost,prod.price,stamp,actor.id);', 'prod.cost,prod.price,stamp,actor.id,prod.price_quantity);'],
    array['insert into public.inventory_lines values(target,prod.id,opening,supplied,actual,sold,declared,sold-declared,prod.cost,prod.price,baseline.at,prod.stock,baseline.quantity);',
          'insert into public.inventory_lines(inventory_id,product_id,opening,supplies,counted,sold,declared,gap,cost,price,opening_at,previous_stock,baseline_quantity,price_quantity) values(target,prod.id,opening,supplied,actual,sold,declared,sold-declared,prod.cost,prod.price,baseline.at,prod.stock,baseline.quantity,prod.price_quantity);'],
    array['(quantity%prod.pack)*prod.price else quantity*prod.price end',
          'public.priced_amount(quantity%prod.pack,prod.price,prod.price_quantity) else public.priced_amount(quantity,prod.price,prod.price_quantity) end'],
    array['(sold-cases_v*prod.pack)*prod.price else sold*prod.price end',
          'public.priced_amount(sold-cases_v*prod.pack,prod.price,prod.price_quantity) else public.priced_amount(sold,prod.price,prod.price_quantity) end'],
    array['cost,cases_sold,case_price,sale_amount) values(target,prod.id,public.nat(item,''received'',100000),sold,prod.price,prod.cost,cases_v,prod.case_price,amount);',
          'cost,cases_sold,case_price,sale_amount,price_quantity) values(target,prod.id,public.nat(item,''received'',100000),sold,prod.price,prod.cost,cases_v,prod.case_price,amount,prod.price_quantity);'],
    array['''stockUnit'',''bottle'',''pack'',prod.pack,''casePrice'',prod.case_price,''amount'',amount)',
          '''stockUnit'',''bottle'',''pack'',prod.pack,''casePrice'',prod.case_price,''amount'',amount,''priceQuantity'',prod.price_quantity)']
  ] loop
    if position(pair[2] in corrected)>0 then continue; end if;
    if position(pair[1] in corrected)=0 then raise exception 'Fonction de stock inattendue : mise a jour des prix par lot annulee (%).',left(pair[1],80); end if;
    corrected:=replace(corrected,pair[1],pair[2]);
  end loop;
  if corrected is distinct from original then execute corrected; end if;
end $command_prices$;
revoke all on function public.apply_command_stock_v4(uuid,jsonb) from public,anon,authenticated;

-- Every new receipt, count and sale keeps its own price quantity, like its price.
do $snapshot_prices$
declare original text;corrected text;pair text[];
begin
  select pg_get_functiondef('public.get_snapshot_stock_v4()'::regprocedure) into original;
  corrected:=original;
  foreach pair slice 1 in array array[
    array['result:=jsonb_set(result,''{data,featureVersion}'',''4'');',
          'result:=jsonb_set(result,''{data,featureVersion}'',''4'');result:=jsonb_set(result,''{data,pricingVersion}'',''1'');'],
    array['''family'',p.family,''casePrice'',p.case_price)', '''family'',p.family,''casePrice'',p.case_price,''priceQuantity'',p.price_quantity)'],
    array['''price'',l.price,''cost'',case when is_admin', '''price'',l.price,''priceQuantity'',l.price_quantity,''cost'',case when is_admin'],
    array['''price'',price,''createdAt'',created_at)', '''price'',price,''priceQuantity'',price_quantity,''createdAt'',created_at)'],
    array['''price'',l.price,''openingAt'',l.opening_at', '''price'',l.price,''priceQuantity'',l.price_quantity,''openingAt'',l.opening_at']
  ] loop
    if position(pair[2] in corrected)>0 then continue; end if;
    if position(pair[1] in corrected)=0 then raise exception 'Fonction de lecture inattendue : mise a jour des prix par lot annulee.'; end if;
    corrected:=replace(corrected,pair[1],pair[2]);
  end loop;
  if corrected is distinct from original then execute corrected; end if;
end $snapshot_prices$;
revoke all on function public.get_snapshot_stock_v4() from public,anon,authenticated;

-- Preserve the exact saved amount of detailed sheets; price only their extra
-- quantities at the current catalogue tariff when preparing the daily report.
do $daily_prices$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.prepare_daily_product_totals(date,jsonb)'::regprocedure) into original;
  corrected:=replace(original,
    '(extra_sold-extra_cases*product.pack)*product.price',
    'public.priced_amount(extra_sold-extra_cases*product.pack,product.price,product.price_quantity)');
  corrected:=replace(corrected,'else extra_sold*product.price end;',
    'else public.priced_amount(extra_sold,product.price,product.price_quantity) end;');
  corrected:=replace(corrected,'''price'',product.price,''cost'',product.cost',
    '''price'',product.price,''priceQuantity'',product.price_quantity,''cost'',product.cost');
  if position('product.price_quantity' in corrected)=0 then raise exception 'Fonction de cloture inattendue : prix par lot non installes.'; end if;
  if corrected is distinct from original then execute corrected; end if;
end $daily_prices$;
revoke all on function public.prepare_daily_product_totals(date,jsonb) from public,anon,authenticated;

create or replace view public.inventory_sales_daily with(security_barrier=true) as
select i.date,l.product_id,p.family,sum(l.sold)::bigint bottles,
 sum(public.priced_amount(l.sold,l.price,l.price_quantity))::bigint sales,
 sum(public.priced_amount(l.sold,l.price,l.price_quantity)-l.sold*l.cost)::bigint gain
from public.inventory_sessions i join public.inventory_lines l on l.inventory_id=i.id join public.products p on p.id=l.product_id
where i.kind='periodic' and not exists(select 1 from public.stock_reversals r where r.inventory_id=i.id)
group by i.date,l.product_id,p.family;
revoke all on public.inventory_sales_daily from public,anon,authenticated;

notify pgrst,'reload schema';
select 'Mise a jour SQL 016 prix par lot terminee' as resultat,
 public.priced_amount(3,1000,3)=1000 as trois_bouteilles_ok,
 public.priced_amount(6,1000,3)=2000 as six_bouteilles_ok,
 public.priced_amount(1,1000,3)=333 as arrondi_final_ok;
$migration_0016$;
    raise notice '202612100016_product_lot_prices.sql : installee.';
  end if;
end $etape_0016$;

-- 202612100017_connected_sheet_manager.sql
do $etape_0017$
begin
  execute $migration_0017$
-- New sheets belong to the authenticated person, including an administrator
-- operating their own counter. Old queued requests and saved history retain
-- their original account assignment and receipt identity.
set local lock_timeout = '15s';
select pg_advisory_xact_lock(763412001);

do $connected_manager$
declare original text;corrected text;
begin
  if to_regprocedure('public.priced_amount(bigint,bigint,integer)') is null then
    raise exception 'Installez la migration 016 avant la mise a jour du gerant connecte.';
  end if;
  select pg_get_functiondef('public.apply_command_v3(uuid,jsonb)'::regprocedure) into original;
  corrected:=replace(original,
    'mid:=case when actor.role=''manager'' then actor.id else (p->>''managerId'')::uuid end;',
    'mid:=case when p->>''managerAssignment''=''connected'' or actor.role=''manager'' then actor.id else (p->>''managerId'')::uuid end;');
  -- Let the administrator fund, reconcile and deposit from their own account.
  corrected:=replace(corrected,'where id=mid and role=''manager''',
    'where id=mid and (role=''manager'' or (id=actor.id and role=''admin''))');
  if position('p->>''managerAssignment''=''connected''' in corrected)=0 then
    raise exception 'Fonction de fiche inattendue : rattachement automatique non installe.';
  end if;
  if corrected is distinct from original then execute corrected; end if;

  select pg_get_functiondef('public.apply_command_stock_v4(uuid,jsonb)'::regprocedure) into original;
  corrected:=replace(original,'where id=mid and role=''manager''',
    'where id=mid and (role=''manager'' or (id=actor.id and role=''admin''))');
  if corrected is distinct from original then execute corrected; end if;

  select pg_get_functiondef('public.get_snapshot_stock_v4()'::regprocedure) into original;
  corrected:=replace(original,
    'result:=jsonb_set(result,''{data,pricingVersion}'',''1'');',
    'result:=jsonb_set(result,''{data,pricingVersion}'',''1'');result:=jsonb_set(result,''{data,connectedManagerVersion}'',''1'');');
  if position('connectedManagerVersion' in corrected)=0 then raise exception 'Fonction de lecture inattendue.'; end if;
  if position('connectedManagerVersion' in original)=0 then execute corrected; end if;
end $connected_manager$;

revoke all on function public.apply_command_v3(uuid,jsonb),public.apply_command_stock_v4(uuid,jsonb),public.get_snapshot_stock_v4() from public,anon,authenticated;
notify pgrst,'reload schema';
select 'Mise a jour SQL 017 gerant connecte terminee' as resultat;
$migration_0017$;
  raise notice '202612100017_connected_sheet_manager.sql : reglage du projet applique.';
end $etape_0017$;

-- 202612100018_daily_collection_and_repeat_issues.sql
do $etape_0018$
declare installed boolean[] := array[
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.daily_sheets') and attname='collection_status' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.daily_sheets') and attname='collection_sheet_id' and not attisdropped),
    to_regprocedure('public.apply_command_pre_018(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_pre_018()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612100018_daily_collection_and_repeat_issues.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612100018_daily_collection_and_repeat_issues.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0018$
-- Record repeated product takes during the day, then reconcile one daily total
-- per server at the Point de la journee. Cash, expenses, credits and shortage
-- are saved only during that daily point. Existing records remain intact.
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
$migration_0018$;
    raise notice '202612100018_daily_collection_and_repeat_issues.sql : installee.';
  end if;
end $etape_0018$;

-- 202612110019_daily_control_employee_approval_and_manager_families.sql
do $etape_0019$
declare installed boolean[] := array[
    to_regclass('public.attendance_records') is not null,
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.bar_settings') and attname='attendance_starts_on' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.employees') and attname='approval_status' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.manager_ledger') and attname='sobebra_delta' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.manager_ledger') and attname='other_delta' and not attisdropped),
    to_regprocedure('public.apply_command_pre_019(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_pre_019()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612110019_daily_control_employee_approval_and_manager_families.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612110019_daily_control_employee_approval_and_manager_families.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0019$
-- Daily employee control, approval-gated hires, and family-aware manager balances.
-- Existing attendance history is deliberately not inferred: control starts on install day.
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
$migration_0019$;
    raise notice '202612110019_daily_control_employee_approval_and_manager_families.sql : installee.';
  end if;
end $etape_0019$;

-- 202612110020_direct_daily_receipts.sql
do $etape_0020$
declare installed boolean[] := array[
    to_regclass('public.manager_daily_points') is not null,
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.bar_settings') and attname='daily_receipt_starts_on' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.daily_sheets') and attname='entry_source' and not attisdropped),
    to_regprocedure('public.apply_command_pre_020(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_pre_020()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612110020_direct_daily_receipts.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612110020_direct_daily_receipts.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0020$
-- Direct end-of-service receipts, explicit shortages, and one family split per
-- manager/day. Earlier takes, payroll snapshots and ledger history stay intact.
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
$migration_0020$;
    raise notice '202612110020_direct_daily_receipts.sql : installee.';
  end if;
end $etape_0020$;

-- 202612110021_five_hour_operation_corrections.sql
do $etape_0021$
declare installed boolean[] := array[
    to_regclass('public.operation_records') is not null,
    to_regclass('public.operation_changes') is not null,
    to_regclass('public.operation_revisions') is not null,
    to_regclass('public.operation_runtime') is not null,
    to_regclass('public.operation_documents') is not null,
    to_regprocedure('public.apply_command_pre_021(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_pre_021()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612110021_five_hour_operation_corrections.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612110021_five_hour_operation_corrections.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0021$
-- Five-hour correction journal. Original commands, revisions and audit history
-- are retained. A correction rebuilds the subsequent commands atomically so
-- stock, receipts, attendance, debts, family balances and payroll stay aligned.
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
$migration_0021$;
    raise notice '202612110021_five_hour_operation_corrections.sql : installee.';
  end if;
end $etape_0021$;

-- 202612160022_reserve_stock.sql
do $etape_0022$
declare installed boolean[] := array[
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.products') and attname='reserve_stock' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.manager_ledger') and attname='reserve_tracked' and not attisdropped),
    to_regprocedure('public.apply_command_pre_reserve(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_pre_reserve()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612160022_reserve_stock.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612160022_reserve_stock.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0022$
-- Keep the physical total, and track the part still available in the reserve.
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

alter table public.products add column reserve_stock bigint;
alter table public.products add constraint valid_reserve_stock check(reserve_stock between 0 and stock);
alter table public.manager_ledger add column reserve_tracked boolean not null default false;

-- Historical custody may have been entered repeatedly. Never invent its split.
update public.products p set reserve_stock=p.stock where not exists(
  select 1 from public.manager_ledger e where e.kind='entrust'
    and not exists(select 1 from public.manager_ledger r where r.reversal_of=e.id)
    and (jsonb_array_length(coalesce(e.lines,'[]'::jsonb))=0 or exists(
      select 1 from jsonb_array_elements(e.lines) l where l->>'productId'=p.id::text))
);

create function public.track_reserve_stock() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare action text:=current_setting('comptoir.action',true);delta bigint;
begin
  if public.operation_mode()='rollback' then return new; end if;
  if tg_op='INSERT' then new.reserve_stock:=new.stock;return new;end if;
  if new.reserve_stock is distinct from old.reserve_stock then return new;end if;
  if old.reserve_stock is null then return new;end if;
  delta:=new.stock-old.stock;
  if action in ('stock.supply','stock.receipt.reverse') then
    if old.reserve_stock+delta<0 then raise exception 'La livraison a déjà été confiée au gérant. Annulez d’abord la remise.';end if;
    new.reserve_stock:=old.reserve_stock+delta;
  else
    -- Sales and a whole-bar count consume the counter first. A reserve count
    -- can explicitly correct the split without subtracting physical stock twice.
    new.reserve_stock:=least(old.reserve_stock,new.stock);
  end if;
  return new;
end $$;
create trigger track_reserve_stock before insert or update on public.products for each row execute function public.track_reserve_stock();

create function public.transfer_reserve_stock() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare line jsonb;prod public.products%rowtype;original public.manager_ledger%rowtype;qty bigint;
begin
  if public.operation_mode()='rollback' then return new;end if;
  if new.kind='entrust' then
    -- Stable order plus the command transaction prevents simultaneous overdraws.
    for line in select value from jsonb_array_elements(new.lines) order by value->>'productId' loop
      qty:=public.nat(line,'quantity');
      select * into prod from public.products where id=(line->>'productId')::uuid for update;
      if prod.reserve_stock is null then raise exception 'Comptez d’abord la réserve de % dans Stock & inventaire.',prod.name;end if;
      if qty=0 or qty>prod.reserve_stock then raise exception 'Réserve insuffisante : %.',prod.name;end if;
      update public.products set reserve_stock=reserve_stock-qty where id=prod.id;
    end loop;
    new.reserve_tracked:=true;
  elsif new.kind='reversal' and new.reversal_of is not null then
    select * into original from public.manager_ledger where id=new.reversal_of;
    if original.kind='entrust' and original.reserve_tracked then
      for line in select value from jsonb_array_elements(original.lines) order by value->>'productId' loop
        qty:=public.nat(line,'quantity');
        select * into prod from public.products where id=(line->>'productId')::uuid for update;
        if prod.reserve_stock is null or prod.reserve_stock+qty>prod.stock then
          raise exception 'Les produits ne sont plus disponibles au comptoir pour annuler cette remise. Vérifiez le comptage.';
        end if;
        update public.products set reserve_stock=reserve_stock+qty where id=prod.id;
      end loop;
      new.reserve_tracked:=true;
    end if;
  end if;
  return new;
end $$;
create trigger transfer_reserve_stock before insert on public.manager_ledger for each row execute function public.transfer_reserve_stock();

-- Insert the handler inside the correction journal, so replay also counts and
-- transfers the reserve. Every product change is captured by migration 021.
alter function public.apply_command_pre_021(uuid,jsonb) rename to apply_command_pre_reserve;
create function public.apply_command_pre_021(p_id uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare p jsonb:=p_command->'payload';prod public.products%rowtype;actual bigint;
begin
  if p_command->>'type'<>'stock.reserve' then return public.apply_command_pre_reserve(p_id,p_command);end if;
  if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true);end if;
  if not exists(select 1 from public.profiles where id=public.operation_actor() and role='admin') then raise exception 'Action réservée à l’administrateur.';end if;
  perform public.valid_date(p->>'date');
  actual:=public.nat(p,'actual');
  select * into prod from public.products where id=(p->>'productId')::uuid for update;
  if not found or actual>prod.stock or length(trim(coalesce(p->>'note','')))<3 then
    raise exception 'La réserve comptée doit être comprise entre zéro et le stock total du bar. Indiquez un motif.';
  end if;
  update public.products set reserve_stock=actual where id=prod.id;
  return public.finish_command(p_id,p_command);
end $$;

create or replace function public.operation_is_editable(action text) returns boolean language sql immutable set search_path=public,pg_temp as $$
  select action=any(array['day.employee','attendance.record','sheet.issue','sheet.create','day.finalize','day.close','day.products',
    'manager.entrust','manager.allocate','manager.family.allocate','manager.deposit','manager.inventory',
    'stock.supply','stock.inventory','stock.reserve','inventory.record','debt.create','debt.settle','punishment.propose','absence.create',
    'payroll.close','payroll.payment','payroll.correct','payroll.pay'])
$$;

alter function public.get_snapshot() rename to get_snapshot_pre_reserve;
create function public.get_snapshot() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
  result:=public.get_snapshot_pre_reserve();
  result:=jsonb_set(result,'{data,reserveVersion}','1'::jsonb);
  result:=jsonb_set(result,'{data,products}',coalesce((select jsonb_agg(item||jsonb_build_object('reserveStock',p.reserve_stock) order by position)
    from jsonb_array_elements(result#>'{data,products}') with ordinality as items(item,position) join public.products p on p.id=(item->>'id')::uuid),'[]'::jsonb));
  result:=jsonb_set(result,'{data,managerLedger}',coalesce((select jsonb_agg(item||jsonb_build_object('reserveTracked',e.reserve_tracked) order by position)
    from jsonb_array_elements(result#>'{data,managerLedger}') with ordinality as items(item,position) join public.manager_ledger e on e.id=(item->>'id')::uuid),'[]'::jsonb));
  return result;
end $$;
revoke all on function public.track_reserve_stock(),public.transfer_reserve_stock(),public.apply_command_pre_021(uuid,jsonb),public.apply_command_pre_reserve(uuid,jsonb),public.get_snapshot_pre_reserve(),public.operation_is_editable(text) from public,anon,authenticated;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.get_snapshot() to authenticated;
notify pgrst,'reload schema';
$migration_0022$;
    raise notice '202612160022_reserve_stock.sql : installee.';
  end if;
end $etape_0022$;

-- 202612160023_admin_reset_data.sql
do $etape_0023$
declare installed boolean[] := array[
    to_regprocedure('public.admin_reset_data(text)') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612160023_admin_reset_data.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612160023_admin_reset_data.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0023$
-- Administrator-only full wipe. Keeps administrator accounts and the product
-- catalogue (with zero stock); removes every operational record and other account.
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

create function public.admin_reset_data(p_confirmation text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor public.profiles%rowtype;
  remaining_admins integer;
  remaining_products integer;
begin
  perform public.require_secure_session(true);
  select * into actor from public.profiles where id=auth.uid() and role='admin';
  if not found then raise exception 'Action réservée à l’administrateur.'; end if;
  if p_confirmation is distinct from 'SUPPRIMER' then
    raise exception 'Confirmation invalide. Saisissez SUPPRIMER pour effacer les données.';
  end if;
  perform set_config('lock_timeout','15s',true);
  perform pg_advisory_xact_lock(763412001);

  -- Explicit list without CASCADE: only this project's operational tables are cleared.
  truncate table
    public.employees, public.daily_sheets, public.sale_lines, public.stock_movements,
    public.debts, public.settlements, public.payrolls, public.payroll_allocations,
    public.day_closures, public.command_receipts, public.security_sessions,
    public.security_rate_windows, public.security_events, public.manager_ledger,
    public.manager_inventories, public.legacy_product_units, public.legacy_movement_units,
    public.stock_receipts, public.inventory_sessions, public.inventory_lines,
    public.inventory_baselines, public.punishments, public.unpaid_absences,
    public.pay_periods, public.pay_reservations, public.debt_recoveries,
    public.pay_adjustments, public.pay_adjustment_allocations, public.salary_payments,
    public.payslips, public.pay_corrections, public.stock_reversals,
    public.attendance_records, public.manager_daily_points, public.operation_records,
    public.operation_changes, public.operation_revisions, public.operation_documents,
    public.operation_runtime, public.bar_settings, public.sync_events;

  update public.products
    set stock=0, reserve_stock=0
    where stock<>0 or reserve_stock is distinct from 0;

  -- profiles.id references auth.users(id) on delete restrict, so delete the
  -- non-administrator profiles before their Auth accounts.
  delete from public.profiles where role<>'admin';
  delete from auth.users u where not exists (
    select 1 from public.profiles p where p.id=u.id and p.role='admin'
  );

  insert into public.bar_settings default values;
  insert into public.sync_events(id, changed_at) values (1, clock_timestamp());

  -- Product/profile/settings triggers wrote automatic audit rows during the
  -- wipe; keep only the explicit trace of this reset.
  truncate table public.audit_log;
  insert into public.audit_log(actor, user_id, action, detail)
    values(actor.name, actor.id, 'admin.reset_data',
      'Base vidée : administrateurs et produits conservés, stock remis à zéro.');

  select count(*) into remaining_admins from public.profiles where role='admin';
  select count(*) into remaining_products from public.products;
  update public.sync_events set changed_at=clock_timestamp() where id=1;
  return jsonb_build_object('ok',true,'admins',remaining_admins,'products',remaining_products);
end $$;

revoke all on function public.admin_reset_data(text) from public,anon,authenticated;
grant execute on function public.admin_reset_data(text) to authenticated;
notify pgrst,'reload schema';
$migration_0023$;
    raise notice '202612160023_admin_reset_data.sql : installee.';
  end if;
end $etape_0023$;

-- 202612200024_release_rest_and_settings.sql
do $etape_0024$
declare installed boolean[] := array[
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.employees') and attname='release_status' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.employees') and attname='release_reason' and not attisdropped),
    to_regprocedure('public.apply_command_pre_release(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_pre_release()') is not null,
    not (exists(select 1 from pg_attribute where attrelid=to_regclass('public.bar_settings') and attname='closing_time' and not attisdropped))
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612200024_release_rest_and_settings.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612200024_release_rest_and_settings.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0024$
-- Same-day release with administrator approval, blocking rest days, and removal
-- of the obsolete closing hour. The release request is stored on the employee:
-- a manager request keeps the employee active until the administrator approves.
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
$migration_0024$;
    raise notice '202612200024_release_rest_and_settings.sql : installee.';
  end if;
end $etape_0024$;

-- 202612290025_stock_losses.sql
do $etape_0025$
declare installed boolean[] := array[
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.stock_movements') and attname='loss_reason' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.stock_movements') and attname='loss_source' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.inventory_lines') and attname='losses' and not attisdropped),
    to_regprocedure('public.apply_command_pre_loss(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_pre_loss()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612290025_stock_losses.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612290025_stock_losses.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0025$
-- Casses et fuites : déclaration indépendante dans le point de la journée.
-- Ni la serveuse ni le gérant ne sont débités. Le stock baisse à la source
-- déclarée : réserve (administrateur) ou comptoir (compte du gérant, dont la
-- responsabilité en valeur de vente diminue, sans cash, Momo ni dette).
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regclass('public.products') is null
     or to_regclass('public.stock_movements') is null
     or to_regclass('public.manager_ledger') is null
     or to_regclass('public.inventory_lines') is null
     or to_regclass('public.day_closures') is null
     or to_regclass('public.manager_daily_points') is null
     or to_regprocedure('public.apply_command_pre_021(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_release(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null
     or to_regprocedure('public.get_snapshot_pre_release()') is null
     or to_regprocedure('public.apply_command_stock_v4(uuid,jsonb)') is null
     or to_regprocedure('public.priced_amount(bigint,bigint,integer)') is null
     or to_regprocedure('public.manager_family_balances(uuid)') is null
     or not exists(select 1 from pg_attribute where attrelid='public.products'::regclass and attname='reserve_stock' and not attisdropped)
     or not exists(select 1 from pg_attribute where attrelid='public.manager_ledger'::regclass and attname='sobebra_delta' and not attisdropped) then
    raise exception 'Installez les migrations 001 à 024 avant la mise à jour « casses et fuites ».';
  end if;
end $prerequisites$;

alter table public.stock_movements add column if not exists loss_reason text;
alter table public.stock_movements add column if not exists loss_source text;
alter table public.stock_movements add column if not exists manager_id uuid references public.profiles(id) on delete restrict;
alter table public.stock_movements add column if not exists cost_amount bigint;
alter table public.stock_movements add column if not exists sale_amount bigint;
alter table public.stock_movements add column if not exists created_by uuid references public.profiles(id) on delete restrict;
alter table public.inventory_lines add column if not exists losses bigint not null default 0;

do $loss_constraints$
begin
  alter table public.stock_movements drop constraint if exists stock_movements_type_check;
  alter table public.stock_movements add constraint stock_movements_type_check
    check(type in ('supply','issue','inventory','reversal','loss'));
  alter table public.stock_movements drop constraint if exists stock_movements_loss_check;
  alter table public.stock_movements add constraint stock_movements_loss_check check(
    (type<>'loss' and loss_reason is null and loss_source is null and manager_id is null
       and cost_amount is null and sale_amount is null)
    or (type='loss' and quantity<0 and loss_reason in ('casse','fuite')
       and loss_source in ('reserve','counter') and cost_amount>=0 and sale_amount>=0
       and ((loss_source='reserve' and manager_id is null)
         or (loss_source='counter' and manager_id is not null))));
  alter table public.manager_ledger drop constraint if exists manager_ledger_kind_check;
  alter table public.manager_ledger add constraint manager_ledger_kind_check
    check(kind in ('entrust','sales','collection','deposit','repayment','reversal','family_allocation','loss'));
  alter table public.inventory_lines drop constraint if exists inventory_lines_losses_check;
  alter table public.inventory_lines add constraint inventory_lines_losses_check check(losses>=0);
end $loss_constraints$;
create index if not exists movements_loss_date_idx on public.stock_movements(date) where type='loss';

-- Vendu déduit d'inventaire, casses et fuites déclarées exclues.
create or replace function public.inventory_sold(p_opening bigint,p_supplies bigint,p_losses bigint,p_counted bigint)
returns bigint language plpgsql immutable set search_path=public,pg_temp as $$
begin
 if p_opening is null or p_supplies is null or p_losses is null or p_counted is null
    or least(p_opening,p_supplies,p_losses,p_counted)<0 or p_counted>p_opening+p_supplies-p_losses then
   raise exception 'Le comptage dépasse le stock initial, les entrées et les casses déclarées. Vérifiez les approvisionnements et les pertes.';
 end if;
 return p_opening+p_supplies-p_losses-p_counted;
end $$;
revoke all on function public.inventory_sold(bigint,bigint,bigint,bigint) from public,anon,authenticated;

-- Inventaire : soustraire les pertes déclarées depuis le dernier comptage,
-- des deux côtés du calcul, et conserver leur quantité sur la ligne.
do $inventory_losses$
declare original text;corrected text;pair text[];
begin
  select pg_get_functiondef('public.apply_command_stock_v4(uuid,jsonb)'::regprocedure) into original;
  corrected:=original;
  foreach pair slice 1 in array array[
    array['opening bigint;supplied bigint;declared bigint;sold bigint;',
          'opening bigint;supplied bigint;declared bigint;sold bigint;losses_v bigint;'],
    array['actual:=public.nat(item,''actual'');opening:=baseline.quantity;supplied:=0;declared:=0;sold:=0;',
          'actual:=public.nat(item,''actual'');opening:=baseline.quantity;supplied:=0;declared:=0;sold:=0;losses_v:=0;'],
    array['select coalesce(sum(m.quantity),0) into supplied from public.stock_movements m where m.product_id=prod.id and m.type=''supply'' and m.recorded_at>baseline.at and m.recorded_at<=stamp;',
          'select coalesce(sum(m.quantity),0) into supplied from public.stock_movements m where m.product_id=prod.id and m.type=''supply'' and m.recorded_at>baseline.at and m.recorded_at<=stamp;select coalesce(sum(-m.quantity),0) into losses_v from public.stock_movements m where m.product_id=prod.id and m.type=''loss'' and m.recorded_at>baseline.at and m.recorded_at<=stamp;'],
    array['sold:=public.inventory_sold(opening,supplied,actual);',
          'sold:=public.inventory_sold(opening,supplied,losses_v,actual);'],
    array['insert into public.inventory_lines(inventory_id,product_id,opening,supplies,counted,sold,declared,gap,cost,price,opening_at,previous_stock,baseline_quantity,price_quantity) values(target,prod.id,opening,supplied,actual,sold,declared,sold-declared,prod.cost,prod.price,baseline.at,prod.stock,baseline.quantity,prod.price_quantity);',
          'insert into public.inventory_lines(inventory_id,product_id,opening,supplies,losses,counted,sold,declared,gap,cost,price,opening_at,previous_stock,baseline_quantity,price_quantity) values(target,prod.id,opening,supplied,losses_v,actual,sold,declared,sold-declared,prod.cost,prod.price,baseline.at,prod.stock,baseline.quantity,prod.price_quantity);']
  ] loop
    if position(pair[2] in corrected)>0 then continue; end if;
    if position(pair[1] in corrected)=0 then
      raise exception 'Fonction d’inventaire inattendue : mise à jour « casses et fuites » annulée (%).',left(pair[1],80);
    end if;
    corrected:=replace(corrected,pair[1],pair[2]);
  end loop;
  if corrected is distinct from original then execute corrected; end if;
end $inventory_losses$;
revoke all on function public.apply_command_stock_v4(uuid,jsonb) from public,anon,authenticated;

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
  if new.kind='loss' then
    -- Casse/fuite au comptoir : la valeur de vente sort de la responsabilité
    -- du gérant, sans cash, sans Momo et sans dette. Une seule famille.
    if new.merchandise_delta>=0 or new.cash_delta<>0 or new.momo_delta<>0 or new.employee_debt<>0
       or new.sobebra_delta+new.other_delta<>new.merchandise_delta
       or (new.sobebra_delta<>0 and new.other_delta<>0) then
      raise exception 'Écriture de casse ou fuite invalide.';
    end if;
    select * into balance_v from public.manager_family_balances(new.manager_id);
    if balance_v.sobebra+new.sobebra_delta<0 or balance_v.other+new.other_delta<0 then
      raise exception 'La valeur de la perte dépasse la marchandise de cette famille encore confiée à ce gérant.';
    end if;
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
revoke all on function public.classify_manager_ledger_family() from public,anon,authenticated;

-- Handler inséré dans le journal des corrections (5 h) : la relecture après
-- correction réévalue la perte avec son auteur et son heure d'origine.
do $wrap_command$
begin
  if to_regprocedure('public.apply_command_pre_loss(uuid,jsonb)') is null then
    alter function public.apply_command_pre_021(uuid,jsonb) rename to apply_command_pre_loss;
  end if;
end $wrap_command$;
create or replace function public.apply_command_pre_021(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  p jsonb:=p_command->'payload';actor public.profiles%rowtype;prod public.products%rowtype;
  day date;qty bigint;reason_v text;source_v text;note_v text;label_v text;
  counter_v bigint;manager_v uuid;cost_v bigint;sale_v bigint;balance_v record;
begin
  if p_command->>'type'<>'stock.loss' then return public.apply_command_pre_loss(p_id,p_command); end if;
  if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
  select * into strict actor from public.profiles where id=public.operation_actor();
  if actor.role not in ('admin','manager') then raise exception 'Action réservée au gérant ou à l’administrateur.'; end if;
  day:=public.valid_date(p->>'date');
  qty:=public.nat(p,'quantity');
  reason_v:=p->>'reason';source_v:=p->>'source';note_v:=trim(coalesce(p->>'note',''));
  if qty=0 then raise exception 'Indiquez la quantité cassée ou perdue (au moins 1).'; end if;
  if reason_v not in ('casse','fuite') then raise exception 'Choisissez le motif : casse ou fuite.'; end if;
  if source_v not in ('reserve','counter') then raise exception 'Indiquez où la perte a eu lieu : réserve ou comptoir.'; end if;
  if length(note_v)>500 then raise exception 'La précision ne doit pas dépasser 500 caractères.'; end if;
  if exists(select 1 from public.day_closures where date=day) then
    raise exception 'Cette journée est déjà clôturée : la casse ou la fuite ne peut plus y être déclarée.';
  end if;
  select * into prod from public.products where id=(p->>'productId')::uuid for update;
  if not found then raise exception 'Produit introuvable.'; end if;
  if prod.reserve_stock is null then
    raise exception 'Comptez d’abord la réserve de % dans Stock & inventaire : la répartition réserve / comptoir doit être connue avant de déclarer une perte.',prod.name;
  end if;
  counter_v:=prod.stock-prod.reserve_stock;
  cost_v:=qty*prod.cost;
  sale_v:=case when prod.family='sobebra'
    then (qty/prod.pack)*coalesce(prod.case_price,public.priced_amount(prod.pack,prod.price,prod.price_quantity))
      + public.priced_amount(qty%prod.pack,prod.price,prod.price_quantity)
    else public.priced_amount(qty,prod.price,prod.price_quantity) end;
  label_v:=(case when reason_v='casse' then 'Casse' else 'Fuite' end)
    || (case when source_v='reserve' then ' en réserve' else ' au comptoir' end)
    || (case when note_v<>'' then ' · '||note_v else '' end);
  if source_v='reserve' then
    if actor.role<>'admin' then
      raise exception 'Seul l’administrateur peut déclarer une casse ou une fuite en réserve. Au comptoir, déclarez la perte sur votre compte gérant.';
    end if;
    if qty>prod.reserve_stock then
      raise exception 'Quantité supérieure à la réserve disponible de % (%). Vérifiez le comptage de la réserve.',prod.name,prod.reserve_stock;
    end if;
    update public.products set stock=stock-qty,reserve_stock=reserve_stock-qty where id=prod.id;
  else
    manager_v:=case when actor.role='manager' then actor.id else nullif(p->>'managerId','')::uuid end;
    if manager_v is null then raise exception 'Sélectionnez le gérant dont le comptoir a subi la perte.'; end if;
    if actor.role='manager' and manager_v<>actor.id then
      raise exception 'Un gérant ne peut déclarer une perte que sur son propre comptoir.';
    end if;
    if not exists(select 1 from public.profiles where id=manager_v and role in ('manager','admin')) then
      raise exception 'Sélectionnez un compte gérant actif.';
    end if;
    if exists(select 1 from public.manager_daily_points where manager_id=manager_v and date=day) then
      raise exception 'Le point de ce gérant est déjà validé pour cette journée : la perte ne peut plus y être déclarée.';
    end if;
    if qty>counter_v then
      raise exception 'Quantité supérieure au stock confié au comptoir pour % (%). Vérifiez la source de la perte.',prod.name,counter_v;
    end if;
    select * into balance_v from public.manager_family_balances(manager_v);
    if (prod.family='sobebra' and sale_v>balance_v.sobebra)
       or (prod.family<>'sobebra' and sale_v>balance_v.other) then
      raise exception 'La valeur de la perte dépasse la marchandise de cette famille encore confiée à ce gérant. Vérifiez les remises et le point de la journée.';
    end if;
    insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,sobebra_delta,other_delta,
      cash_delta,momo_delta,employee_debt,note,lines,created_by)
    values(public.operation_uuid(),manager_v,day,'loss',-sale_v,
      case when prod.family='sobebra' then -sale_v else 0 end,
      case when prod.family='sobebra' then 0 else -sale_v end,
      0,0,0,label_v,
      jsonb_build_array(jsonb_build_object('productId',prod.id,'quantity',qty,'price',prod.price,
        'priceQuantity',prod.price_quantity,'stockUnit','bottle','pack',prod.pack,
        'casePrice',prod.case_price,'amount',sale_v)),
      actor.id);
    update public.products set stock=stock-qty where id=prod.id;
  end if;
  insert into public.stock_movements(id,date,product_id,quantity,type,note,recorded_at,
    loss_reason,loss_source,manager_id,cost_amount,sale_amount,created_by)
  values((p->>'id')::uuid,day,prod.id,-qty,'loss',label_v,public.operation_time(),
    reason_v,source_v,case when source_v='counter' then manager_v end,cost_v,sale_v,actor.id);
  return public.finish_command(p_id,p_command);
end $$;

create or replace function public.operation_is_editable(action text) returns boolean language sql immutable set search_path=public,pg_temp as $$
  select action=any(array['day.employee','attendance.record','sheet.issue','sheet.create','day.finalize','day.close','day.products',
    'manager.entrust','manager.allocate','manager.family.allocate','manager.deposit','manager.inventory',
    'stock.supply','stock.inventory','stock.reserve','stock.loss','inventory.record','debt.create','debt.settle','punishment.propose','absence.create',
    'payroll.close','payroll.payment','payroll.correct','payroll.pay'])
$$;
create or replace function public.operation_manager_allowed(action text) returns boolean language sql immutable set search_path=public,pg_temp as $$
  select action=any(array['day.employee','attendance.record','sheet.issue','sheet.create','day.finalize','day.close','day.products',
    'manager.deposit','manager.inventory','debt.create','debt.settle','punishment.propose','stock.loss'])
$$;
create or replace function public.operation_label(action text) returns text language sql immutable set search_path=public,pg_temp as $$
  select case action when 'day.employee' then 'point individuel' when 'attendance.record' then 'présence'
    when 'day.finalize' then 'point de la journée' when 'day.close' then 'point de la journée' when 'day.products' then 'rapport produits'
    when 'sheet.issue' then 'prise de produits' when 'sheet.create' then 'fiche journalière'
    when 'manager.entrust' then 'marchandise confiée' when 'manager.allocate' then 'répartition du stock' when 'manager.deposit' then 'dépôt au promoteur' when 'manager.inventory' then 'inventaire en valeur'
    when 'stock.supply' then 'livraison' when 'stock.loss' then 'casse ou fuite' when 'inventory.record' then 'inventaire physique' when 'debt.create' then 'dette ou avance' when 'debt.settle' then 'remboursement'
    when 'payroll.close' then 'validation de paie' when 'payroll.payment' then 'versement de salaire' when 'payroll.correct' then 'correction de paie'
    when 'punishment.validate' then 'validation de punition' when 'punishment.cancel' then 'annulation de punition' when 'absence.create' then 'absence' else 'saisie ultérieure' end
$$;

do $wrap_snapshot$
begin
  if to_regprocedure('public.get_snapshot_pre_loss()') is null then
    alter function public.get_snapshot() rename to get_snapshot_pre_loss;
  end if;
end $wrap_snapshot$;
create or replace function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;is_admin boolean;actor_v uuid;
begin
  result:=public.get_snapshot_pre_loss();
  is_admin:=result#>>'{profile,role}'='admin';
  actor_v:=nullif(result#>>'{profile,id}','')::uuid;
  result:=jsonb_set(result,'{data,lossVersion}','1'::jsonb);
  result:=jsonb_set(result,'{data,movements}',coalesce((
    select jsonb_agg(item||jsonb_build_object(
      'lossReason',m.loss_reason,'lossSource',m.loss_source,'managerId',m.manager_id,
      'costAmount',case when is_admin then m.cost_amount end,
      'saleAmount',m.sale_amount,
      'createdBy',case when is_admin or m.created_by=actor_v then m.created_by end)
      order by position)
    from jsonb_array_elements(result#>'{data,movements}') with ordinality as items(item,position)
    join public.stock_movements m on m.id=(item->>'id')::uuid),'[]'::jsonb));
  result:=jsonb_set(result,'{data,inventories}',coalesce((
    select jsonb_agg(jsonb_set(item,'{lines}',coalesce((
      select jsonb_agg(line||jsonb_build_object('losses',l.losses) order by line_position)
      from jsonb_array_elements(item->'lines') with ordinality as lines(line,line_position)
      join public.inventory_lines l on l.inventory_id=(item->>'id')::uuid
        and l.product_id=(line->>'productId')::uuid),'[]'::jsonb)) order by position)
    from jsonb_array_elements(result#>'{data,inventories}') with ordinality as items(item,position)),'[]'::jsonb));
  return result;
end $$;

revoke all on function public.apply_command_pre_021(uuid,jsonb),public.apply_command_pre_loss(uuid,jsonb),
  public.get_snapshot_pre_loss(),public.operation_is_editable(text),public.operation_manager_allowed(text),
  public.operation_label(text),public.classify_manager_ledger_family(),
  public.inventory_sold(bigint,bigint,bigint,bigint) from public,anon,authenticated;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot() to authenticated;
notify pgrst,'reload schema';
$migration_0025$;
    raise notice '202612290025_stock_losses.sql : installee.';
  end if;
end $etape_0025$;

-- 202612290026_inventory_cycle.sql
do $etape_0026$
declare installed boolean[] := array[
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.manager_inventories') and attname='expected_sobebra' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.debts') and attname='manager_inventory_id' and not attisdropped),
    to_regprocedure('public.apply_command_pre_manager_inventory(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_pre_inventory_cycle()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612290026_inventory_cycle.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612290026_inventory_cycle.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0026$
-- Cycle d'inventaire du comptoir : théorique Sobebra / autres produits,
-- comptage validé par l'administrateur, manquant nouveau imputé au gérant.
-- Le théorique est déjà net des ventes des points validés (cash, Momo,
-- manquants quotidiens et dettes serveuses déjà enregistrés) et des
-- casses/fuites déclarées : aucun double débit. La réserve du promoteur
-- n'est jamais imputée. Le compté devient le nouveau stock témoin.
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regclass('public.manager_inventories') is null
     or to_regclass('public.manager_ledger') is null
     or to_regclass('public.debts') is null
     or to_regprocedure('public.apply_command_pre_021(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_loss(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null
     or to_regprocedure('public.get_snapshot_pre_loss()') is null
     or to_regprocedure('public.manager_family_balances(uuid)') is null
     or not exists(select 1 from pg_attribute where attrelid='public.stock_movements'::regclass and attname='loss_reason' and not attisdropped) then
    raise exception 'Installez les migrations 001 à 025 avant la mise à jour « cycle d’inventaire ».';
  end if;
end $prerequisites$;

alter table public.manager_inventories add column if not exists expected_sobebra bigint;
alter table public.manager_inventories add column if not exists expected_other bigint;
alter table public.manager_inventories add column if not exists actual_sobebra bigint;
alter table public.manager_inventories add column if not exists actual_other bigint;
alter table public.manager_inventories add column if not exists shortage bigint;
alter table public.manager_inventories add column if not exists surplus bigint;
alter table public.manager_inventories add column if not exists employee_id uuid references public.employees(id) on delete restrict;
-- debt_id sans clé étrangère : dette et inventaire se référencent mutuellement,
-- l'identifiant est généré avant les deux insertions de la même transaction.
alter table public.manager_inventories add column if not exists debt_id uuid;
alter table public.debts add column if not exists manager_id uuid references public.profiles(id) on delete restrict;
alter table public.debts add column if not exists manager_inventory_id uuid references public.manager_inventories(id) on delete restrict;
alter table public.debts alter column employee_id drop not null;

do $cycle_constraints$
begin
  alter table public.manager_ledger drop constraint if exists manager_ledger_kind_check;
  alter table public.manager_ledger add constraint manager_ledger_kind_check
    check(kind in ('entrust','sales','collection','deposit','repayment','reversal','family_allocation','loss','inventory_adjustment'));
  alter table public.debts drop constraint if exists debts_owner_check;
  alter table public.debts add constraint debts_owner_check
    check(employee_id is not null or manager_id is not null);
  alter table public.manager_inventories drop constraint if exists manager_inventories_family_check;
  alter table public.manager_inventories add constraint manager_inventories_family_check check(
    (expected_sobebra is null and expected_other is null and actual_sobebra is null and actual_other is null
       and shortage is null and surplus is null)
    or (expected_sobebra>=0 and expected_other>=0 and actual_sobebra>=0 and actual_other>=0
       and expected_sobebra+expected_other=expected and actual_sobebra+actual_other=actual
       and shortage=greatest(0,expected_sobebra-actual_sobebra)+greatest(0,expected_other-actual_other)
       and surplus=greatest(0,actual_sobebra-expected_sobebra)+greatest(0,actual_other-expected_other)));
end $cycle_constraints$;
create unique index if not exists debts_manager_inventory_unique
  on public.debts(manager_inventory_id) where manager_inventory_id is not null;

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
  if new.kind='inventory_adjustment' then
    -- Inventaire du comptoir validé : le compté devient le stock témoin.
    -- Manquant nouveau en dette (employee_debt), surplus sans crédit d'argent,
    -- aucun cash ni Momo. Les soldes par famille ne passent pas sous zéro.
    if new.cash_delta<>0 or new.momo_delta<>0 or new.employee_debt<0
       or new.sobebra_delta+new.other_delta<>new.merchandise_delta then
      raise exception 'Écriture d’inventaire du comptoir invalide.';
    end if;
    select * into balance_v from public.manager_family_balances(new.manager_id);
    if balance_v.sobebra+new.sobebra_delta<0 or balance_v.other+new.other_delta<0 then
      raise exception 'Le comptage d’inventaire ne peut pas rendre le stock du comptoir négatif.';
    end if;
    return new;
  end if;
  if new.kind='loss' then
    -- Casse/fuite au comptoir : la valeur de vente sort de la responsabilité
    -- du gérant, sans cash, sans Momo et sans dette. Une seule famille.
    if new.merchandise_delta>=0 or new.cash_delta<>0 or new.momo_delta<>0 or new.employee_debt<>0
       or new.sobebra_delta+new.other_delta<>new.merchandise_delta
       or (new.sobebra_delta<>0 and new.other_delta<>0) then
      raise exception 'Écriture de casse ou fuite invalide.';
    end if;
    select * into balance_v from public.manager_family_balances(new.manager_id);
    if balance_v.sobebra+new.sobebra_delta<0 or balance_v.other+new.other_delta<0 then
      raise exception 'La valeur de la perte dépasse la marchandise de cette famille encore confiée à ce gérant.';
    end if;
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
revoke all on function public.classify_manager_ledger_family() from public,anon,authenticated;

-- Handler inséré dans le journal des corrections (5 h) : corriger ou annuler
-- l'inventaire réévalue ou retire l'écriture et la dette créées, avec motif
-- et archive de l'opération.
do $wrap_command$
begin
  if to_regprocedure('public.apply_command_pre_manager_inventory(uuid,jsonb)') is null then
    alter function public.apply_command_pre_021(uuid,jsonb) rename to apply_command_pre_manager_inventory;
  end if;
end $wrap_command$;
create or replace function public.apply_command_pre_021(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  p jsonb:=p_command->'payload';actor public.profiles%rowtype;
  day date;manager_v uuid;employee_v uuid;note_v text;
  expected_sobebra_v bigint;expected_other_v bigint;actual_sobebra_v bigint;actual_other_v bigint;
  gap_sobebra_v bigint;gap_other_v bigint;shortage_v bigint;surplus_v bigint;
  balance_v record;debt_v uuid;
begin
  if p_command->>'type'<>'manager.inventory'
     or coalesce((p->>'chargeShortage')::boolean,false) is not true then
    return public.apply_command_pre_manager_inventory(p_id,p_command);
  end if;
  if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
  select * into strict actor from public.profiles where id=public.operation_actor();
  if actor.role<>'admin' then
    raise exception 'Seul l’administrateur peut valider l’inventaire du comptoir et imputer un manquant au gérant.';
  end if;
  day:=public.valid_date(p->>'date');
  note_v:=trim(coalesce(p->>'note',''));
  manager_v:=nullif(p->>'managerId','')::uuid;
  employee_v:=nullif(p->>'employeeId','')::uuid;
  actual_sobebra_v:=public.nat(p,'actualSobebra');
  actual_other_v:=public.nat(p,'actualOther');
  if length(note_v)<3 then raise exception 'Expliquez le comptage.'; end if;
  if manager_v is null or not exists(select 1 from public.profiles where id=manager_v and role in ('manager','admin')) then
    raise exception 'Sélectionnez un compte gérant actif.';
  end if;
  if employee_v is not null and not exists(select 1 from public.employees where id=employee_v) then
    raise exception 'La fiche de paie sélectionnée est introuvable.';
  end if;
  if public.nat(p,'actual')<>actual_sobebra_v+actual_other_v then
    raise exception 'La valeur comptée doit égaler Sobebra + autres produits.';
  end if;
  select * into balance_v from public.manager_family_balances(manager_v);
  if balance_v.unallocated<>0 then
    raise exception 'Répartissez d’abord le solde non classé entre Sobebra et autres produits.';
  end if;
  expected_sobebra_v:=balance_v.sobebra;expected_other_v:=balance_v.other;
  gap_sobebra_v:=actual_sobebra_v-expected_sobebra_v;
  gap_other_v:=actual_other_v-expected_other_v;
  shortage_v:=greatest(0,-gap_sobebra_v)+greatest(0,-gap_other_v);
  surplus_v:=greatest(0,gap_sobebra_v)+greatest(0,gap_other_v);
  if shortage_v>0 then debt_v:=public.operation_uuid(); end if;
  insert into public.manager_inventories(id,manager_id,date,expected,actual,gap,note,created_by,
    expected_sobebra,expected_other,actual_sobebra,actual_other,shortage,surplus,employee_id,debt_id)
  values((p->>'id')::uuid,manager_v,day,expected_sobebra_v+expected_other_v,
    actual_sobebra_v+actual_other_v,actual_sobebra_v+actual_other_v-expected_sobebra_v-expected_other_v,
    note_v,actor.id,expected_sobebra_v,expected_other_v,actual_sobebra_v,actual_other_v,
    shortage_v,surplus_v,employee_v,debt_v);
  if shortage_v>0 then
    insert into public.debts(id,employee_id,manager_id,manager_inventory_id,date,kind,amount,balance,note)
    values(debt_v,employee_v,manager_v,(p->>'id')::uuid,day,'shortage',shortage_v,shortage_v,
      'Manquant d’inventaire du comptoir · '||note_v);
  end if;
  insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,sobebra_delta,other_delta,
    cash_delta,momo_delta,employee_debt,note,created_by)
  values(public.operation_uuid(),manager_v,day,'inventory_adjustment',
    gap_sobebra_v+gap_other_v,gap_sobebra_v,gap_other_v,0,0,shortage_v,
    'Inventaire du comptoir validé · théorique '||(expected_sobebra_v+expected_other_v)
      ||' · compté '||(actual_sobebra_v+actual_other_v)
      ||case when shortage_v>0 then ' · manquant nouveau '||shortage_v||' imputé au gérant' else '' end
      ||case when surplus_v>0 then ' · surplus '||surplus_v||' signalé, sans crédit' else '' end
      ||' · '||note_v,actor.id);
  return public.finish_command(p_id,p_command);
end $$;

do $wrap_snapshot$
begin
  if to_regprocedure('public.get_snapshot_pre_inventory_cycle()') is null then
    alter function public.get_snapshot() rename to get_snapshot_pre_inventory_cycle;
  end if;
end $wrap_snapshot$;
create or replace function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
  result:=public.get_snapshot_pre_inventory_cycle();
  result:=jsonb_set(result,'{data,inventoryCycleVersion}','1'::jsonb);
  result:=jsonb_set(result,'{data,managerInventories}',coalesce((
    select jsonb_agg(item||jsonb_build_object(
      'expectedSobebra',i.expected_sobebra,'expectedOther',i.expected_other,
      'actualSobebra',i.actual_sobebra,'actualOther',i.actual_other,
      'shortage',i.shortage,'surplus',i.surplus,'debtId',i.debt_id,
      'employeeId',i.employee_id,'validated',i.expected_sobebra is not null)
      order by position)
    from jsonb_array_elements(result#>'{data,managerInventories}') with ordinality as items(item,position)
    join public.manager_inventories i on i.id=(item->>'id')::uuid),'[]'::jsonb));
  result:=jsonb_set(result,'{data,debts}',coalesce((
    select jsonb_agg(item||jsonb_build_object(
      'managerId',d.manager_id,'managerInventoryId',d.manager_inventory_id)
      order by position)
    from jsonb_array_elements(result#>'{data,debts}') with ordinality as items(item,position)
    join public.debts d on d.id=(item->>'id')::uuid),'[]'::jsonb));
  return result;
end $$;

revoke all on function public.apply_command_pre_021(uuid,jsonb),
  public.apply_command_pre_manager_inventory(uuid,jsonb),
  public.get_snapshot_pre_inventory_cycle(),public.classify_manager_ledger_family()
  from public,anon,authenticated;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot() to authenticated;
notify pgrst,'reload schema';
$migration_0026$;
    raise notice '202612290026_inventory_cycle.sql : installee.';
  end if;
end $etape_0026$;

-- 202612290027_friendly_errors.sql
do $etape_0027$
declare installed boolean[] := array[
    position('operation_mode()=''rollback''' in pg_get_functiondef('public.classify_manager_ledger_family()'::regprocedure))>0
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612290027_friendly_errors.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612290027_friendly_errors.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0027$
-- Restaure le contournement « rollback » du journal des corrections sur
-- classify_manager_ledger_family, perdu lors de sa redéfinition en 025/026 :
-- pendant l'annulation journalisée d'une opération, le trigger ne doit pas
-- reclasser les écritures restaurées. Aucune donnée n'est modifiée.
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regprocedure('public.classify_manager_ledger_family()') is null
     or to_regprocedure('public.operation_mode()') is null
     or to_regprocedure('public.apply_command_pre_loss(uuid,jsonb)') is null then
    raise exception 'Installez les migrations 001 à 026 avant cette mise à jour.';
  end if;
end $prerequisites$;

do $classify_rollback$
declare definition text;
begin
  select pg_get_functiondef('public.classify_manager_ledger_family()'::regprocedure) into definition;
  if position('operation_mode()=''rollback''' in definition)=0 then
    definition:=regexp_replace(definition,'\mbegin\M',
      'begin if public.operation_mode()=''rollback'' then return new; end if;','i');
    execute definition;
  end if;
end $classify_rollback$;

revoke all on function public.classify_manager_ledger_family() from public,anon,authenticated;
notify pgrst,'reload schema';
$migration_0027$;
    raise notice '202612290027_friendly_errors.sql : installee.';
  end if;
end $etape_0027$;

-- 202612290028_consignments.sql
do $etape_0028$
declare installed boolean[] := array[
    to_regclass('public.consignments') is not null,
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.stock_movements') and attname='consignment_id' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.inventory_lines') and attname='consigned' and not attisdropped),
    to_regprocedure('public.apply_command_pre_consignment(uuid,jsonb)') is not null,
    to_regprocedure('public.apply_command_consignment(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_pre_consignment()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612290028_consignments.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612290028_consignments.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0028$
-- Boissons consignées : bouteilles laissées au comptoir au nom du client,
-- avec le nom de la serveuse, affichées dans le point de la journée et son
-- historique. Modèle comptable (identique au domaine local) :
-- - à la consignation, le stock physique total ne bouge pas : les bouteilles
--   sont mises de côté au comptoir, identifiées « consignées », et sortent
--   du disponible à la vente (quantité bornée par le comptoir disponible,
--   hors réserve et hors consignations déjà en attente) ;
-- - déjà payée : l'argent entre dans le point du jour (cash/Momo de la
--   serveuse) et la valeur sort de la responsabilité du gérant dès la
--   consignation (écriture manager_ledger « consignment », sans cash, hors
--   ventes, comme une casse au comptoir). La validation du point retranche
--   cette valeur de sa déduction de marchandise : jamais de double compte ;
-- - à payer : la valeur reste dans la responsabilité du gérant (pool en
--   attente réservé, jamais promis deux fois) ; au retrait, le client paie,
--   l'argent entre dans le point du jour du retrait et la valeur sort alors
--   de la responsabilité du gérant ;
-- - au retrait, le stock physique baisse ; déjà payée, aucun argent. Mention
--   « Retirée le … par l'intéressé, servie par [serveuse du retrait] »,
--   double retrait refusé, historique conservé ;
-- - annulation possible uniquement en attente et à payer (bouteilles
--   rendues au disponible, sans argent) ; déjà payée, seul le retrait ou une
--   correction dans les 5 heures solde la consignation ;
-- - jamais une vente de produit, jamais un manquant de serveuse ou de
--   gérant. Inventaire : les consignées présentes font partie du compté
--   physique et sont identifiées à part ; les retraits sont exclus du vendu
--   déduit. Au comptoir en valeur, le pool payé est hors responsabilité du
--   gérant (à exclure du compté), le pool à payer est dedans (à inclure).
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regclass('public.products') is null
     or to_regclass('public.employees') is null
     or to_regclass('public.profiles') is null
     or to_regclass('public.manager_ledger') is null
     or to_regclass('public.stock_movements') is null
     or to_regclass('public.inventory_lines') is null
     or to_regclass('public.day_closures') is null
     or to_regclass('public.manager_daily_points') is null
     or to_regclass('public.daily_sheets') is null
     or to_regprocedure('public.apply_command_pre_021(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_manager_inventory(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_loss(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_release(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_reserve(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_stock_v4(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null
     or to_regprocedure('public.get_snapshot_pre_inventory_cycle()') is null
     or to_regprocedure('public.priced_amount(bigint,bigint,integer)') is null
     or to_regprocedure('public.manager_family_balances(uuid)') is null
     or to_regprocedure('public.classify_manager_ledger_family()') is null
     or to_regprocedure('public.admin_reset_data(text)') is null
     or to_regprocedure('public.capture_operation_change()') is null
     or position('operation_mode()=''rollback''' in pg_get_functiondef('public.classify_manager_ledger_family()'::regprocedure))=0
     or not exists(select 1 from pg_attribute where attrelid='public.stock_movements'::regclass and attname='loss_reason' and not attisdropped)
     or not exists(select 1 from pg_attribute where attrelid='public.stock_movements'::regclass and attname='sale_amount' and not attisdropped)
     or not exists(select 1 from pg_attribute where attrelid='public.inventory_lines'::regclass and attname='losses' and not attisdropped)
     or not exists(select 1 from pg_attribute where attrelid='public.products'::regclass and attname='reserve_stock' and not attisdropped) then
    raise exception 'Installez les migrations 001 à 027 avant la mise à jour « boissons consignées ».';
  end if;
end $prerequisites$;

create table if not exists public.consignments (
  id uuid primary key,
  product_id uuid not null references public.products(id) on delete restrict,
  quantity bigint not null check(quantity between 1 and 1000000),
  client_name text not null check(length(trim(client_name)) between 2 and 150),
  employee_id uuid not null references public.employees(id) on delete restrict,
  manager_id uuid not null references public.profiles(id) on delete restrict,
  date date not null,
  paid boolean not null,
  amount bigint not null check(amount>=0),
  family text not null check(family in ('sobebra','other')),
  price bigint not null check(price>=0),
  price_quantity integer not null default 1 check(price_quantity between 1 and 1000),
  pack integer check(pack is null or pack between 1 and 1000),
  case_price bigint check(case_price is null or case_price>=0),
  note text not null default '' check(length(note)<=500),
  status text not null default 'pending' check(status in ('pending','withdrawn','cancelled')),
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default public.operation_time(),
  withdrawn_on date,
  withdrawn_at timestamptz,
  withdrawn_by_employee_id uuid references public.employees(id) on delete restrict,
  withdrawn_by uuid references public.profiles(id) on delete restrict,
  cancelled_on date,
  cancelled_at timestamptz,
  cancellation_reason text,
  check((status='pending' and withdrawn_on is null and withdrawn_at is null
      and withdrawn_by_employee_id is null and withdrawn_by is null
      and cancelled_on is null and cancelled_at is null and cancellation_reason is null)
    or (status='withdrawn' and withdrawn_on>=date and withdrawn_at is not null
      and withdrawn_by_employee_id is not null and withdrawn_by is not null
      and cancelled_on is null and cancelled_at is null and cancellation_reason is null)
    or (status='cancelled' and not paid and cancelled_on>=date and cancelled_at is not null
      and length(trim(cancellation_reason)) between 3 and 500
      and withdrawn_on is null and withdrawn_at is null
      and withdrawn_by_employee_id is null and withdrawn_by is null))
);
alter table public.consignments enable row level security;
revoke all on public.consignments from public,anon,authenticated;
do $consignment_policy$
begin
  if not exists(select 1 from pg_policy where polrelid='public.consignments'::regclass and polname='deny_direct_access') then
    create policy deny_direct_access on public.consignments for all to anon,authenticated using(false) with check(false);
  end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.consignments'::regclass and tgname='operation_change' and not tgisinternal) then
    create trigger operation_change after insert or update or delete on public.consignments
      for each row execute function public.capture_operation_change();
  end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.consignments'::regclass and tgname='audit_change' and not tgisinternal) then
    create trigger audit_change after insert or update on public.consignments
      for each row execute function public.capture_audit();
  end if;
end $consignment_policy$;
create index if not exists consignments_pending_product_idx
  on public.consignments(product_id) where status='pending';
create index if not exists consignments_manager_status_idx
  on public.consignments(manager_id,status);
create index if not exists consignments_date_idx on public.consignments(date);
create index if not exists consignments_withdrawn_idx
  on public.consignments(withdrawn_on) where withdrawn_on is not null;

alter table public.stock_movements add column if not exists consignment_id uuid
  references public.consignments(id) on delete restrict;
alter table public.inventory_lines add column if not exists consignment_withdrawals bigint not null default 0;
alter table public.inventory_lines add column if not exists consigned bigint not null default 0;

do $consignment_constraints$
begin
  alter table public.stock_movements drop constraint if exists stock_movements_type_check;
  alter table public.stock_movements add constraint stock_movements_type_check
    check(type in ('supply','issue','inventory','reversal','loss','consignment'));
  alter table public.stock_movements drop constraint if exists stock_movements_loss_check;
  alter table public.stock_movements add constraint stock_movements_loss_check check(
    (type not in ('loss','consignment') and loss_reason is null and loss_source is null
       and manager_id is null and cost_amount is null and sale_amount is null
       and consignment_id is null)
    or (type='loss' and quantity<0 and loss_reason in ('casse','fuite')
       and loss_source in ('reserve','counter') and cost_amount>=0 and sale_amount>=0
       and consignment_id is null
       and ((loss_source='reserve' and manager_id is null)
         or (loss_source='counter' and manager_id is not null)))
    or (type='consignment' and quantity<0 and loss_reason is null and loss_source is null
       and manager_id is not null and cost_amount is null and sale_amount>=0
       and consignment_id is not null));
  alter table public.manager_ledger drop constraint if exists manager_ledger_kind_check;
  alter table public.manager_ledger add constraint manager_ledger_kind_check
    check(kind in ('entrust','sales','collection','deposit','repayment','reversal',
      'family_allocation','loss','inventory_adjustment','consignment'));
  alter table public.inventory_lines drop constraint if exists inventory_lines_consignment_check;
  alter table public.inventory_lines add constraint inventory_lines_consignment_check
    check(consignment_withdrawals>=0 and consigned>=0);
end $consignment_constraints$;

-- Vendu déduit d'inventaire : casses, fuites et retraits de consignations
-- déclarés exclus (message mis à jour, calcul inchangé).
create or replace function public.inventory_sold(p_opening bigint,p_supplies bigint,p_losses bigint,p_counted bigint)
returns bigint language plpgsql immutable set search_path=public,pg_temp as $$
begin
 if p_opening is null or p_supplies is null or p_losses is null or p_counted is null
    or least(p_opening,p_supplies,p_losses,p_counted)<0 or p_counted>p_opening+p_supplies-p_losses then
   raise exception 'Le comptage dépasse le stock initial, les entrées, les casses déclarées et les retraits de consignations. Vérifiez les approvisionnements, les pertes et les retraits.';
 end if;
 return p_opening+p_supplies-p_losses-p_counted;
end $$;
revoke all on function public.inventory_sold(bigint,bigint,bigint,bigint) from public,anon,authenticated;

-- Écriture « consignment » : même garde que la casse au comptoir (valeur de
-- vente sortant de la responsabilité, sans cash, Momo ni dette, une famille).
-- Fonction recréée en entier (corps 026 + contournement rollback 027 +
-- branche consignation), comme 025/026 l'ont fait avant elle.
create or replace function public.classify_manager_ledger_family() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare line_v jsonb;product_v public.products%rowtype;quantity_v bigint;amount_v bigint;
        sob_v bigint:=0;other_v bigint:=0;balance_v record;sheet_v public.daily_sheets%rowtype;
begin
  if public.operation_mode()='rollback' then return new; end if;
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
  if new.kind='inventory_adjustment' then
    if new.cash_delta<>0 or new.momo_delta<>0 or new.employee_debt<0
       or new.sobebra_delta+new.other_delta<>new.merchandise_delta then
      raise exception 'Écriture d’inventaire du comptoir invalide.';
    end if;
    select * into balance_v from public.manager_family_balances(new.manager_id);
    if balance_v.sobebra+new.sobebra_delta<0 or balance_v.other+new.other_delta<0 then
      raise exception 'Le comptage d’inventaire ne peut pas rendre le stock du comptoir négatif.';
    end if;
    return new;
  end if;
  if new.kind in ('loss','consignment') then
    -- Casse/fuite au comptoir et boissons consignées payées : la valeur de
    -- vente sort de la responsabilité du gérant, sans cash, sans Momo et
    -- sans dette. Une seule famille.
    if new.merchandise_delta>=0 or new.cash_delta<>0 or new.momo_delta<>0 or new.employee_debt<>0
       or new.sobebra_delta+new.other_delta<>new.merchandise_delta
       or (new.sobebra_delta<>0 and new.other_delta<>0) then
      raise exception 'Écriture de % invalide.',case when new.kind='loss' then 'casse ou fuite' else 'consignation' end;
    end if;
    select * into balance_v from public.manager_family_balances(new.manager_id);
    if balance_v.sobebra+new.sobebra_delta<0 or balance_v.other+new.other_delta<0 then
      raise exception 'La valeur % dépasse la marchandise de cette famille encore confiée à ce gérant.',
        case when new.kind='loss' then 'de la perte' else 'consignée' end;
    end if;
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
revoke all on function public.classify_manager_ledger_family() from public,anon,authenticated;

-- Validation du point : l'argent consigné payé ce jour est dans le total
-- déclaré, mais sa valeur est déjà sortie de la responsabilité du gérant.
-- La déduction de marchandise du point l'exclut (par famille) pour ne
-- jamais compter deux fois. Le point validé garde les totaux déclarés.
do $finalize_consignment$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.apply_command_pre_reserve(uuid,jsonb)'::regprocedure) into original;
  corrected:=original;
  if position('cons_sob_v' in corrected)=0 then
    -- Garde sémantique (pas de texte exact) : la fonction en production peut
    -- différer du fichier par les espaces ou les apostrophes. On exige les
    -- marqueurs du point de la journée, puis chaque remplacement est vérifié.
    if position($m$'day.finalize'$m$ in corrected)=0
       or position('manager_daily_points' in corrected)=0
       or corrected !~ 'point_credit\s+bigint;'
       or corrected !~ 'other_v\s*:=\s*public\.nat\(p,''other''\);sob_v\s*:=\s*total_v-other_v;'
       or corrected !~ 'total_v\s*>\s*family_v\.merchandise'
       or corrected !~ 'total_v\s*>\s*0 and family_v\.unallocated\s*<>\s*0'
       or corrected !~ 'sob_v\s*>\s*family_v\.sobebra or other_v\s*>\s*family_v\.other'
       or corrected !~ 'values\(manager_id_v,day,''sales'',-total_v,-sob_v,-other_v' then
      raise exception 'Fonction du point de la journée inattendue : mise à jour « boissons consignées » annulée.';
    end if;
    corrected:=regexp_replace(corrected,'point_credit\s+bigint;',
      'point_credit bigint;cons_sob_v bigint:=0;cons_other_v bigint:=0;red_sob_v bigint;red_other_v bigint;');
    corrected:=regexp_replace(corrected,
      '(other_v\s*:=\s*public\.nat\(p,''other''\);sob_v\s*:=\s*total_v-other_v;\s*if sob_v<0 then raise exception ''[^'']*''; end if;)',
      '\1'||chr(10)||
      '    select coalesce(sum(amount) filter(where family=''sobebra''),0),'||chr(10)||
      '           coalesce(sum(amount) filter(where family<>''sobebra''),0)'||chr(10)||
      '      into cons_sob_v,cons_other_v from public.consignments'||chr(10)||
      '     where manager_id=manager_id_v and status<>''cancelled'''||chr(10)||
      '       and ((paid and date=day) or (not paid and withdrawn_on=day));'||chr(10)||
      '    red_sob_v:=sob_v-cons_sob_v;red_other_v:=other_v-cons_other_v;'||chr(10)||
      '    if red_sob_v<0 or red_other_v<0 then'||chr(10)||
      '      raise exception ''La répartition Sobebra / autres produits doit inclure l’argent des boissons consignées payées ce jour, dans la famille de chaque produit consigné. Vérifiez le montant des autres produits.'';'||chr(10)||
      '    end if;');
    corrected:=regexp_replace(corrected,'if total_v\s*>\s*family_v\.merchandise then',
      'if red_sob_v+red_other_v>family_v.merchandise then');
    corrected:=regexp_replace(corrected,'if total_v\s*>\s*0 and family_v\.unallocated\s*<>\s*0 then',
      'if red_sob_v+red_other_v>0 and family_v.unallocated<>0 then');
    corrected:=regexp_replace(corrected,'if sob_v\s*>\s*family_v\.sobebra or other_v\s*>\s*family_v\.other then',
      'if red_sob_v>family_v.sobebra or red_other_v>family_v.other then');
    corrected:=regexp_replace(corrected,
      'if total_v\s*>\s*0 then(\s*insert into public\.manager_ledger\(manager_id,date,kind,merchandise_delta,sobebra_delta,other_delta,cash_delta,momo_delta,employee_debt,note,created_by\)\s*)values\(manager_id_v,day,''sales'',-total_v,-sob_v,-other_v,0,0,0,[^;]*,actor\.id\);',
      'if red_sob_v+red_other_v>0 then\1values(manager_id_v,day,''sales'',-(red_sob_v+red_other_v),-red_sob_v,-red_other_v,0,0,0,''Point de la journée · Sobebra ''||sob_v||'' FCFA · Autres produits ''||other_v||'' FCFA''||case when cons_sob_v+cons_other_v>0 then '' · dont boissons consignées payées ''||(cons_sob_v+cons_other_v)||'' FCFA déjà sorties de la responsabilité'' else '''' end,actor.id);');
  end if;
  if position('cons_sob_v bigint' in corrected)=0
     or position('red_sob_v:=sob_v-cons_sob_v' in corrected)=0
     or position('red_sob_v+red_other_v>family_v.merchandise' in corrected)=0
     or position('-(red_sob_v+red_other_v)' in corrected)=0 then
    raise exception 'Fonction du point de la journée inattendue : mise à jour « boissons consignées » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $finalize_consignment$;
revoke all on function public.apply_command_pre_reserve(uuid,jsonb) from public,anon,authenticated;

-- Les bouteilles consignées présentes ne peuvent être ni déclarées en
-- casse/fuite au comptoir ni reclassées en réserve par un comptage : garde
-- appliquée avant délégation, sans modifier les handlers existants.
create or replace function public.consignment_stock_guard(p_id uuid,p_command jsonb) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare p jsonb:=p_command->'payload';prod public.products%rowtype;pending_v bigint;
begin
  if exists(select 1 from public.operation_records where id=p_id) then return; end if;
  if p_command->>'type'='stock.loss' and p->>'source'='counter' then
    select * into prod from public.products where id=(p->>'productId')::uuid;
    if not found or prod.reserve_stock is null then return; end if;
    select coalesce(sum(quantity),0) into pending_v from public.consignments
     where product_id=prod.id and status='pending';
    if pending_v>0 and public.nat(p,'quantity')>prod.stock-prod.reserve_stock-pending_v then
      raise exception 'Quantité supérieure au stock du comptoir disponible pour % (%, hors boissons consignées). Vérifiez la source de la perte.',
        prod.name,prod.stock-prod.reserve_stock-pending_v;
    end if;
  elsif p_command->>'type'='stock.reserve' then
    select * into prod from public.products where id=(p->>'productId')::uuid;
    if not found then return; end if;
    select coalesce(sum(quantity),0) into pending_v from public.consignments
     where product_id=prod.id and status='pending';
    if pending_v>0 and public.nat(p,'actual')>prod.stock-pending_v then
      raise exception 'La réserve comptée doit être comprise entre zéro et le stock du bar hors boissons consignées au comptoir. Indiquez un motif.';
    end if;
  end if;
end $$;
revoke all on function public.consignment_stock_guard(uuid,jsonb) from public,anon,authenticated;

-- Inventaire physique : retraits de consignations exclus du vendu déduit,
-- consignées présentes identifiées sur la ligne et incluses dans le compté.
-- Fiches produits : les bouteilles consignées ne peuvent pas être prises.
do $inventory_consignment$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.apply_command_stock_v4(uuid,jsonb)'::regprocedure) into original;
  corrected:=original;
  if position('withdrawals_v' in corrected)=0 then
    if position('inventory_lines' in corrected)=0
       or corrected !~ 'losses_v\s+bigint;'
       or position('losses_v:=0;' in corrected)=0
       or corrected !~ 'type=''loss'' and m\.recorded_at>baseline\.at and m\.recorded_at<=stamp;'
       or corrected !~ 'inventory_sold\(opening,supplied,losses_v,actual\)'
       or corrected !~ 'insert into public\.inventory_lines\(inventory_id,product_id,opening,supplies,losses,counted'
       or corrected !~ 'values\(target,prod\.id,opening,supplied,losses_v,actual'
       or corrected !~ 'received_v\s*>\s*prod\.stock' then
      raise exception 'Fonction d’inventaire inattendue : mise à jour « boissons consignées » annulée.';
    end if;
    corrected:=regexp_replace(corrected,'losses_v\s+bigint;',
      'losses_v bigint;withdrawals_v bigint;consigned_v bigint;');
    corrected:=replace(corrected,'losses_v:=0;',
      'losses_v:=0;withdrawals_v:=0;select coalesce(sum(c.quantity),0) into consigned_v from public.consignments c where c.product_id=prod.id and c.status=''pending'';');
    corrected:=regexp_replace(corrected,
      '(type=''loss'' and m\.recorded_at>baseline\.at and m\.recorded_at<=stamp;)',
      '\1select coalesce(sum(-m.quantity),0) into withdrawals_v from public.stock_movements m where m.product_id=prod.id and m.type=''consignment'' and m.recorded_at>baseline.at and m.recorded_at<=stamp;');
    corrected:=regexp_replace(corrected,'inventory_sold\(opening,supplied,losses_v,actual\)',
      'inventory_sold(opening,supplied,losses_v+withdrawals_v,actual)');
    corrected:=regexp_replace(corrected,
      'insert into public\.inventory_lines\(inventory_id,product_id,opening,supplies,losses,counted',
      'if actual<consigned_v then raise exception ''Le comptage est inférieur aux boissons consignées encore présentes au comptoir : comptez-les aussi, elles sont physiquement là.''; end if;insert into public.inventory_lines(inventory_id,product_id,opening,supplies,losses,consignment_withdrawals,consigned,counted');
    corrected:=regexp_replace(corrected,'values\(target,prod\.id,opening,supplied,losses_v,actual',
      'values(target,prod.id,opening,supplied,losses_v,withdrawals_v,consigned_v,actual');
    corrected:=regexp_replace(corrected,'received_v\s*>\s*prod\.stock',
      'received_v>prod.stock-(select coalesce(sum(c.quantity),0) from public.consignments c where c.product_id=prod.id and c.status=''pending'')');
  end if;
  if position('withdrawals_v bigint' in corrected)=0
     or position('consignment_withdrawals,consigned' in corrected)=0
     or position('losses_v+withdrawals_v' in corrected)=0
     or position('actual<consigned_v' in corrected)=0
     or position('received_v>prod.stock-(' in corrected)=0 then
    raise exception 'Fonction d’inventaire inattendue : mise à jour « boissons consignées » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $inventory_consignment$;
revoke all on function public.apply_command_stock_v4(uuid,jsonb) from public,anon,authenticated;

-- La réinitialisation administrateur vide aussi les consignations.
do $reset_consignment$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.admin_reset_data(text)'::regprocedure) into original;
  corrected:=original;
  if position('public.consignments' in corrected)=0 then
    if position('public.operation_runtime' in corrected)=0 then
      raise exception 'Fonction de réinitialisation inattendue : mise à jour « boissons consignées » annulée.';
    end if;
    corrected:=regexp_replace(corrected,'public\.operation_runtime\s*,',
      'public.operation_runtime, public.consignments,');
  end if;
  if position('public.consignments' in corrected)=0 then
    raise exception 'Fonction de réinitialisation inattendue : mise à jour « boissons consignées » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $reset_consignment$;
revoke all on function public.admin_reset_data(text) from public,anon;
grant execute on function public.admin_reset_data(text) to authenticated;

-- Handler inséré dans le journal des corrections (5 h) : corriger ou annuler
-- une consignation, un retrait ou une annulation réévalue les opérations
-- liées avec leur auteur et leur heure d'origine.
do $wrap_command$
begin
  if to_regprocedure('public.apply_command_pre_consignment(uuid,jsonb)') is null then
    alter function public.apply_command_pre_021(uuid,jsonb) rename to apply_command_pre_consignment;
  end if;
end $wrap_command$;
create or replace function public.apply_command_pre_021(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if p_command->>'type' in ('consignment.create','consignment.withdraw','consignment.cancel') then
    return public.apply_command_consignment(p_id,p_command);
  end if;
  if p_command->>'type' in ('stock.loss','stock.reserve') then
    perform public.consignment_stock_guard(p_id,p_command);
  end if;
  return public.apply_command_pre_consignment(p_id,p_command);
end $$;
create or replace function public.apply_command_consignment(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  p jsonb:=p_command->'payload';action text:=p_command->>'type';
  actor public.profiles%rowtype;prod public.products%rowtype;
  emp public.employees%rowtype;cons public.consignments%rowtype;
  day date;qty bigint;client_v text;note_v text;reason_v text;paid_v boolean;
  manager_v uuid;amount_v bigint;counter_v bigint;pending_v bigint;
  pending_unpaid_v bigint;balance_v record;family_v text;label_v text;
begin
  if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
  select * into strict actor from public.profiles where id=public.operation_actor();
  if actor.role not in ('admin','manager') then raise exception 'Action réservée au gérant ou à l’administrateur.'; end if;
  day:=public.valid_date(p->>'date');
  if action='consignment.create' then
    qty:=public.nat(p,'quantity');
    client_v:=trim(coalesce(p->>'clientName',''));
    note_v:=trim(coalesce(p->>'note',''));
    if jsonb_typeof(p->'paid') is distinct from 'boolean' then
      raise exception 'Indiquez si le client a déjà payé ou paiera au retrait.';
    end if;
    paid_v:=(p->>'paid')::boolean;
    if qty=0 then raise exception 'Indiquez la quantité consignée (au moins 1).'; end if;
    if length(client_v) not between 2 and 150 then
      raise exception 'Indiquez le nom du client qui laisse ses boissons consignées (2 à 150 caractères).';
    end if;
    if length(note_v)>500 then raise exception 'La précision ne doit pas dépasser 500 caractères.'; end if;
    if exists(select 1 from public.day_closures where date=day) then
      raise exception 'Cette journée est déjà clôturée : la consignation ne peut plus y être déclarée.';
    end if;
    if exists(select 1 from public.consignments where id=(p->>'id')::uuid) then
      raise exception 'Cette consignation existe déjà.';
    end if;
    select * into prod from public.products where id=(p->>'productId')::uuid for update;
    if not found then raise exception 'Produit introuvable.'; end if;
    select * into emp from public.employees where id=(p->>'employeeId')::uuid;
    if not found then raise exception 'Serveuse introuvable.'; end if;
    if emp.approval_status<>'approved' or emp.hired_on>day
       or (emp.departed_on is not null and emp.departed_on<day) then
      raise exception 'Cette serveuse n’est pas en service à cette date.';
    end if;
    if prod.reserve_stock is null then
      raise exception 'Comptez d’abord la réserve de % dans Stock & inventaire : la répartition réserve / comptoir doit être connue avant de consigner.',prod.name;
    end if;
    manager_v:=case when actor.role='manager' then actor.id else nullif(p->>'managerId','')::uuid end;
    if manager_v is null then raise exception 'Sélectionnez le gérant dont le comptoir garde les boissons consignées.'; end if;
    if actor.role='manager' and manager_v<>actor.id then
      raise exception 'Un gérant ne peut consigner que sur son propre comptoir.';
    end if;
    if not exists(select 1 from public.profiles where id=manager_v and role in ('manager','admin')) then
      raise exception 'Sélectionnez un compte gérant actif.';
    end if;
    if paid_v and manager_v<>actor.id then
      raise exception 'Consignation déjà payée : connectez-vous avec le compte du gérant qui encaisse, pour que l’argent entre dans son point du jour.';
    end if;
    select coalesce(sum(quantity),0) into pending_v from public.consignments
     where product_id=prod.id and status='pending';
    counter_v:=prod.stock-prod.reserve_stock-pending_v;
    if qty>counter_v then
      raise exception 'Quantité supérieure au stock du comptoir disponible pour % (%, hors réserve et hors boissons déjà consignées). Confiez d’abord des casiers au comptoir.',prod.name,counter_v;
    end if;
    family_v:=case when prod.family='sobebra' then 'sobebra' else 'other' end;
    amount_v:=case when prod.family='sobebra'
      then (qty/prod.pack)*coalesce(prod.case_price,public.priced_amount(prod.pack,prod.price,prod.price_quantity))
        + public.priced_amount(qty%prod.pack,prod.price,prod.price_quantity)
      else public.priced_amount(qty,prod.price,prod.price_quantity) end;
    select coalesce(sum(amount),0) into pending_unpaid_v from public.consignments
     where manager_id=manager_v and status='pending' and not paid and family=family_v;
    select * into balance_v from public.manager_family_balances(manager_v);
    if amount_v+pending_unpaid_v>(case when family_v='sobebra' then balance_v.sobebra else balance_v.other end) then
      raise exception 'La valeur consignée dépasse la marchandise de cette famille encore confiée à ce gérant. Vérifiez les remises et le point de la journée.';
    end if;
    if paid_v then
      if exists(select 1 from public.manager_daily_points where manager_id=manager_v and date=day) then
        raise exception 'Le point de ce gérant est déjà validé pour cette journée : l’argent de cette consignation ne peut plus y entrer. Enregistrez-la à la prochaine journée de service.';
      end if;
      if exists(select 1 from public.daily_sheets where employee_id=emp.id and date=day
          and status='validated' and entry_source='daily_receipt') then
        raise exception 'Le point de cette serveuse est déjà enregistré pour cette journée : son cash et son Momo ne peuvent plus recevoir l’argent de cette consignation. Corrigez d’abord son point, ou choisissez la serveuse qui encaisse réellement.';
      end if;
    end if;
    insert into public.consignments(id,product_id,quantity,client_name,employee_id,manager_id,
      date,paid,amount,family,price,price_quantity,pack,case_price,note,status,created_by,created_at)
    values((p->>'id')::uuid,prod.id,qty,client_v,emp.id,manager_v,day,paid_v,amount_v,family_v,
      prod.price,prod.price_quantity,prod.pack,prod.case_price,note_v,'pending',actor.id,
      public.operation_time());
    if paid_v then
      insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,sobebra_delta,
        other_delta,cash_delta,momo_delta,employee_debt,note,lines,created_by)
      values(public.operation_uuid(),manager_v,day,'consignment',-amount_v,
        case when family_v='sobebra' then -amount_v else 0 end,
        case when family_v='sobebra' then 0 else -amount_v end,
        0,0,0,'Boissons consignées déjà payées · '||client_v||' · servie par '||emp.name
          ||case when note_v<>'' then ' · '||note_v else '' end,
        jsonb_build_array(jsonb_build_object('productId',prod.id,'quantity',qty,'price',prod.price,
          'priceQuantity',prod.price_quantity,'stockUnit','bottle','pack',prod.pack,
          'casePrice',prod.case_price,'amount',amount_v)),
        actor.id);
    end if;
    return public.finish_command(p_id,p_command);
  end if;
  select * into cons from public.consignments where id=(p->>'id')::uuid for update;
  if not found then raise exception 'Consignation introuvable.'; end if;
  select * into prod from public.products where id=cons.product_id for update;
  if action='consignment.withdraw' then
    if day<cons.date then raise exception 'Le retrait ne peut pas être antérieur à la consignation.'; end if;
    if cons.status='withdrawn' then
      raise exception 'Ces boissons ont déjà été retirées le % par l’intéressé, servie par %. Un second retrait est impossible.',
        to_char(cons.withdrawn_on,'DD/MM/YYYY'),
        coalesce((select name from public.employees where id=cons.withdrawn_by_employee_id),'la serveuse du retrait');
    end if;
    if cons.status='cancelled' then
      raise exception 'Cette consignation a été annulée : elle ne peut plus être retirée. Enregistrez une nouvelle consignation si le client laisse d’autres boissons.';
    end if;
    if actor.role='manager' and cons.manager_id<>actor.id then
      raise exception 'Cette consignation appartient au compte d’un autre gérant : le retrait se fait sur son comptoir.';
    end if;
    if exists(select 1 from public.day_closures where date=day) then
      raise exception 'Cette journée est déjà clôturée : le retrait ne peut plus y être déclaré.';
    end if;
    select * into emp from public.employees where id=(p->>'employeeId')::uuid;
    if not found then raise exception 'Serveuse introuvable.'; end if;
    if emp.approval_status<>'approved' or emp.hired_on>day
       or (emp.departed_on is not null and emp.departed_on<day) then
      raise exception 'Cette serveuse n’est pas en service à cette date.';
    end if;
    if not cons.paid then
      if cons.manager_id<>actor.id then
        raise exception 'Consignation à payer : connectez-vous avec le compte du gérant qui gardait les boissons, pour que l’argent entre dans son point du jour.';
      end if;
      if exists(select 1 from public.manager_daily_points where manager_id=cons.manager_id and date=day) then
        raise exception 'Le point de ce gérant est déjà validé pour cette journée : l’argent de cette consignation ne peut plus y entrer. Enregistrez-la à la prochaine journée de service.';
      end if;
      if exists(select 1 from public.daily_sheets where employee_id=emp.id and date=day
          and status='validated' and entry_source='daily_receipt') then
        raise exception 'Le point de cette serveuse est déjà enregistré pour cette journée : son cash et son Momo ne peuvent plus recevoir l’argent de cette consignation. Corrigez d’abord son point, ou choisissez la serveuse qui encaisse réellement.';
      end if;
      select * into balance_v from public.manager_family_balances(cons.manager_id);
      if cons.amount>(case when cons.family='sobebra' then balance_v.sobebra else balance_v.other end) then
        raise exception 'La valeur à payer dépasse la marchandise de cette famille encore confiée à ce gérant. Vérifiez le dernier inventaire du comptoir avant le retrait.';
      end if;
    end if;
    if prod.stock<cons.quantity then
      raise exception 'Stock physique insuffisant pour retirer ces boissons (% présent). Vérifiez le comptage du stock.',prod.stock;
    end if;
    label_v:='Retrait de boissons consignées · '||cons.client_name||' · servie par '||emp.name;
    update public.consignments set status='withdrawn',withdrawn_on=day,
      withdrawn_at=public.operation_time(),withdrawn_by_employee_id=emp.id,withdrawn_by=actor.id
     where id=cons.id;
    update public.products set stock=stock-cons.quantity where id=prod.id;
    insert into public.stock_movements(id,date,product_id,quantity,type,note,recorded_at,
      manager_id,sale_amount,created_by,consignment_id)
    values(public.operation_uuid(),day,prod.id,-cons.quantity,'consignment',label_v,
      public.operation_time(),cons.manager_id,cons.amount,actor.id,cons.id);
    if not cons.paid then
      insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,sobebra_delta,
        other_delta,cash_delta,momo_delta,employee_debt,note,lines,created_by)
      values(public.operation_uuid(),cons.manager_id,day,'consignment',-cons.amount,
        case when cons.family='sobebra' then -cons.amount else 0 end,
        case when cons.family='sobebra' then 0 else -cons.amount end,
        0,0,0,'Retrait de boissons consignées payé au retrait · '||cons.client_name
          ||' · servie par '||emp.name,
        jsonb_build_array(jsonb_build_object('productId',prod.id,'quantity',cons.quantity,
          'price',cons.price,'priceQuantity',cons.price_quantity,'stockUnit','bottle',
          'pack',cons.pack,'casePrice',cons.case_price,'amount',cons.amount)),
        actor.id);
    end if;
    return public.finish_command(p_id,p_command);
  end if;
  -- consignment.cancel : en attente et à payer uniquement.
  reason_v:=trim(coalesce(p->>'reason',''));
  if day<cons.date then raise exception 'L’annulation ne peut pas être antérieure à la consignation.'; end if;
  if length(reason_v) not between 3 and 500 then
    raise exception 'Indiquez le motif de l’annulation (3 à 500 caractères).';
  end if;
  if actor.role='manager' and cons.manager_id<>actor.id then
    raise exception 'Cette consignation appartient au compte d’un autre gérant.';
  end if;
  if cons.status='withdrawn' then
    raise exception 'Ces boissons ont déjà été retirées le % par l’intéressé, servie par %.',
      to_char(cons.withdrawn_on,'DD/MM/YYYY'),
      coalesce((select name from public.employees where id=cons.withdrawn_by_employee_id),'la serveuse du retrait');
  end if;
  if cons.status='cancelled' then raise exception 'Cette consignation est déjà annulée.'; end if;
  if cons.paid then
    raise exception 'Cette consignation est déjà payée : elle ne peut pas être annulée ici. Le client doit retirer ses boissons, ou corrigez la saisie dans les 5 heures.';
  end if;
  update public.consignments set status='cancelled',cancelled_on=day,
    cancelled_at=public.operation_time(),cancellation_reason=reason_v
   where id=cons.id;
  return public.finish_command(p_id,p_command);
end $$;

create or replace function public.operation_is_editable(action text) returns boolean language sql immutable set search_path=public,pg_temp as $$
  select action=any(array['day.employee','attendance.record','sheet.issue','sheet.create','day.finalize','day.close','day.products',
    'manager.entrust','manager.allocate','manager.family.allocate','manager.deposit','manager.inventory',
    'stock.supply','stock.inventory','stock.reserve','stock.loss','inventory.record','debt.create','debt.settle','punishment.propose','absence.create',
    'payroll.close','payroll.payment','payroll.correct','payroll.pay',
    'consignment.create','consignment.withdraw','consignment.cancel'])
$$;
create or replace function public.operation_manager_allowed(action text) returns boolean language sql immutable set search_path=public,pg_temp as $$
  select action=any(array['day.employee','attendance.record','sheet.issue','sheet.create','day.finalize','day.close','day.products',
    'manager.deposit','manager.inventory','debt.create','debt.settle','punishment.propose','stock.loss',
    'consignment.create','consignment.withdraw','consignment.cancel'])
$$;
create or replace function public.operation_label(action text) returns text language sql immutable set search_path=public,pg_temp as $$
  select case action when 'day.employee' then 'point individuel' when 'attendance.record' then 'présence'
    when 'day.finalize' then 'point de la journée' when 'day.close' then 'point de la journée' when 'day.products' then 'rapport produits'
    when 'sheet.issue' then 'prise de produits' when 'sheet.create' then 'fiche journalière'
    when 'manager.entrust' then 'marchandise confiée' when 'manager.allocate' then 'répartition du stock' when 'manager.deposit' then 'dépôt au promoteur' when 'manager.inventory' then 'inventaire en valeur'
    when 'stock.supply' then 'livraison' when 'stock.loss' then 'casse ou fuite' when 'inventory.record' then 'inventaire physique' when 'debt.create' then 'dette ou avance' when 'debt.settle' then 'remboursement'
    when 'consignment.create' then 'boissons consignées' when 'consignment.withdraw' then 'retrait de boissons consignées' when 'consignment.cancel' then 'annulation de consignation'
    when 'payroll.close' then 'validation de paie' when 'payroll.payment' then 'versement de salaire' when 'payroll.correct' then 'correction de paie'
    when 'punishment.validate' then 'validation de punition' when 'punishment.cancel' then 'annulation de punition' when 'absence.create' then 'absence' else 'saisie ultérieure' end
$$;


-- Enrichissement fondu dans le snapshot existant (pas de seconde
-- ré-agrégation des mouvements et inventaires) : consignmentId sur les
-- mouvements, retraits et consignées présentes sur les lignes d'inventaire.
do $snapshot_fields$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.get_snapshot_pre_inventory_cycle()'::regprocedure) into original;
  corrected:=original;
  if position('consignmentId' in corrected)=0 then
    corrected:=replace(corrected,$old$'saleAmount',m.sale_amount,$old$,
      $new$'saleAmount',m.sale_amount,'consignmentId',m.consignment_id,$new$);
  end if;
  if position('consignmentWithdrawals' in corrected)=0 then
    corrected:=replace(corrected,$old$jsonb_build_object('losses',l.losses)$old$,
      $new$jsonb_build_object('losses',l.losses,'consignmentWithdrawals',l.consignment_withdrawals,'consigned',l.consigned)$new$);
  end if;
  if position('consignmentId' in corrected)=0
     or position('consignmentWithdrawals' in corrected)=0 then
    raise exception 'Fonction d’affichage inattendue : mise à jour « boissons consignées » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $snapshot_fields$;
revoke all on function public.get_snapshot_pre_inventory_cycle() from public,anon,authenticated;

do $wrap_snapshot$
begin
  if to_regprocedure('public.get_snapshot_pre_consignment()') is null then
    alter function public.get_snapshot() rename to get_snapshot_pre_consignment;
  end if;
end $wrap_snapshot$;
create or replace function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;can_see boolean;
begin
  result:=public.get_snapshot_pre_consignment();
  can_see:=result#>>'{profile,role}' in ('admin','manager');
  result:=jsonb_set(result,'{data}',(result->'data')||jsonb_build_object(
    'consignmentVersion',1,'consignments',coalesce((
    select jsonb_agg(jsonb_build_object(
      'id',c.id,'productId',c.product_id,'quantity',c.quantity,'clientName',c.client_name,
      'employeeId',c.employee_id,'managerId',c.manager_id,'date',c.date,'createdAt',c.created_at,
      'paid',c.paid,'amount',c.amount,'family',c.family,'price',c.price,
      'priceQuantity',c.price_quantity,'pack',c.pack,'casePrice',c.case_price,
      'status',c.status,'note',nullif(c.note,''),'createdBy',c.created_by,
      'withdrawnOn',c.withdrawn_on,'withdrawnAt',c.withdrawn_at,
      'withdrawnByEmployeeId',c.withdrawn_by_employee_id,'withdrawnBy',c.withdrawn_by,
      'cancelledOn',c.cancelled_on,'cancelledAt',c.cancelled_at,
      'cancellationReason',c.cancellation_reason)
      order by c.date,c.created_at,c.id)
    from public.consignments c where can_see),'[]'::jsonb)));
  return result;
end $$;

revoke all on function public.apply_command_pre_021(uuid,jsonb),
  public.apply_command_pre_consignment(uuid,jsonb),public.apply_command_consignment(uuid,jsonb),public.consignment_stock_guard(uuid,jsonb),
  public.get_snapshot_pre_consignment(),public.operation_is_editable(text),
  public.operation_manager_allowed(text),public.operation_label(text),
  public.classify_manager_ledger_family(),
  public.inventory_sold(bigint,bigint,bigint,bigint)
  from public,anon,authenticated;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot(),
  public.admin_reset_data(text) to authenticated;
notify pgrst,'reload schema';
$migration_0028$;
    raise notice '202612290028_consignments.sql : installee.';
  end if;
end $etape_0028$;

-- 202612290029_approvals.sql
do $etape_0029$
declare installed boolean[] := array[
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.stock_movements') and attname='approval_status' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.consignments') and attname='approval_status' and not attisdropped),
    exists(select 1 from pg_attribute where attrelid=to_regclass('public.bar_settings') and attname='approvals_since' and not attisdropped),
    to_regprocedure('public.apply_command_pre_approval(uuid,jsonb)') is not null,
    to_regprocedure('public.apply_command_approval(uuid,jsonb)') is not null,
    to_regprocedure('public.get_snapshot_pre_approval()') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612290029_approvals.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612290029_approvals.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0029$
-- Approbation par l'administrateur, après constatation, des casses/fuites
-- et des boissons consignées enregistrées par le gérant.
-- Modèle (identique au domaine local, src/lib/approvals.ts) :
-- - statut d'approbation séparé : approval_status pending/approved/rejected,
--   decided_by, decided_at, decision_reason, sur stock_movements (casses et
--   fuites) et consignments. Défaut 'approved' : les enregistrements anciens
--   sont traités comme approuvés partout ;
-- - enregistrement par un gérant : 'pending'. Effets provisoires immédiats
--   (stock, responsabilité du gérant, argent du point : la réalité physique
--   ne peut pas attendre), affichés « en attente d'approbation » ;
-- - enregistrement par l'administrateur : 'approved' d'emblée, il constate
--   lui-même ;
-- - approbation : changement de statut seul, aucun double effet ;
-- - rejet (motif obligatoire, historique conservé et visible) : annulation
--   propre et complète des effets, aucune fausse trace comptable.
--   Casse/fuite rejetée : stock restauré à la source (réserve ou comptoir),
--   écriture inverse au compte du gérant si perte au comptoir, exclue des
--   totaux de pertes et du vendu déduit d'inventaire.
--   Consignation rejetée : seulement si pas encore retirée ; annulée avec
--   motif ; déjà payée, écriture inverse au compte du gérant et valeur
--   retirée du point (exclue par l'annulation), sauf si le point du jour de
--   l'argent est déjà validé : rejet refusé, corriger d'abord le point.
--   À payer : simple annulation ;
-- - retrait de consignation bloqué tant que l'approbation est en attente,
--   possible après approbation, impossible si rejetée ;
-- - décisions réservées à l'administrateur, tracées (qui a enregistré, qui
--   a décidé, quand) par les champs et le journal d'audit existant.
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regclass('public.products') is null
     or to_regclass('public.profiles') is null
     or to_regclass('public.bar_settings') is null
     or to_regclass('public.stock_movements') is null
     or to_regclass('public.consignments') is null
     or to_regclass('public.manager_ledger') is null
     or to_regclass('public.manager_daily_points') is null
     or to_regclass('public.operation_records') is null
     or to_regprocedure('public.apply_command(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_021(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_consignment(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_consignment(uuid,jsonb)') is null
     or to_regprocedure('public.consignment_stock_guard(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_stock_v4(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null
     or to_regprocedure('public.get_snapshot_pre_consignment()') is null
     or to_regprocedure('public.get_snapshot_pre_inventory_cycle()') is null
     or to_regprocedure('public.classify_manager_ledger_family()') is null
     or to_regprocedure('public.manager_family_balances(uuid)') is null
     or to_regprocedure('public.operation_actor()') is null
     or to_regprocedure('public.operation_time()') is null
     or to_regprocedure('public.operation_uuid()') is null
     or to_regprocedure('public.local_day()') is null
     or to_regprocedure('public.operation_mode()') is null
     or to_regprocedure('public.forbid_mutation()') is null
     or position('operation_mode()=''rollback''' in pg_get_functiondef('public.classify_manager_ledger_family()'::regprocedure))=0
     or not exists(select 1 from pg_attribute where attrelid='public.stock_movements'::regclass and attname='loss_reason' and not attisdropped)
     or not exists(select 1 from pg_attribute where attrelid='public.stock_movements'::regclass and attname='consignment_id' and not attisdropped)
     or not exists(select 1 from pg_attribute where attrelid='public.consignments'::regclass and attname='status' and not attisdropped) then
    raise exception 'Installez les migrations 001 à 028 avant la mise à jour « approbation administrateur ».';
  end if;
end $prerequisites$;

alter table public.stock_movements add column if not exists approval_status text not null default 'approved';
alter table public.stock_movements add column if not exists decided_by uuid references public.profiles(id) on delete restrict;
alter table public.stock_movements add column if not exists decided_at timestamptz;
alter table public.stock_movements add column if not exists decision_reason text;
alter table public.consignments add column if not exists approval_status text not null default 'approved';
alter table public.consignments add column if not exists decided_by uuid references public.profiles(id) on delete restrict;
alter table public.consignments add column if not exists decided_at timestamptz;
alter table public.consignments add column if not exists decision_reason text;
-- À partir de cet instant, un enregistrement de gérant attend l'approbation.
-- Une relecture de correction d'une opération antérieure garde son statut
-- d'origine (approuvé), comme avant cette mise à jour.
alter table public.bar_settings add column if not exists approvals_since timestamptz not null default now();

do $approval_constraints$
declare constraint_v text;
begin
  alter table public.stock_movements drop constraint if exists stock_movements_approval_check;
  alter table public.stock_movements add constraint stock_movements_approval_check check(
    (type='loss' and approval_status in ('pending','approved','rejected')
       and ((approval_status='pending' and decided_by is null and decided_at is null and decision_reason is null)
         or (approval_status='approved' and decision_reason is null)
         or (approval_status='rejected' and decided_by is not null and decided_at is not null
           and length(trim(decision_reason)) between 3 and 500)))
    or (type<>'loss' and approval_status='approved' and decided_by is null
       and decided_at is null and decision_reason is null));
  alter table public.consignments drop constraint if exists consignments_approval_check;
  alter table public.consignments add constraint consignments_approval_check check(
    approval_status in ('pending','approved','rejected')
    and ((approval_status='pending' and decided_by is null and decided_at is null and decision_reason is null)
      or (approval_status='approved' and decision_reason is null)
      or (approval_status='rejected' and decided_by is not null and decided_at is not null
        and length(trim(decision_reason)) between 3 and 500)));
  -- Une consignation déjà payée peut être annulée par le rejet de
  -- l'administrateur (et seulement ainsi) : l'ancienne contrainte de statut
  -- de la migration 028 est remplacée, quelle que soit son nom.
  alter table public.consignments drop constraint if exists consignments_status_check;
  for constraint_v in
    select conname from pg_constraint
     where conrelid='public.consignments'::regclass and contype='c'
       and pg_get_constraintdef(oid) like '%cancelled_on%'
  loop
    execute format('alter table public.consignments drop constraint %I',constraint_v);
  end loop;
  alter table public.consignments add constraint consignments_status_check check(
    (status='pending' and withdrawn_on is null and withdrawn_at is null
      and withdrawn_by_employee_id is null and withdrawn_by is null
      and cancelled_on is null and cancelled_at is null and cancellation_reason is null)
    or (status='withdrawn' and withdrawn_on>=date and withdrawn_at is not null
      and withdrawn_by_employee_id is not null and withdrawn_by is not null
      and cancelled_on is null and cancelled_at is null and cancellation_reason is null)
    or (status='cancelled' and (not paid or approval_status='rejected')
      and cancelled_on>=date and cancelled_at is not null
      and length(trim(cancellation_reason)) between 3 and 500
      and withdrawn_on is null and withdrawn_at is null
      and withdrawn_by_employee_id is null and withdrawn_by is null));
end $approval_constraints$;
create index if not exists movements_loss_approval_idx
  on public.stock_movements(date) where type='loss' and approval_status='pending';
create index if not exists consignments_approval_idx
  on public.consignments(date) where status='pending' and approval_status='pending';

-- Les mouvements de stock sont immuables : seule la transition des champs
-- d'approbation d'une casse/fuite est autorisée (marquage à l'enregistrement
-- puis décision), tout le reste de la ligne doit rester identique. Le
-- contournement de relecture de correction (rollback) est conservé.
create or replace function public.forbid_mutation() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare old_v jsonb;new_v jsonb;
begin
  if public.operation_mode()='rollback' then
    if tg_op='DELETE' then return old; else return new; end if;
  end if;
  if tg_table_name='stock_movements' and tg_op='UPDATE' then
    old_v:=to_jsonb(old);new_v:=to_jsonb(new);
    if old_v->>'type'='loss'
       and (old_v-'approval_status'-'decided_by'-'decided_at'-'decision_reason')
         = (new_v-'approval_status'-'decided_by'-'decided_at'-'decision_reason')
       and (((old_v->>'approval_status')='approved' and old_v->'decided_by'='null'::jsonb
           and old_v->'decided_at'='null'::jsonb
           and (new_v->>'approval_status') in ('pending','approved'))
         or ((old_v->>'approval_status')='pending'
           and (new_v->>'approval_status') in ('approved','rejected'))) then
      return new;
    end if;
  end if;
  raise exception 'Écriture validée : modification ou suppression interdite.';
end $$;
revoke all on function public.forbid_mutation() from public,anon,authenticated;

-- Écriture inverse d'un rejet (même nature, montant opposé, reversal_of) :
-- fonction recréée en entier (corps 028 + branche écriture inverse), comme
-- 025, 026 et 028 l'ont fait avant elle.
create or replace function public.classify_manager_ledger_family() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare line_v jsonb;product_v public.products%rowtype;quantity_v bigint;amount_v bigint;
        orig_v public.manager_ledger%rowtype;
        sob_v bigint:=0;other_v bigint:=0;balance_v record;sheet_v public.daily_sheets%rowtype;
begin
  if public.operation_mode()='rollback' then return new; end if;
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
  if new.kind='inventory_adjustment' then
    if new.cash_delta<>0 or new.momo_delta<>0 or new.employee_debt<0
       or new.sobebra_delta+new.other_delta<>new.merchandise_delta then
      raise exception 'Écriture d’inventaire du comptoir invalide.';
    end if;
    select * into balance_v from public.manager_family_balances(new.manager_id);
    if balance_v.sobebra+new.sobebra_delta<0 or balance_v.other+new.other_delta<0 then
      raise exception 'Le comptage d’inventaire ne peut pas rendre le stock du comptoir négatif.';
    end if;
    return new;
  end if;
  if new.kind in ('loss','consignment') and new.merchandise_delta>0 then
    -- Écriture inverse d'un rejet par l'administrateur : même nature que
    -- l'écriture d'origine, montant exactement opposé, rattachée à elle
    -- (reversal_of unique), sans cash, Momo ni dette. Elle rend la valeur
    -- au compte du gérant ; l'écriture d'origine reste visible.
    if new.reversal_of is null or new.cash_delta<>0 or new.momo_delta<>0 or new.employee_debt<>0
       or new.sobebra_delta+new.other_delta<>new.merchandise_delta
       or (new.sobebra_delta<>0 and new.other_delta<>0) then
      raise exception 'Écriture inverse de % invalide.',case when new.kind='loss' then 'casse ou fuite' else 'consignation' end;
    end if;
    select * into orig_v from public.manager_ledger where id=new.reversal_of;
    if not found or orig_v.kind<>new.kind or orig_v.manager_id<>new.manager_id
       or orig_v.merchandise_delta<>-new.merchandise_delta
       or orig_v.sobebra_delta<>-new.sobebra_delta or orig_v.other_delta<>-new.other_delta then
      raise exception 'Écriture inverse de % invalide : elle ne correspond pas à l’écriture d’origine.',case when new.kind='loss' then 'casse ou fuite' else 'consignation' end;
    end if;
    return new;
  end if;
  if new.kind in ('loss','consignment') then
    -- Casse/fuite au comptoir et boissons consignées payées : la valeur de
    -- vente sort de la responsabilité du gérant, sans cash, sans Momo et
    -- sans dette. Une seule famille.
    if new.merchandise_delta>=0 or new.cash_delta<>0 or new.momo_delta<>0 or new.employee_debt<>0
       or new.sobebra_delta+new.other_delta<>new.merchandise_delta
       or (new.sobebra_delta<>0 and new.other_delta<>0) then
      raise exception 'Écriture de % invalide.',case when new.kind='loss' then 'casse ou fuite' else 'consignation' end;
    end if;
    select * into balance_v from public.manager_family_balances(new.manager_id);
    if balance_v.sobebra+new.sobebra_delta<0 or balance_v.other+new.other_delta<0 then
      raise exception 'La valeur % dépasse la marchandise de cette famille encore confiée à ce gérant.',
        case when new.kind='loss' then 'de la perte' else 'consignée' end;
    end if;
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
revoke all on function public.classify_manager_ledger_family() from public,anon,authenticated;

-- Inventaire physique : une casse/fuite rejetée a vu son stock restauré,
-- elle ne doit pas fausser le vendu déduit.
do $inventory_approval$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.apply_command_stock_v4(uuid,jsonb)'::regprocedure) into original;
  corrected:=original;
  if position('approval_status' in corrected)=0 then
    if position('losses_v' in corrected)=0
       or corrected !~ 'type=''loss'' and m\.recorded_at>baseline\.at' then
      raise exception 'Fonction d’inventaire inattendue : mise à jour « approbation administrateur » annulée.';
    end if;
    corrected:=regexp_replace(corrected,
      'type=''loss'' and m\.recorded_at>baseline\.at',
      'type=''loss'' and m.approval_status<>''rejected'' and m.recorded_at>baseline.at');
  end if;
  if position('m.approval_status<>''rejected''' in corrected)=0 then
    raise exception 'Fonction d’inventaire inattendue : mise à jour « approbation administrateur » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $inventory_approval$;
revoke all on function public.apply_command_stock_v4(uuid,jsonb) from public,anon,authenticated;

-- Correction dans les 5 heures : après la décision de l'administrateur, le
-- gérant ne corrige plus son enregistrement (l'administrateur le peut, la
-- décision est rejouée sur les valeurs corrigées) ; supprimer
-- l'enregistrement supprime aussi sa décision, comme pour les punitions.
do $correction_approval$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.apply_command(uuid,jsonb)'::regprocedure) into original;
  corrected:=original;
  if position('stock.loss.decide' in corrected)=0 then
    if position('punishment.propose' in corrected)=0
       or position('punishment.validate' in corrected)=0 then
      raise exception 'Fonction de correction inattendue : mise à jour « approbation administrateur » annulée.';
    end if;
    corrected:=replace(corrected,
      $old$    if actor.role='manager' and entry.command->>'type'='punishment.propose' and exists(select 1 from public.punishments where id=(entry.command#>>'{payload,id}')::uuid and status<>'proposed') then raise exception 'Cette punition a été traitée : sa correction est réservée à l’administrateur.'; end if;$old$,
      $new$    if actor.role='manager' and entry.command->>'type'='punishment.propose' and exists(select 1 from public.punishments where id=(entry.command#>>'{payload,id}')::uuid and status<>'proposed') then raise exception 'Cette punition a été traitée : sa correction est réservée à l’administrateur.'; end if;
    if actor.role='manager' and entry.command->>'type'='stock.loss' and exists(select 1 from public.stock_movements where id=(entry.command#>>'{payload,id}')::uuid and type='loss' and approval_status<>'pending' and decided_by is not null) then raise exception 'Cette casse ou fuite a déjà été traitée par l’administrateur : sa correction lui est réservée.'; end if;
    if actor.role='manager' and entry.command->>'type'='consignment.create' and exists(select 1 from public.consignments where id=(entry.command#>>'{payload,id}')::uuid and approval_status<>'pending' and decided_by is not null) then raise exception 'Cette consignation a déjà été traitée par l’administrateur : sa correction lui est réservée.'; end if;$new$);
    corrected:=regexp_replace(corrected,
      '(and command->>''type'' in \(''punishment\.validate'',''punishment\.cancel''\) and command#>''\{payload,id\}''=entry\.command#>''\{payload,id\}'';)',
      '\1'||chr(10)||
      '    if action=''operation.delete'' and entry.command->>''type'' in (''stock.loss'',''consignment.create'') then'||chr(10)||
      '      update public.operation_records set deleted=true,version=version+1 where position>entry.position and not deleted'||chr(10)||
      '        and command->>''type''=case when entry.command->>''type''=''stock.loss'' then ''stock.loss.decide'' else ''consignment.decide'' end'||chr(10)||
      '        and command#>''{payload,id}''=entry.command#>''{payload,id}'';'||chr(10)||
      '    end if;');
  end if;
  if position('stock.loss.decide' in corrected)=0
     or position('consignment.decide' in corrected)=0
     or position('déjà été traitée par l’administrateur' in corrected)=0 then
    raise exception 'Fonction de correction inattendue : mise à jour « approbation administrateur » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $correction_approval$;

-- Marquage à l'enregistrement, après le handler existant (025/028 inchangés) :
-- gérant et opération postérieure à l'activation = en attente ; administrateur
-- = approuvé d'emblée avec sa trace. Ne touche qu'une ligne fraîchement
-- insérée (défaut approuvé, sans décision) : un renvoi idempotent ou une
-- relecture de correction garde le statut rejoué, jamais écrasé.
create or replace function public.approval_mark_created(p_command jsonb) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare actor public.profiles%rowtype;since_v timestamptz;pending_v boolean;
begin
  select * into actor from public.profiles where id=public.operation_actor();
  if not found then return; end if;
  select approvals_since into since_v from public.bar_settings where id=1;
  pending_v:=actor.role='manager'
    and public.operation_time()>=coalesce(since_v,'-infinity'::timestamptz);
  if p_command->>'type'='stock.loss' then
    update public.stock_movements
       set approval_status=case when pending_v then 'pending' else 'approved' end,
           decided_by=case when pending_v then null else actor.id end,
           decided_at=case when pending_v then null else public.operation_time() end
     where id=(p_command#>>'{payload,id}')::uuid and type='loss'
       and approval_status='approved' and decided_by is null and decided_at is null;
  elsif p_command->>'type'='consignment.create' then
    update public.consignments
       set approval_status=case when pending_v then 'pending' else 'approved' end,
           decided_by=case when pending_v then null else actor.id end,
           decided_at=case when pending_v then null else public.operation_time() end
     where id=(p_command#>>'{payload,id}')::uuid and status='pending'
       and approval_status='approved' and decided_by is null and decided_at is null;
  end if;
end $$;
revoke all on function public.approval_mark_created(jsonb) from public,anon,authenticated;

-- Retrait bloqué tant que l'approbation est en attente, impossible si rejetée.
create or replace function public.approval_withdraw_guard(p_id uuid,p_command jsonb) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare cons public.consignments%rowtype;
begin
  -- Pas de contrôle d'idempotence ici : le niveau supérieur a déjà inséré
  -- l'opération. Un renvoi du même envoi est absorbé par prepare_command
  -- dans le handler, après ce garde ; une relecture de correction rejoue
  -- d'abord la décision d'approbation, donc le garde passe.
  select * into cons from public.consignments
   where id=(p_command#>>'{payload,id}')::uuid for update;
  if not found then return; end if;
  if cons.approval_status='rejected' then
    raise exception 'Cette consignation a été rejetée par l’administrateur : %. Elle ne peut pas être retirée : les bouteilles sont revenues au stock disponible du comptoir.',
      coalesce(cons.decision_reason,'motif non précisé');
  end if;
  if cons.approval_status='pending' and cons.status='pending' then
    raise exception 'Cette consignation est en attente d’approbation de l’administrateur : le retrait sera possible après son approbation.';
  end if;
end $$;
revoke all on function public.approval_withdraw_guard(uuid,jsonb) from public,anon,authenticated;

-- Handler des décisions, inséré dans le journal des corrections (5 h) :
-- corriger l'enregistrement d'origine rejoue la décision sur les valeurs
-- corrigées, avec son auteur et son heure d'origine.
do $wrap_command$
begin
  if to_regprocedure('public.apply_command_pre_approval(uuid,jsonb)') is null then
    alter function public.apply_command_pre_021(uuid,jsonb) rename to apply_command_pre_approval;
  end if;
end $wrap_command$;
create or replace function public.apply_command_pre_021(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
  if p_command->>'type' in ('stock.loss.decide','consignment.decide') then
    return public.apply_command_approval(p_id,p_command);
  end if;
  if p_command->>'type'='consignment.withdraw' then
    perform public.approval_withdraw_guard(p_id,p_command);
  end if;
  result:=public.apply_command_pre_approval(p_id,p_command);
  if p_command->>'type' in ('stock.loss','consignment.create') then
    perform public.approval_mark_created(p_command);
  end if;
  return result;
end $$;
create or replace function public.apply_command_approval(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  p jsonb:=p_command->'payload';action text:=p_command->>'type';
  actor public.profiles%rowtype;prod public.products%rowtype;
  mov public.stock_movements%rowtype;cons public.consignments%rowtype;
  orig public.manager_ledger%rowtype;
  decision_v text;reason_v text;qty bigint;
begin
  if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
  select * into strict actor from public.profiles where id=public.operation_actor();
  decision_v:=p->>'decision';reason_v:=trim(coalesce(p->>'reason',''));
  if decision_v not in ('approved','rejected') then
    raise exception 'Choisissez : approuver ou rejeter.';
  end if;
  if decision_v='rejected' and length(reason_v) not between 3 and 500 then
    raise exception 'Indiquez le motif du rejet (3 à 500 caractères) : le gérant doit comprendre ce qui n’a pas été constaté.';
  end if;
  if action='stock.loss.decide' then
    if actor.role<>'admin' then
      raise exception 'Seul l’administrateur peut approuver ou rejeter une casse ou une fuite, après constatation.';
    end if;
    select * into mov from public.stock_movements
     where id=(p->>'id')::uuid and type='loss' for update;
    if not found then raise exception 'Casse ou fuite introuvable.'; end if;
    if mov.approval_status<>'pending' then
      raise exception '%',case when mov.approval_status='rejected'
        then 'Cette casse ou fuite a déjà été rejetée par l’administrateur.'
        else 'Cette casse ou fuite est déjà approuvée : aucune décision n’est en attente.' end;
    end if;
    select * into prod from public.products where id=mov.product_id for update;
    qty:=-mov.quantity;
    if decision_v='approved' then
      update public.stock_movements set approval_status='approved',
        decided_by=actor.id,decided_at=public.operation_time(),decision_reason=null
       where id=mov.id;
      return public.finish_command(p_id,p_command);
    end if;
    -- Rejet : stock restauré à la source, écriture inverse si comptoir.
    if mov.loss_source='counter' and mov.manager_id is not null and mov.sale_amount>0 then
      select * into orig from public.manager_ledger
       where kind='loss' and manager_id=mov.manager_id and date=mov.date
         and merchandise_delta=-mov.sale_amount and reversal_of is null
         and not exists(select 1 from public.manager_ledger r where r.reversal_of=manager_ledger.id)
         and lines @> jsonb_build_array(jsonb_build_object('productId',mov.product_id::text,'quantity',qty))
       order by created_at desc,id desc limit 1 for update;
      if not found then
        raise exception 'Écriture du compte du gérant introuvable : vérifiez le compte avant de rejeter.';
      end if;
      insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,sobebra_delta,
        other_delta,cash_delta,momo_delta,employee_debt,note,lines,reversal_of,created_by)
      values(public.operation_uuid(),mov.manager_id,mov.date,'loss',mov.sale_amount,
        -orig.sobebra_delta,-orig.other_delta,0,0,0,
        'Casse ou fuite rejetée par l’administrateur, valeur rendue au compte du gérant · '||reason_v,
        orig.lines,orig.id,actor.id);
    end if;
    update public.products set stock=stock+qty,
      reserve_stock=case when mov.loss_source='reserve' and reserve_stock is not null
        then reserve_stock+qty else reserve_stock end
     where id=prod.id;
    update public.stock_movements set approval_status='rejected',
      decided_by=actor.id,decided_at=public.operation_time(),decision_reason=reason_v
     where id=mov.id;
    return public.finish_command(p_id,p_command);
  end if;
  -- consignment.decide
  if actor.role<>'admin' then
    raise exception 'Seul l’administrateur peut approuver ou rejeter une consignation, après constatation.';
  end if;
  select * into cons from public.consignments where id=(p->>'id')::uuid for update;
  if not found then raise exception 'Consignation introuvable.'; end if;
  if cons.approval_status<>'pending' then
    raise exception '%',case when cons.approval_status='rejected'
      then 'Cette consignation a déjà été rejetée par l’administrateur.'
      else 'Cette consignation est déjà approuvée : aucune décision n’est en attente.' end;
  end if;
  select * into prod from public.products where id=cons.product_id for update;
  if decision_v='approved' then
    if cons.status<>'pending' then
      raise exception 'Cette consignation a déjà été annulée : il n’y a plus rien à approuver.';
    end if;
    update public.consignments set approval_status='approved',
      decided_by=actor.id,decided_at=public.operation_time(),decision_reason=null
     where id=cons.id;
    return public.finish_command(p_id,p_command);
  end if;
  if cons.status='withdrawn' then
    raise exception 'Ces boissons ont déjà été retirées le % par l’intéressé, servie par %. Le rejet n’est plus possible.',
      to_char(cons.withdrawn_on,'DD/MM/YYYY'),
      coalesce((select name from public.employees where id=cons.withdrawn_by_employee_id),'la serveuse du retrait');
  end if;
  if cons.status<>'pending' then
    raise exception 'Cette consignation a déjà été annulée : il n’y a plus rien à rejeter.';
  end if;
  if cons.paid then
    if exists(select 1 from public.manager_daily_points
       where manager_id=cons.manager_id and date=cons.date) then
      raise exception 'Le point du jour où cet argent a été encaissé est déjà validé : corrigez d’abord ce point, puis rejetez la consignation. Sinon, laissez-la approuvée et le client retirera ses boissons.';
    end if;
    if cons.amount>0 then
      select * into orig from public.manager_ledger
       where kind='consignment' and manager_id=cons.manager_id and date=cons.date
         and merchandise_delta=-cons.amount and reversal_of is null
         and not exists(select 1 from public.manager_ledger r where r.reversal_of=manager_ledger.id)
         and lines @> jsonb_build_array(jsonb_build_object('productId',cons.product_id::text,'quantity',cons.quantity))
       order by created_at desc,id desc limit 1 for update;
      if not found then
        raise exception 'Écriture du compte du gérant introuvable : vérifiez le compte avant de rejeter.';
      end if;
      insert into public.manager_ledger(id,manager_id,date,kind,merchandise_delta,sobebra_delta,
        other_delta,cash_delta,momo_delta,employee_debt,note,lines,reversal_of,created_by)
      values(public.operation_uuid(),cons.manager_id,cons.date,'consignment',cons.amount,
        -orig.sobebra_delta,-orig.other_delta,0,0,0,
        'Consignation rejetée par l’administrateur, valeur rendue au compte du gérant · '
          ||cons.client_name||' · '||reason_v,
        orig.lines,orig.id,actor.id);
    end if;
  end if;
  update public.consignments set status='cancelled',cancelled_on=public.local_day(),
    cancelled_at=public.operation_time(),cancellation_reason=reason_v,
    approval_status='rejected',decided_by=actor.id,
    decided_at=public.operation_time(),decision_reason=reason_v
   where id=cons.id;
  return public.finish_command(p_id,p_command);
end $$;

create or replace function public.operation_label(action text) returns text language sql immutable set search_path=public,pg_temp as $$
  select case action when 'day.employee' then 'point individuel' when 'attendance.record' then 'présence'
    when 'day.finalize' then 'point de la journée' when 'day.close' then 'point de la journée' when 'day.products' then 'rapport produits'
    when 'sheet.issue' then 'prise de produits' when 'sheet.create' then 'fiche journalière'
    when 'manager.entrust' then 'marchandise confiée' when 'manager.allocate' then 'répartition du stock' when 'manager.deposit' then 'dépôt au promoteur' when 'manager.inventory' then 'inventaire en valeur'
    when 'stock.supply' then 'livraison' when 'stock.loss' then 'casse ou fuite' when 'inventory.record' then 'inventaire physique' when 'debt.create' then 'dette ou avance' when 'debt.settle' then 'remboursement'
    when 'consignment.create' then 'boissons consignées' when 'consignment.withdraw' then 'retrait de boissons consignées' when 'consignment.cancel' then 'annulation de consignation'
    when 'stock.loss.decide' then 'approbation d’une casse ou fuite' when 'consignment.decide' then 'approbation d’une consignation'
    when 'payroll.close' then 'validation de paie' when 'payroll.payment' then 'versement de salaire' when 'payroll.correct' then 'correction de paie'
    when 'punishment.validate' then 'validation de punition' when 'punishment.cancel' then 'annulation de punition' when 'absence.create' then 'absence' else 'saisie ultérieure' end
$$;

-- Champs d'approbation des casses/fuites fondus dans l'enrichissement des
-- mouvements existant (pas de seconde ré-agrégation).
do $snapshot_fields$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.get_snapshot_pre_inventory_cycle()'::regprocedure) into original;
  corrected:=original;
  if position('approvalStatus' in corrected)=0 then
    corrected:=replace(corrected,$old$'consignmentId',m.consignment_id,$old$,
      $new$'consignmentId',m.consignment_id,'approvalStatus',m.approval_status,'decidedBy',case when is_admin or m.created_by=actor_v or m.manager_id=actor_v then m.decided_by end,'decidedAt',m.decided_at,'decisionReason',m.decision_reason,$new$);
  end if;
  if position('approvalStatus' in corrected)=0 then
    raise exception 'Fonction d’affichage inattendue : mise à jour « approbation administrateur » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $snapshot_fields$;
revoke all on function public.get_snapshot_pre_inventory_cycle() from public,anon,authenticated;

do $wrap_snapshot$
begin
  if to_regprocedure('public.get_snapshot_pre_approval()') is null then
    alter function public.get_snapshot() rename to get_snapshot_pre_approval;
  end if;
end $wrap_snapshot$;
create or replace function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
  result:=public.get_snapshot_pre_approval();
  result:=jsonb_set(result,'{data,approvalVersion}','1'::jsonb);
  result:=jsonb_set(result,'{data,consignments}',coalesce((
    select jsonb_agg(item||jsonb_build_object(
      'approvalStatus',c.approval_status,'decidedBy',c.decided_by,
      'decidedAt',c.decided_at,'decisionReason',c.decision_reason)
      order by position)
    from jsonb_array_elements(result#>'{data,consignments}') with ordinality as items(item,position)
    join public.consignments c on c.id=(item->>'id')::uuid),'[]'::jsonb));
  return result;
end $$;

-- Bulletin de paie : les présences figées ne gardent que la date et la
-- situation (la serveuse est déjà dans le bulletin). Les identifiants
-- répétés alourdissaient chaque bulletin et ses journaux sans rien apporter
-- à la fiche imprimée ; le domaine local applique la même forme.
do $payslip_attendance_slim$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.make_payslip(uuid,text)'::regprocedure) into original;
  corrected:=replace(original,$old$'id',a.id,'employeeId',a.employee_id,$old$,'');
  corrected:=replace(corrected,$old$,'createdAt',a.created_at$old$,'');
  if position($old$'attendance'$old$ in corrected)=0
     or position($old$'employeeId',a.employee_id$old$ in corrected)>0 then
    raise exception 'Fonction de bulletin inattendue : mise à jour « approbation administrateur » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $payslip_attendance_slim$;
revoke all on function public.make_payslip(uuid,text) from public,anon,authenticated;

revoke all on function public.apply_command_pre_021(uuid,jsonb),
  public.apply_command_pre_approval(uuid,jsonb),public.apply_command_approval(uuid,jsonb),
  public.approval_mark_created(jsonb),public.approval_withdraw_guard(uuid,jsonb),
  public.get_snapshot_pre_approval(),public.operation_label(text),
  public.classify_manager_ledger_family()
  from public,anon,authenticated;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot(),
  public.admin_reset_data(text) to authenticated;
notify pgrst,'reload schema';
$migration_0029$;
    raise notice '202612290029_approvals.sql : installee.';
  end if;
end $etape_0029$;

-- 202612300030_permanent_deletion.sql
do $etape_0030$
declare installed boolean[] := array[
    to_regclass('public.deletion_log') is not null,
    to_regprocedure('public.apply_command_deletion(uuid,jsonb)') is not null
  ];
begin
  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '202612300030_permanent_deletion.sql : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour 202612300030_permanent_deletion.sql. Transaction annulee : verifier le schema avant de reprendre.';
  else
    execute $migration_0030$
-- Suppression définitive, par l'administrateur uniquement, d'une serveuse
-- ou d'un compte (gérant ou autre) : l'identité disparaît pour toujours
-- (nom, contact, parrain effacés, accès coupé immédiatement), les ventes,
-- points, dettes et rapports passés sont conservés sans nom pour rester
-- justes. Chaque suppression est journalisée (qui, quand, motif).
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regclass('public.employees') is null
     or to_regclass('public.profiles') is null
     or to_regprocedure('public.apply_command(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_021(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null
     or to_regprocedure('public.prepare_command(uuid,jsonb)') is null
     or to_regprocedure('public.finish_command(uuid,jsonb)') is null
     or to_regprocedure('public.operation_actor()') is null
     or to_regprocedure('public.operation_time()') is null
     or to_regprocedure('public.local_day()') is null then
    raise exception 'Installez les migrations 001 à 029 avant la mise à jour « suppression définitive ».';
  end if;
end $prerequisites$;

create table if not exists public.deletion_log (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('employee','profile')),
  target_id uuid not null,
  target_name text not null,
  reason text not null check (length(reason) between 3 and 500),
  deleted_by uuid not null references public.profiles(id) on delete restrict,
  deleted_at timestamptz not null default now()
);
alter table public.deletion_log enable row level security;
revoke all on public.deletion_log from public,anon,authenticated;

create or replace function public.apply_command_deletion(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  p jsonb:=p_command->'payload';action text:=p_command->>'type';
  actor public.profiles%rowtype;emp public.employees%rowtype;target public.profiles%rowtype;
  reason_v text;
begin
  if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
  select * into strict actor from public.profiles where id=public.operation_actor();
  if actor.role<>'admin' then
    raise exception 'Seul l’administrateur peut supprimer définitivement une serveuse ou un compte.';
  end if;
  reason_v:=trim(coalesce(p->>'reason',''));
  if length(reason_v) not between 3 and 500 then
    raise exception 'Indiquez le motif de la suppression (3 à 500 caractères).';
  end if;
  if action='employee.delete' then
    select * into emp from public.employees where id=(p->>'id')::uuid for update;
    if not found then raise exception 'Serveuse introuvable.'; end if;
    if emp.name='Serveuse supprimée' then raise exception 'Cette serveuse est déjà supprimée.'; end if;
    insert into public.deletion_log(kind,target_id,target_name,reason,deleted_by,deleted_at)
      values('employee',emp.id,emp.name,reason_v,actor.id,public.operation_time());
    update public.employees
       set name='Serveuse supprimée',phone='',sponsor='',
           status='departed',
           departed_on=coalesce(departed_on,greatest(hired_on,public.local_day())),
           departure_reason=reason_v,
           release_status='approved',release_reason=reason_v,
           release_decided_by=actor.id,release_decided_at=public.operation_time(),
           release_rejection_reason=null
     where id=emp.id;
    return public.finish_command(p_id,p_command);
  end if;
  -- profile.delete
  select * into target from public.profiles where id=(p->>'id')::uuid for update;
  if not found then raise exception 'Compte introuvable.'; end if;
  if target.id=actor.id then raise exception 'Vous ne pouvez pas supprimer votre propre compte.'; end if;
  if target.name='Compte supprimé' and target.role='pending' then
    raise exception 'Ce compte est déjà supprimé.';
  end if;
  if target.role='admin' and not exists(
       select 1 from public.profiles where role='admin' and id<>target.id) then
    raise exception 'Il doit rester au moins un administrateur : ce compte ne peut pas être supprimé.';
  end if;
  insert into public.deletion_log(kind,target_id,target_name,reason,deleted_by,deleted_at)
    values('profile',target.id,target.name,reason_v,actor.id,public.operation_time());
  update public.profiles set name='Compte supprimé',role='pending' where id=target.id;
  return public.finish_command(p_id,p_command);
end $$;
revoke all on function public.apply_command_deletion(uuid,jsonb) from public,anon,authenticated;

-- Branchement sans couche supplémentaire : on insère le contrôle dans la
-- fonction d'aiguillage existante, pour ne pas allonger la chaîne d'appels.
do $wrap_command$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.apply_command_pre_021(uuid,jsonb)'::regprocedure) into original;
  corrected:=original;
  if position('employee.delete' in corrected)=0 then
    if position('apply_command_pre_approval' in corrected)=0 then
      raise exception 'Fonction d’aiguillage inattendue : mise à jour « suppression définitive » annulée.';
    end if;
    corrected:=replace(corrected,
      'begin',
      'begin'||chr(10)||
      '  if p_command->>''type'' in (''employee.delete'',''profile.delete'') then'||chr(10)||
      '    return public.apply_command_deletion(p_id,p_command);'||chr(10)||
      '  end if;');
  end if;
  if position('apply_command_deletion' in corrected)=0 then
    raise exception 'Fonction d’aiguillage inattendue : mise à jour « suppression définitive » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $wrap_command$;
revoke all on function public.apply_command_pre_021(uuid,jsonb)
  from public,anon,authenticated;

do $wrap_snapshot$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.get_snapshot()'::regprocedure) into original;
  corrected:=original;
  if position('deletionVersion' in corrected)=0 then
    if position('approvalVersion' in corrected)=0 then
      raise exception 'Fonction d’affichage inattendue : mise à jour « suppression définitive » annulée.';
    end if;
    corrected:=replace(corrected,
      'return result;',
      'result:=jsonb_set(result,''{data,deletionVersion}'',''1''::jsonb);'||chr(10)||'  return result;');
  end if;
  if position('deletionVersion' in corrected)=0 then
    raise exception 'Fonction d’affichage inattendue : mise à jour « suppression définitive » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $wrap_snapshot$;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot(),
  public.admin_reset_data(text) to authenticated;
notify pgrst,'reload schema';
$migration_0030$;
    raise notice '202612300030_permanent_deletion.sql : installee.';
  end if;
end $etape_0030$;

-- Controles de permissions avant validation definitive.
do $verification$
declare target text;
begin
  foreach target in array array['manager_ledger','manager_inventories','legacy_product_units','legacy_movement_units','stock_receipts','inventory_sessions','inventory_lines','inventory_baselines','punishments','unpaid_absences','pay_periods','pay_reservations','pay_adjustments','pay_adjustment_allocations','salary_payments','payslips','pay_corrections','stock_reversals','attendance_records','manager_daily_points','debt_recoveries','consignments','operation_records','operation_changes','operation_revisions','operation_runtime','operation_documents'] loop
    if not coalesce((select relrowsecurity from pg_class where oid=to_regclass('public.' || target)), false)
       or has_table_privilege('anon', to_regclass('public.' || target), 'INSERT,UPDATE,DELETE,TRUNCATE')
       or has_table_privilege('authenticated', to_regclass('public.' || target), 'INSERT,UPDATE,DELETE,TRUNCATE') then
      raise exception 'Protection RLS ou permissions invalides pour %. Livraison annulee.', target;
    end if;
  end loop;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and (p.proname like 'apply_command_%' or p.proname like 'get_snapshot_%'
      or p.proname in ('prepare_command','finish_command','make_payslip','settle_pay_reservations','pay_period_json','effective_pay_net','next_pay_month'))
      and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))
  ) then
    raise exception 'Une fonction interne est accessible directement. Livraison annulee.';
  end if;
end $verification$;

notify pgrst, 'reload schema';
commit;

-- Ces controles utilisent uniquement des fonctions de calcul : aucune donnee fictive.
select
    'Livraison SQL 006 a 030 terminee' as resultat,
   not exists(select 1 from information_schema.columns where table_schema='public' and table_name='bar_settings' and column_name='closing_time') as heure_cloture_supprimee_ok,
   public.priced_amount(3, 1000, 3) = 1000 as lot_trois_ok,
   public.priced_amount(6, 1000, 3) = 2000 as lot_six_ok,
  public.bottles(10, 2, 24) = 242 as conversion_242_ok,
  public.stock_parts(242, 24) = '{"cases":10,"bottles":2}'::jsonb as decomposition_casiers_ok,
  public.bottles(0, 7, 24) = 7 as bouteilles_seules_ok,
  public.inventory_sold(240, 48, 200) = 88 as inventaire_88_ok,
  public.inventory_sold(240, 48, 3, 200) = 85 as inventaire_casses_ok,
  to_regclass('public.consignments') is not null as consignations_ok,
  exists(select 1 from information_schema.columns where table_schema='public' and table_name='consignments' and column_name='approval_status') as approbations_ok,
  public.stock_value(100, 1000) = 100000 as voddy_100000_ok,
  public.product_gain(120, 600, 800) = 24000 as gain_24000_ok,
  date '2026-01-31' + 5 = date '2026-02-05' as echeance_5_fevrier_ok,
  public.period_salary(30000, date '2026-01-01', date '2026-01-31', true, 0) = 30000 as mois_complet_ok,
  (public.payroll_net(30000, 0, 7000, 50, 0)->>'net')::bigint = 23000 as net_23000_ok;
