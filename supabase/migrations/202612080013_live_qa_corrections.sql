-- Correct the production sheet reversal and preserve the prices of future custody entries.
-- Existing sheets, debts, ledger entries and audit records are never rewritten.
begin;
set local lock_timeout = '15s';
select pg_advisory_xact_lock(763412001);

do $corrections$
declare original text; corrected text;
begin
  if to_regprocedure('public.apply_command_stock_v4(uuid,jsonb)') is null
     or to_regclass('public.stock_reversals') is null then
    raise exception 'Installez les migrations 001 a 012 avant le correctif 013.';
  end if;
  select pg_get_functiondef('public.apply_command_stock_v4(uuid,jsonb)'::regprocedure) into original;
  corrected := replace(original,
    'from public.debts where sheet_id=sheet.id and balance<>amount',
    'from public.debts d where d.sheet_id=sheet.id and d.balance<>d.amount');
  corrected := replace(corrected,
    'select id,balance,public.local_day(),''reversal'',reason_v from public.debts where sheet_id=sheet.id and balance>0',
    'select d.id,d.balance,public.local_day(),''reversal'',reason_v from public.debts d where d.sheet_id=sheet.id and d.balance>0');
  corrected := replace(corrected,
    'jsonb_build_object(''productId'',prod.id,''quantity'',quantity,''price'',prod.price,''stockUnit'',''bottle'')',
    'jsonb_build_object(''productId'',prod.id,''quantity'',quantity,''price'',prod.price,''stockUnit'',''bottle'',''pack'',prod.pack,''casePrice'',prod.case_price,''amount'',amount)');
  if position('d.balance<>d.amount' in corrected)=0
     or position('select d.id,d.balance,public.local_day()' in corrected)=0
     or position('''pack'',prod.pack,''casePrice'',prod.case_price,''amount'',amount' in corrected)=0 then
    raise exception 'Fonction stock inattendue : aucun correctif partiel ne sera applique.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $corrections$;

revoke all on function public.apply_command_stock_v4(uuid,jsonb) from public,anon,authenticated;
notify pgrst,'reload schema';
select 'Correctif SQL 013 termine' as resultat;
commit;
