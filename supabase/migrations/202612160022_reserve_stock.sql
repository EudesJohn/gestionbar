-- Keep the physical total, and track the part still available in the reserve.
begin;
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
commit;
