begin;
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
notify pgrst,'reload schema';commit;
