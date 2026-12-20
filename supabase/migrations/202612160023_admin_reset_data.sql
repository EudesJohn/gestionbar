-- Administrator-only full wipe. Keeps administrator accounts and the product
-- catalogue (with zero stock); removes every operational record and other account.
begin;
set local lock_timeout='15s';
select pg_advisory_xact_lock(763412001);

create function public.admin_reset_data(p_confirmation text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor public.profiles%rowtype;
  remaining_admins integer;
  remaining_products integer;
begin
  perform public.require_secure_session(true);
  select * into actor from public.profiles where id=auth.uid() and role='admin';
  if not found then raise exception 'Action réservée à l’administrateur.'; end if;
  if p_confirmation is distinct from 'SUPPRIMER' then
    raise exception 'Confirmation invalide. Saisissez SUPPRIMER pour effacer les données.';
  end if;
  perform set_config('lock_timeout','15s',true);
  perform pg_advisory_xact_lock(763412001);

  -- Explicit list without CASCADE: only this project's operational tables are cleared.
  truncate table
    public.employees, public.daily_sheets, public.sale_lines, public.stock_movements,
    public.debts, public.settlements, public.payrolls, public.payroll_allocations,
    public.day_closures, public.command_receipts, public.security_sessions,
    public.security_rate_windows, public.security_events, public.manager_ledger,
    public.manager_inventories, public.legacy_product_units, public.legacy_movement_units,
    public.stock_receipts, public.inventory_sessions, public.inventory_lines,
    public.inventory_baselines, public.punishments, public.unpaid_absences,
    public.pay_periods, public.pay_reservations, public.debt_recoveries,
    public.pay_adjustments, public.pay_adjustment_allocations, public.salary_payments,
    public.payslips, public.pay_corrections, public.stock_reversals,
    public.attendance_records, public.manager_daily_points, public.operation_records,
    public.operation_changes, public.operation_revisions, public.operation_documents,
    public.operation_runtime, public.bar_settings, public.sync_events;

  update public.products
    set stock=0, reserve_stock=0
    where stock<>0 or reserve_stock is distinct from 0;

  -- profiles.id references auth.users(id) on delete restrict, so delete the
  -- non-administrator profiles before their Auth accounts.
  delete from public.profiles where role<>'admin';
  delete from auth.users u where not exists (
    select 1 from public.profiles p where p.id=u.id and p.role='admin'
  );

  insert into public.bar_settings default values;
  insert into public.sync_events(id, changed_at) values (1, clock_timestamp());

  -- Product/profile/settings triggers wrote automatic audit rows during the
  -- wipe; keep only the explicit trace of this reset.
  truncate table public.audit_log;
  insert into public.audit_log(actor, user_id, action, detail)
    values(actor.name, actor.id, 'admin.reset_data',
      'Base vidée : administrateurs et produits conservés, stock remis à zéro.');

  select count(*) into remaining_admins from public.profiles where role='admin';
  select count(*) into remaining_products from public.products;
  update public.sync_events set changed_at=clock_timestamp() where id=1;
  return jsonb_build_object('ok',true,'admins',remaining_admins,'products',remaining_products);
end $$;

revoke all on function public.admin_reset_data(text) from public,anon,authenticated;
grant execute on function public.admin_reset_data(text) to authenticated;
notify pgrst,'reload schema';
commit;
