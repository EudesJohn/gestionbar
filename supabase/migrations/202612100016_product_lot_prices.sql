-- Price a bottle or any lot without storing a rounded fractional unit price.
-- Existing prices and immutable history retain a price quantity of one.
begin;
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
commit;
