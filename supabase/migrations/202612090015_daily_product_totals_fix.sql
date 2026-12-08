-- Fix daily closure validation after migration 014 and keep purchase costs admin-only.
begin;
set local lock_timeout = '15s';
select pg_advisory_xact_lock(763412001);

do $daily_totals_fix$
declare original text; corrected text;
begin
  if to_regprocedure('public.prepare_daily_product_totals(date,jsonb)') is null then
    raise exception 'Installez la migration 014 avant ce correctif.';
  end if;
  select pg_get_functiondef('public.prepare_daily_product_totals(date,jsonb)'::regprocedure) into original;
  corrected := replace(original,
    'from jsonb_array_elements(p_lines) item where item->>''productId''=l.product_id::text',
    'from jsonb_array_elements(p_lines) as entered(value) where entered.value->>''productId''=l.product_id::text');
  if position('as entered(value) where entered.value->>''productId''=l.product_id::text' in corrected)=0 then
    raise exception 'Fonction de rapport inattendue : aucun correctif partiel applique.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $daily_totals_fix$;
revoke all on function public.prepare_daily_product_totals(date,jsonb) from public,anon,authenticated;

create or replace function public.get_snapshot() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb; item jsonb; totals jsonb; rows jsonb:='[]'::jsonb;
begin
  result:=public.get_snapshot_before_014();
  for item in select value from jsonb_array_elements(result#>'{data,closures}') loop
    select product_totals into totals from public.day_closures where id=(item->>'id')::uuid;
    if result#>>'{profile,role}' is distinct from 'admin' then
      select coalesce(jsonb_agg(line.value||jsonb_build_object('cost',0,'costAmount',0)),'[]'::jsonb)
        into totals from jsonb_array_elements(coalesce(totals,'[]'::jsonb)) as line(value);
    end if;
    rows:=rows||jsonb_build_array(item||jsonb_build_object('productTotals',coalesce(totals,'[]'::jsonb)));
  end loop;
  result:=jsonb_set(result,'{data,closures}',rows);
  result:=jsonb_set(result,'{data,dailyProductReportVersion}','1'::jsonb);
  return result;
end $$;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.get_snapshot() to authenticated;
notify pgrst,'reload schema';
commit;
