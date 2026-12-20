-- Supabase SQL Editor, rôle postgres. Exécuter tout le fichier.
-- Suppression définitive. Conserve les administrateurs et le catalogue, stock à zéro.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.profiles, public.products IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id = p.id
    WHERE p.role = 'admin' AND u.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Aucun administrateur avec un compte Auth non supprimé. Nettoyage annulé.';
  END IF;
END $$;

-- Liste explicite sans CASCADE pour limiter le nettoyage aux tables du projet.
TRUNCATE TABLE
  public.employees, public.daily_sheets, public.sale_lines,
  public.stock_movements, public.debts, public.settlements, public.payrolls,
  public.payroll_allocations, public.day_closures, public.audit_log,
  public.command_receipts, public.security_sessions, public.security_rate_windows,
  public.security_events, public.manager_ledger, public.manager_inventories,
  public.legacy_product_units, public.legacy_movement_units, public.stock_receipts,
  public.inventory_sessions, public.inventory_lines, public.inventory_baselines,
  public.punishments, public.unpaid_absences, public.pay_periods,
  public.pay_reservations, public.debt_recoveries, public.pay_adjustments,
  public.pay_adjustment_allocations, public.salary_payments, public.payslips,
  public.pay_corrections, public.stock_reversals, public.attendance_records,
  public.manager_daily_points, public.operation_records, public.operation_changes,
  public.operation_revisions, public.operation_documents, public.operation_runtime,
  public.bar_settings, public.sync_events;

UPDATE public.products SET stock = 0 WHERE stock <> 0;
INSERT INTO public.bar_settings DEFAULT VALUES;
INSERT INTO public.sync_events (id) VALUES (1);

-- La clé étrangère profiles.id impose de supprimer les profils en premier.
DELETE FROM public.profiles WHERE role <> 'admin';
DELETE FROM auth.users u
WHERE NOT EXISTS (
  SELECT 1 FROM public.profiles p WHERE p.id = u.id AND p.role = 'admin'
);

COMMIT;

SELECT (SELECT count(*) FROM public.profiles WHERE role = 'admin') AS admins,
       (SELECT count(*) FROM public.products) AS produits,
       (SELECT coalesce(sum(stock), 0) FROM public.products) AS stock_total,
       (SELECT count(*) FROM public.employees) AS employes,
       (SELECT count(*) FROM public.daily_sheets) AS fiches,
       (SELECT count(*) FROM public.sale_lines) AS ventes;
