begin;
select pg_advisory_xact_lock(763412001);
create table public.punishments (
 id uuid primary key,employee_id uuid not null references public.employees(id) on delete restrict,date date not null,
 kind text not null check(kind in ('warning','fine','suspension')),reason text not null check(length(trim(reason))>=3),
 amount bigint not null check(amount between 0 and 1000000000),month text not null check(month~'^\d{4}-(0[1-9]|1[0-2])$'),starts_on date,ends_on date,
 status text not null default 'proposed' check(status in ('proposed','validated','cancelled')),
 author uuid not null references public.profiles(id) on delete restrict,created_at timestamptz not null default clock_timestamp(),
 validated_by uuid references public.profiles(id) on delete restrict,validated_at timestamptz,
 cancellation_reason text,cancelled_by uuid references public.profiles(id) on delete restrict,cancelled_at timestamptz,
 debt_id uuid unique references public.debts(id) on delete restrict,
 check((kind='fine' and amount>0) or (kind<>'fine' and amount=0)),
 check(kind<>'suspension' or (starts_on is not null and ends_on>=starts_on and ends_on-starts_on<366)),
 check(status<>'cancelled' or length(trim(cancellation_reason))>=5)
);
create index punishments_employee_idx on public.punishments(employee_id,month,status);
create function public.guard_punishment() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if (to_jsonb(old)-array['status','validated_by','validated_at','cancellation_reason','cancelled_by','cancelled_at','debt_id']) is distinct from
    (to_jsonb(new)-array['status','validated_by','validated_at','cancellation_reason','cancelled_by','cancelled_at','debt_id']) or
    not ((old.status='proposed' and new.status='validated' and new.validated_by is not null and new.validated_at is not null) or
         (old.status in ('proposed','validated') and new.status='cancelled' and length(trim(new.cancellation_reason))>=5)) then raise exception 'Punition : seule une validation ou annulation motivée est autorisée.';end if;
 return new;
end $$;
create trigger guard_update before update on public.punishments for each row execute function public.guard_punishment();
create trigger no_deletion before delete on public.punishments for each row execute function public.forbid_mutation();
create trigger audit_change after insert or update on public.punishments for each row execute function public.capture_audit();
alter table public.punishments enable row level security;
revoke all on public.punishments from public,anon,authenticated;
create policy deny_direct_access on public.punishments for all to anon,authenticated using(false) with check(false);

alter function public.apply_command(uuid,jsonb) rename to apply_command_stock_v4;
revoke all on function public.apply_command_stock_v4(uuid,jsonb) from public,anon,authenticated;
create function public.apply_command(p_id uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare p jsonb:=p_command->'payload';action text:=p_command->>'type';actor public.profiles%rowtype;pun public.punishments%rowtype;debt_v public.debts%rowtype;debt_id_v uuid;
begin
 if action not in ('punishment.propose','punishment.validate','punishment.cancel') then return public.apply_command_stock_v4(p_id,p_command);end if;
 if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true);end if;
 select * into strict actor from public.profiles where id=auth.uid();
 if action<>'punishment.propose' and actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.';end if;
 if action='punishment.propose' then
  insert into public.punishments(id,employee_id,date,kind,reason,amount,month,starts_on,ends_on,author)
  values((p->>'id')::uuid,(p->>'employeeId')::uuid,public.valid_date(p->>'date'),p->>'kind',trim(p->>'reason'),public.nat(p,'amount'),p->>'month',nullif(p->>'startsOn','')::date,nullif(p->>'endsOn','')::date,actor.id);
 else
  select * into pun from public.punishments where id=(p->>'id')::uuid for update;if not found then raise exception 'Punition introuvable.';end if;
  if action='punishment.validate' then
   if pun.status<>'proposed' then raise exception 'Punition déjà traitée.';end if;
   if pun.kind='fine' then
    debt_id_v:=gen_random_uuid();insert into public.debts(id,employee_id,date,kind,amount,balance,note) values(debt_id_v,pun.employee_id,(pun.month||'-01')::date,'other',pun.amount,pun.amount,'Amende validée : '||pun.reason);
   end if;
   update public.punishments set status='validated',validated_by=actor.id,validated_at=clock_timestamp(),debt_id=debt_id_v where id=pun.id;
  else
   if pun.status='cancelled' or length(trim(coalesce(p->>'reason','')))<5 then raise exception 'Annulation déjà faite ou motif insuffisant.';end if;
   if pun.debt_id is not null then
    select * into strict debt_v from public.debts where id=pun.debt_id for update;
    if debt_v.balance>0 then insert into public.settlements(debt_id,amount,date,method,note) values(debt_v.id,debt_v.balance,public.local_day(),'reversal',trim(p->>'reason'));update public.debts set balance=0 where id=debt_v.id;end if;
   end if;
   update public.punishments set status='cancelled',cancelled_by=actor.id,cancelled_at=clock_timestamp(),cancellation_reason=trim(p->>'reason') where id=pun.id;
  end if;
 end if;
 return public.finish_command(p_id,p_command);
end $$;
alter function public.get_snapshot() rename to get_snapshot_stock_v4;
revoke all on function public.get_snapshot_stock_v4() from public,anon,authenticated;
create function public.get_snapshot() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;begin
 result:=public.get_snapshot_stock_v4();
 result:=jsonb_set(result,'{data,punishments}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'employeeId',employee_id,'date',date,'kind',kind,'reason',reason,'amount',amount,'month',month,'startsOn',starts_on,'endsOn',ends_on,'status',status,'author',author,'createdAt',created_at,'validatedBy',validated_by,'validatedAt',validated_at,'cancelledBy',cancelled_by,'cancelledAt',cancelled_at,'cancellationReason',cancellation_reason,'debtId',debt_id) order by created_at) from public.punishments),'[]'));
 return result;
end $$;
revoke all on function public.guard_punishment(),public.apply_command(uuid,jsonb),public.get_snapshot() from public,anon,authenticated;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot() to authenticated;
notify pgrst,'reload schema';commit;
