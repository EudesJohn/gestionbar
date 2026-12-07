-- V4: physical stock for the whole bar, expressed in bottles / individual items.
-- Custody remains a financial transfer; it is never counted as a physical sale.
begin;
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
commit;
