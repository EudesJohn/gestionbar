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
begin;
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
commit;
