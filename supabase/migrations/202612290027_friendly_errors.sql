-- Restaure le contournement « rollback » du journal des corrections sur
-- classify_manager_ledger_family, perdu lors de sa redéfinition en 025/026 :
-- pendant l'annulation journalisée d'une opération, le trigger ne doit pas
-- reclasser les écritures restaurées. Aucune donnée n'est modifiée.
begin;
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regprocedure('public.classify_manager_ledger_family()') is null
     or to_regprocedure('public.operation_mode()') is null
     or to_regprocedure('public.apply_command_pre_loss(uuid,jsonb)') is null then
    raise exception 'Installez les migrations 001 à 026 avant cette mise à jour.';
  end if;
end $prerequisites$;

do $classify_rollback$
declare definition text;
begin
  select pg_get_functiondef('public.classify_manager_ledger_family()'::regprocedure) into definition;
  if position('operation_mode()=''rollback''' in definition)=0 then
    definition:=regexp_replace(definition,'\mbegin\M',
      'begin if public.operation_mode()=''rollback'' then return new; end if;','i');
    execute definition;
  end if;
end $classify_rollback$;

revoke all on function public.classify_manager_ledger_family() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
