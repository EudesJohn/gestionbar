-- Casses et fuites : déclaration indépendante dans le point de la journée.
-- Ni la serveuse ni le gérant ne sont débités. Le stock baisse à la source
-- déclarée : réserve (administrateur) ou comptoir (compte du gérant, dont la
-- responsabilité en valeur de vente diminue, sans cash, Momo ni dette).
begin;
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
commit;
