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
begin;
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
commit;
