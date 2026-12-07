-- Temporarily disable mandatory TOTP/AAL2 enforcement.
-- Password authentication, role checks, session expiry, inactivity timeout,
-- revocation and audit logging remain active. Existing TOTP factors are kept
-- configured in Supabase Auth and are not deleted.
begin;
select pg_advisory_xact_lock(763412001);

create or replace function public.require_secure_session(p_touch boolean default false) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  claims jsonb := auth.jwt(); subject uuid := auth.uid(); sid uuid;
  auth_created timestamptz; deadline timestamptz; current_session public.security_sessions%rowtype;
begin
  if subject is null or not exists(select 1 from public.profiles where id=subject and role in ('admin','manager')) then
    raise exception using errcode='42501',message='Votre compte attend l’attribution d’un rôle par l’administrateur.';
  end if;
  begin sid := (claims->>'session_id')::uuid; exception when others then sid := null; end;
  if sid is null then raise exception using errcode='42501',message='SESSION_EXPIRED'; end if;
  select created_at,not_after into auth_created,deadline from auth.sessions where id=sid and user_id=subject;
  if not found or auth_created<now()-interval '8 hours' or (deadline is not null and deadline<=now()) then
    raise exception using errcode='42501',message='SESSION_EXPIRED';
  end if;
  insert into public.security_sessions(session_id,user_id) values(sid,subject) on conflict do nothing;
  select * into current_session from public.security_sessions where session_id=sid for update;
  if current_session.user_id<>subject or current_session.revoked_at is not null then
    raise exception using errcode='42501',message='SESSION_REVOKED';
  end if;
  if current_session.last_seen<now()-interval '15 minutes' then raise exception using errcode='42501',message='SESSION_EXPIRED'; end if;
  if p_touch then update public.security_sessions set last_seen=now() where session_id=sid; end if;
  return subject;
end $$;

create or replace function public.get_security_status() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare account public.profiles%rowtype;
begin
  select * into account from public.profiles where id=auth.uid();
  if not found or account.role not in ('admin','manager') then raise exception using errcode='42501',message='Votre compte attend l’attribution d’un rôle par l’administrateur.'; end if;
  return jsonb_build_object('securityVersion',1,'mfaRequired',false,'role',account.role,'idleMinutes',15,'sessionHours',8);
end $$;

revoke all on function public.require_secure_session(boolean),public.get_security_status() from public,anon,authenticated;
grant execute on function public.get_security_status() to authenticated;
notify pgrst,'reload schema';
commit;
