begin;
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
commit;
