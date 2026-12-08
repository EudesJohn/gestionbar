-- New sheets belong to the authenticated person, including an administrator
-- operating their own counter. Old queued requests and saved history retain
-- their original account assignment and receipt identity.
begin;
set local lock_timeout = '15s';
select pg_advisory_xact_lock(763412001);

do $connected_manager$
declare original text;corrected text;
begin
  if to_regprocedure('public.priced_amount(bigint,bigint,integer)') is null then
    raise exception 'Installez la migration 016 avant la mise a jour du gerant connecte.';
  end if;
  select pg_get_functiondef('public.apply_command_v3(uuid,jsonb)'::regprocedure) into original;
  corrected:=replace(original,
    'mid:=case when actor.role=''manager'' then actor.id else (p->>''managerId'')::uuid end;',
    'mid:=case when p->>''managerAssignment''=''connected'' or actor.role=''manager'' then actor.id else (p->>''managerId'')::uuid end;');
  -- Let the administrator fund, reconcile and deposit from their own account.
  corrected:=replace(corrected,'where id=mid and role=''manager''',
    'where id=mid and (role=''manager'' or (id=actor.id and role=''admin''))');
  if position('p->>''managerAssignment''=''connected''' in corrected)=0 then
    raise exception 'Fonction de fiche inattendue : rattachement automatique non installe.';
  end if;
  if corrected is distinct from original then execute corrected; end if;

  select pg_get_functiondef('public.apply_command_stock_v4(uuid,jsonb)'::regprocedure) into original;
  corrected:=replace(original,'where id=mid and role=''manager''',
    'where id=mid and (role=''manager'' or (id=actor.id and role=''admin''))');
  if corrected is distinct from original then execute corrected; end if;

  select pg_get_functiondef('public.get_snapshot_stock_v4()'::regprocedure) into original;
  corrected:=replace(original,
    'result:=jsonb_set(result,''{data,pricingVersion}'',''1'');',
    'result:=jsonb_set(result,''{data,pricingVersion}'',''1'');result:=jsonb_set(result,''{data,connectedManagerVersion}'',''1'');');
  if position('connectedManagerVersion' in corrected)=0 then raise exception 'Fonction de lecture inattendue.'; end if;
  if position('connectedManagerVersion' in original)=0 then execute corrected; end if;
end $connected_manager$;

revoke all on function public.apply_command_v3(uuid,jsonb),public.apply_command_stock_v4(uuid,jsonb),public.get_snapshot_stock_v4() from public,anon,authenticated;
notify pgrst,'reload schema';
select 'Mise a jour SQL 017 gerant connecte terminee' as resultat;
commit;
