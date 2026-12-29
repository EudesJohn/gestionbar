-- Cycle d'inventaire du comptoir : théorique Sobebra / autres produits,
-- comptage validé par l'administrateur, manquant nouveau imputé au gérant.
-- Le théorique est déjà net des ventes des points validés (cash, Momo,
-- manquants quotidiens et dettes serveuses déjà enregistrés) et des
-- casses/fuites déclarées : aucun double débit. La réserve du promoteur
-- n'est jamais imputée. Le compté devient le nouveau stock témoin.
begin;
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
commit;
