-- Suppression définitive, par l'administrateur uniquement, d'une serveuse
-- ou d'un compte (gérant ou autre) : l'identité disparaît pour toujours
-- (nom, contact, parrain effacés, accès coupé immédiatement), les ventes,
-- points, dettes et rapports passés sont conservés sans nom pour rester
-- justes. Chaque suppression est journalisée (qui, quand, motif).
begin;
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

do $prerequisites$
begin
  if to_regclass('public.employees') is null
     or to_regclass('public.profiles') is null
     or to_regprocedure('public.apply_command(uuid,jsonb)') is null
     or to_regprocedure('public.apply_command_pre_021(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null
     or to_regprocedure('public.prepare_command(uuid,jsonb)') is null
     or to_regprocedure('public.finish_command(uuid,jsonb)') is null
     or to_regprocedure('public.operation_actor()') is null
     or to_regprocedure('public.operation_time()') is null
     or to_regprocedure('public.local_day()') is null then
    raise exception 'Installez les migrations 001 à 029 avant la mise à jour « suppression définitive ».';
  end if;
end $prerequisites$;

create table if not exists public.deletion_log (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('employee','profile')),
  target_id uuid not null,
  target_name text not null,
  reason text not null check (length(reason) between 3 and 500),
  deleted_by uuid not null references public.profiles(id) on delete restrict,
  deleted_at timestamptz not null default now()
);
alter table public.deletion_log enable row level security;
revoke all on public.deletion_log from public,anon,authenticated;

create or replace function public.apply_command_deletion(p_id uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  p jsonb:=p_command->'payload';action text:=p_command->>'type';
  actor public.profiles%rowtype;emp public.employees%rowtype;target public.profiles%rowtype;
  reason_v text;
begin
  if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true); end if;
  select * into strict actor from public.profiles where id=public.operation_actor();
  if actor.role<>'admin' then
    raise exception 'Seul l’administrateur peut supprimer définitivement une serveuse ou un compte.';
  end if;
  reason_v:=trim(coalesce(p->>'reason',''));
  if length(reason_v) not between 3 and 500 then
    raise exception 'Indiquez le motif de la suppression (3 à 500 caractères).';
  end if;
  if action='employee.delete' then
    select * into emp from public.employees where id=(p->>'id')::uuid for update;
    if not found then raise exception 'Serveuse introuvable.'; end if;
    if emp.name='Serveuse supprimée' then raise exception 'Cette serveuse est déjà supprimée.'; end if;
    insert into public.deletion_log(kind,target_id,target_name,reason,deleted_by,deleted_at)
      values('employee',emp.id,emp.name,reason_v,actor.id,public.operation_time());
    update public.employees
       set name='Serveuse supprimée',phone='',sponsor='',
           status='departed',
           departed_on=coalesce(departed_on,greatest(hired_on,public.local_day())),
           departure_reason=reason_v,
           release_status='approved',release_reason=reason_v,
           release_decided_by=actor.id,release_decided_at=public.operation_time(),
           release_rejection_reason=null
     where id=emp.id;
    return public.finish_command(p_id,p_command);
  end if;
  -- profile.delete
  select * into target from public.profiles where id=(p->>'id')::uuid for update;
  if not found then raise exception 'Compte introuvable.'; end if;
  if target.id=actor.id then raise exception 'Vous ne pouvez pas supprimer votre propre compte.'; end if;
  if target.name='Compte supprimé' and target.role='pending' then
    raise exception 'Ce compte est déjà supprimé.';
  end if;
  if target.role='admin' and not exists(
       select 1 from public.profiles where role='admin' and id<>target.id) then
    raise exception 'Il doit rester au moins un administrateur : ce compte ne peut pas être supprimé.';
  end if;
  insert into public.deletion_log(kind,target_id,target_name,reason,deleted_by,deleted_at)
    values('profile',target.id,target.name,reason_v,actor.id,public.operation_time());
  update public.profiles set name='Compte supprimé',role='pending' where id=target.id;
  return public.finish_command(p_id,p_command);
end $$;
revoke all on function public.apply_command_deletion(uuid,jsonb) from public,anon,authenticated;

-- Branchement sans couche supplémentaire : on insère le contrôle dans la
-- fonction d'aiguillage existante, pour ne pas allonger la chaîne d'appels.
do $wrap_command$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.apply_command_pre_021(uuid,jsonb)'::regprocedure) into original;
  corrected:=original;
  if position('employee.delete' in corrected)=0 then
    if position('apply_command_pre_approval' in corrected)=0 then
      raise exception 'Fonction d’aiguillage inattendue : mise à jour « suppression définitive » annulée.';
    end if;
    corrected:=replace(corrected,
      'begin',
      'begin'||chr(10)||
      '  if p_command->>''type'' in (''employee.delete'',''profile.delete'') then'||chr(10)||
      '    return public.apply_command_deletion(p_id,p_command);'||chr(10)||
      '  end if;');
  end if;
  if position('apply_command_deletion' in corrected)=0 then
    raise exception 'Fonction d’aiguillage inattendue : mise à jour « suppression définitive » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $wrap_command$;
revoke all on function public.apply_command_pre_021(uuid,jsonb)
  from public,anon,authenticated;

do $wrap_snapshot$
declare original text;corrected text;
begin
  select pg_get_functiondef('public.get_snapshot()'::regprocedure) into original;
  corrected:=original;
  if position('deletionVersion' in corrected)=0 then
    if position('approvalVersion' in corrected)=0 then
      raise exception 'Fonction d’affichage inattendue : mise à jour « suppression définitive » annulée.';
    end if;
    corrected:=replace(corrected,
      'return result;',
      'result:=jsonb_set(result,''{data,deletionVersion}'',''1''::jsonb);'||chr(10)||'  return result;');
  end if;
  if position('deletionVersion' in corrected)=0 then
    raise exception 'Fonction d’affichage inattendue : mise à jour « suppression définitive » annulée.';
  end if;
  if corrected is distinct from original then execute corrected; end if;
end $wrap_snapshot$;
revoke all on function public.get_snapshot() from public,anon;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot(),
  public.admin_reset_data(text) to authenticated;
notify pgrst,'reload schema';
commit;
