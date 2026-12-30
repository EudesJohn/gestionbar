import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
export const releasePath = new URL('supabase/livraison_complete.sql', root);
const table = name => `to_regclass('public.${name}') is not null`;
const routine = signature => `to_regprocedure('public.${signature}') is not null`;
const column = (name, field) => `exists(select 1 from pg_attribute where attrelid=to_regclass('public.${name}') and attname='${field}' and not attisdropped)`;

const stages = [
  {
    file: '202611170006_amounts_and_manager_account.sql',
    installed: [
      ...['manager_ledger', 'manager_inventories'].map(table),
      ...['manager_balances(uuid)', 'apply_command_legacy_v2(uuid,jsonb)', 'get_snapshot_legacy_v2()'].map(routine),
      column('products', 'stock_unit'),
      ...['entry_mode', 'merchandise_value', 'imported_value', 'manager_id', 'client_credits'].map(name => column('daily_sheets', name)),
    ],
  },
  // This migration only replaces two functions and is safe to execute again.
  { file: '202611170007_disable_mfa_temporarily.sql' },
  {
    file: '202612070008_products_bottles_inventory.sql',
    installed: [
      ...['legacy_product_units', 'legacy_movement_units', 'stock_receipts', 'inventory_sessions', 'inventory_lines', 'inventory_baselines'].map(table),
      ...['bottles(bigint,bigint,integer)', 'stock_parts(bigint,integer)', 'inventory_sold(bigint,bigint,bigint)', 'stock_value(bigint,bigint)', 'prepare_command(uuid,jsonb)', 'finish_command(uuid,jsonb)', 'apply_command_v3(uuid,jsonb)', 'get_snapshot_v3()'].map(routine),
      column('products', 'family'), column('products', 'case_price'), column('stock_movements', 'recorded_at'),
      ...['cases_sold', 'case_price', 'sale_amount'].map(name => column('sale_lines', name)),
    ],
  },
  {
    file: '202612070009_sales_statistics.sql',
    installed: [table('product_sales_daily'), routine('product_gain(bigint,bigint,bigint)'), routine('sales_statistics(date,date,text)')],
  },
  {
    file: '202612070010_punishments.sql',
    installed: [table('punishments'), ...['guard_punishment()', 'apply_command_stock_v4(uuid,jsonb)', 'get_snapshot_stock_v4()'].map(routine)],
  },
  {
    file: '202612070011_pay_periods_and_payslips.sql',
    installed: [
      ...['unpaid_absences', 'pay_periods', 'pay_reservations', 'debt_recoveries', 'pay_adjustments', 'pay_adjustment_allocations', 'salary_payments', 'payslips', 'pay_corrections', 'payslip_numbers'].map(table),
      ...['next_pay_month(uuid,text)', 'period_salary(bigint,date,date,boolean,integer)', 'payroll_net(bigint,bigint,bigint,integer,bigint)', 'pay_period_json(uuid)', 'effective_pay_net(uuid)', 'make_payslip(uuid,text)', 'settle_pay_reservations(uuid)', 'guard_pay_period()', 'apply_command_punishments_v4(uuid,jsonb)', 'get_snapshot_punishments_v4()'].map(routine),
      column('bar_settings', 'payment_delay_days'), column('employees', 'payment_delay_days'),
    ],
  },
  {
    file: '202612070012_stock_corrections.sql',
    installed: [table('stock_reversals'), table('inventory_sales_daily'), ...['inventory_statistics(date,date,text)', 'apply_command_payroll_v4(uuid,jsonb)', 'get_snapshot_payroll_v4()'].map(routine)],
  },
  // Migration 021 has already incorporated and wrapped the stock handler.
  { file: '202612080013_live_qa_corrections.sql', installed: [routine('apply_command_pre_021(uuid,jsonb)')] },
  {
    file: '202612090014_daily_product_totals.sql',
    installed: [column('day_closures', 'product_totals'), routine('prepare_daily_product_totals(date,jsonb)'), routine('apply_command_before_014(uuid,jsonb)'), routine('get_snapshot_before_014()')],
  },
  // Once 018 wraps get_snapshot, rerunning 015 would replace that public wrapper.
  { file: '202612090015_daily_product_totals_fix.sql', installed: [routine('get_snapshot_pre_018()')] },
  { file: '202612100016_product_lot_prices.sql', installed: [column('products','price_quantity'),column('sale_lines','price_quantity'),column('inventory_lines','price_quantity'),routine('priced_amount(bigint,bigint,integer)')] },
  { file: '202612100017_connected_sheet_manager.sql' },
  { file: '202612100018_daily_collection_and_repeat_issues.sql', installed: [column('daily_sheets','collection_status'),column('daily_sheets','collection_sheet_id'),routine('apply_command_pre_018(uuid,jsonb)'),routine('get_snapshot_pre_018()')] },
  { file: '202612110019_daily_control_employee_approval_and_manager_families.sql', installed: [table('attendance_records'), column('bar_settings','attendance_starts_on'), column('employees','approval_status'), column('manager_ledger','sobebra_delta'), column('manager_ledger','other_delta'), routine('apply_command_pre_019(uuid,jsonb)'), routine('get_snapshot_pre_019()')] },
  { file: '202612110020_direct_daily_receipts.sql', installed: [table('manager_daily_points'), column('bar_settings','daily_receipt_starts_on'), column('daily_sheets','entry_source'), routine('apply_command_pre_020(uuid,jsonb)'), routine('get_snapshot_pre_020()')] },
  { file: '202612110021_five_hour_operation_corrections.sql', installed: [table('operation_records'),table('operation_changes'),table('operation_revisions'),table('operation_runtime'),table('operation_documents'),routine('apply_command_pre_021(uuid,jsonb)'),routine('get_snapshot_pre_021()')] },
  { file: '202612160022_reserve_stock.sql', installed: [column('products','reserve_stock'),column('manager_ledger','reserve_tracked'),routine('apply_command_pre_reserve(uuid,jsonb)'),routine('get_snapshot_pre_reserve()')] },
  { file: '202612160023_admin_reset_data.sql', installed: [routine('admin_reset_data(text)')] },
  { file: '202612200024_release_rest_and_settings.sql', installed: [column('employees','release_status'),column('employees','release_reason'),routine('apply_command_pre_release(uuid,jsonb)'),routine('get_snapshot_pre_release()'),`not (${column('bar_settings','closing_time')})`] },
  { file: '202612290025_stock_losses.sql', installed: [column('stock_movements','loss_reason'),column('stock_movements','loss_source'),column('inventory_lines','losses'),routine('apply_command_pre_loss(uuid,jsonb)'),routine('get_snapshot_pre_loss()')] },
  { file: '202612290026_inventory_cycle.sql', installed: [column('manager_inventories','expected_sobebra'),column('debts','manager_inventory_id'),routine('apply_command_pre_manager_inventory(uuid,jsonb)'),routine('get_snapshot_pre_inventory_cycle()')] },
  { file: '202612290027_friendly_errors.sql', installed: [`position('operation_mode()=''rollback''' in pg_get_functiondef('public.classify_manager_ledger_family()'::regprocedure))>0`] },
  { file: '202612290028_consignments.sql', installed: [table('consignments'),column('stock_movements','consignment_id'),column('inventory_lines','consigned'),routine('apply_command_pre_consignment(uuid,jsonb)'),routine('apply_command_consignment(uuid,jsonb)'),routine('get_snapshot_pre_consignment()')] },
  { file: '202612290029_approvals.sql', installed: [column('stock_movements','approval_status'),column('consignments','approval_status'),column('bar_settings','approvals_since'),routine('apply_command_pre_approval(uuid,jsonb)'),routine('apply_command_approval(uuid,jsonb)'),routine('get_snapshot_pre_approval()')] },
  { file: '202612300030_permanent_deletion.sql', installed: [table('deletion_log'),routine('apply_command_deletion(uuid,jsonb)')] },
];

