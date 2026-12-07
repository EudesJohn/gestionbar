begin;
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
commit;