function migrationBody(sql, name) {
  const start = /^begin;[ \t]*(?:\r?\n|$)/im.exec(sql);
  const end = /\bcommit;\s*$/i.exec(sql);
  if (!start || !end || start.index >= end.index) throw new Error(`Transaction introuvable : ${name}`);
  return (sql.slice(0, start.index) + sql.slice(start.index + start[0].length, end.index)).trim();
}

export async function buildSqlRelease() {
  const sections = [`-- COMPTOIR : livraison SQL complete, migrations 006 a 030.
-- Fichier genere par : npm run build:sql
-- Source de reference : supabase/migrations/*.sql. Ne pas modifier cette copie.
-- A executer integralement dans Supabase SQL Editor, avec le role postgres.
-- Prerequis : les migrations 001 a 005 du projet sont deja installees.
-- Les etapes deja reconnues sont conservees ; un etat partiel provoque un refus.
-- Toutes les etapes manquantes sont appliquees dans UNE transaction.
-- Aucun compte, mot de passe ou jeu de demonstration n'est ajoute.
-- La migration 007 conserve le reglage actuel du projet : MFA non obligatoire.
-- Avant execution : synchroniser les anciennes sessions et les fermer.

begin;
set local lock_timeout = '15s';
select pg_advisory_xact_lock(763412001);

do $prerequis$
declare missing text;
begin
  select string_agg(name, ', ') into missing
  from unnest(array['profiles','bar_settings','employees','products','daily_sheets','sale_lines','stock_movements','debts','settlements','payrolls','payroll_allocations','day_closures','audit_log','command_receipts','sync_events','security_sessions']) as expected(name)
  where to_regclass('public.' || name) is null;
  if missing is not null
     or to_regprocedure('public.authorize_admin_credentials_change(text)') is null
     or to_regprocedure('public.require_secure_session(boolean)') is null
     or to_regprocedure('public.guard_validated_sheet()') is null
     or to_regprocedure('public.apply_command(uuid,jsonb)') is null
     or to_regprocedure('public.get_snapshot()') is null then
    raise exception 'Base incompatible : installer les migrations 001 a 005 du projet avant cette livraison. Objets absents : %.', coalesce(missing, 'fonctions des migrations de base');
  end if;
end $prerequis$;`];

  for (const stage of stages) {
    const number = stage.file.slice(8, 12);
    const delimiter = `$migration_${number}$`;
    const body = migrationBody(await readFile(new URL(`supabase/migrations/${stage.file}`, root), 'utf8'), stage.file);
    if (body.includes(delimiter)) throw new Error(`Delimiteur deja utilise : ${stage.file}`);
    const execute = `execute ${delimiter}\n${body}\n${delimiter};`;
    const checks = stage.installed?.join(',\n    ');
    sections.push(`-- ${stage.file}\ndo $etape_${number}$${checks ? `
declare installed boolean[] := array[
    ${checks}
  ];` : ''}
begin
${checks ? `  if (select bool_and(value) from unnest(installed) as checks(value)) then
    raise notice '${stage.file} : deja installee, donnees conservees.';
  elsif exists(select 1 from unnest(installed) as checks(value) where value) then
    raise exception 'Etat incomplet pour ${stage.file}. Transaction annulee : verifier le schema avant de reprendre.';
  else
    ${execute}
    raise notice '${stage.file} : installee.';
  end if;` : `  ${execute}
  raise notice '${stage.file} : reglage du projet applique.';`}
end $etape_${number}$;`);
  }

  sections.push(`-- Controles de permissions avant validation definitive.
do $verification$
declare target text;
begin
  foreach target in array array['manager_ledger','manager_inventories','legacy_product_units','legacy_movement_units','stock_receipts','inventory_sessions','inventory_lines','inventory_baselines','punishments','unpaid_absences','pay_periods','pay_reservations','pay_adjustments','pay_adjustment_allocations','salary_payments','payslips','pay_corrections','stock_reversals','attendance_records','manager_daily_points','debt_recoveries','consignments','operation_records','operation_changes','operation_revisions','operation_runtime','operation_documents'] loop
    if not coalesce((select relrowsecurity from pg_class where oid=to_regclass('public.' || target)), false)
       or has_table_privilege('anon', to_regclass('public.' || target), 'INSERT,UPDATE,DELETE,TRUNCATE')
       or has_table_privilege('authenticated', to_regclass('public.' || target), 'INSERT,UPDATE,DELETE,TRUNCATE') then
      raise exception 'Protection RLS ou permissions invalides pour %. Livraison annulee.', target;
    end if;
  end loop;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and (p.proname like 'apply_command_%' or p.proname like 'get_snapshot_%'
      or p.proname in ('prepare_command','finish_command','make_payslip','settle_pay_reservations','pay_period_json','effective_pay_net','next_pay_month'))
      and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))
  ) then
    raise exception 'Une fonction interne est accessible directement. Livraison annulee.';
  end if;
end $verification$;

notify pgrst, 'reload schema';
commit;

-- Ces controles utilisent uniquement des fonctions de calcul : aucune donnee fictive.
select
    'Livraison SQL 006 a 030 terminee' as resultat,
   not exists(select 1 from information_schema.columns where table_schema='public' and table_name='bar_settings' and column_name='closing_time') as heure_cloture_supprimee_ok,
   public.priced_amount(3, 1000, 3) = 1000 as lot_trois_ok,
   public.priced_amount(6, 1000, 3) = 2000 as lot_six_ok,
  public.bottles(10, 2, 24) = 242 as conversion_242_ok,
  public.stock_parts(242, 24) = '{"cases":10,"bottles":2}'::jsonb as decomposition_casiers_ok,
  public.bottles(0, 7, 24) = 7 as bouteilles_seules_ok,
  public.inventory_sold(240, 48, 200) = 88 as inventaire_88_ok,
  public.inventory_sold(240, 48, 3, 200) = 85 as inventaire_casses_ok,
  to_regclass('public.consignments') is not null as consignations_ok,
  exists(select 1 from information_schema.columns where table_schema='public' and table_name='consignments' and column_name='approval_status') as approbations_ok,
  public.stock_value(100, 1000) = 100000 as voddy_100000_ok,
  public.product_gain(120, 600, 800) = 24000 as gain_24000_ok,
  date '2026-01-31' + 5 = date '2026-02-05' as echeance_5_fevrier_ok,
  public.period_salary(30000, date '2026-01-01', date '2026-01-31', true, 0) = 30000 as mois_complet_ok,
  (public.payroll_net(30000, 0, 7000, 50, 0)->>'net')::bigint = 23000 as net_23000_ok;
`);
  return sections.join('\n\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sql = await buildSqlRelease();
  await writeFile(releasePath, sql, 'utf8');
  console.log(`SQL complet genere : ${fileURLToPath(releasePath)} (${Buffer.byteLength(sql)} octets)`);
}
