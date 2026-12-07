begin;
select pg_advisory_xact_lock(763412001);
alter table public.bar_settings add column payment_delay_days integer not null default 5 check(payment_delay_days between 0 and 90);
alter table public.employees add column payment_delay_days integer check(payment_delay_days between 0 and 90);
create table public.unpaid_absences (
 id uuid primary key,employee_id uuid not null references public.employees(id) on delete restrict,
 starts_on date not null,ends_on date not null,reason text not null check(length(trim(reason))>=3),
 created_by uuid not null references public.profiles(id) on delete restrict,created_at timestamptz not null default clock_timestamp(),check(ends_on>=starts_on and ends_on-starts_on<366)
);
create table public.pay_periods (
 id uuid primary key,employee_id uuid not null references public.employees(id) on delete restrict,month text not null check(month~'^\d{4}-(0[1-9]|1[0-2])$'),
 starts_on date not null,ends_on date not null,scheduled_on date not null,delay_days integer not null check(delay_days between 0 and 90),
 status text not null default 'open' check(status in ('open','closed')),monthly_salary bigint not null check(monthly_salary>0),
 base bigint not null default 0,bonus bigint not null default 0,days_worked integer not null default 0,unpaid_days integer not null default 0,suspension_days integer not null default 0,
 deductions bigint not null default 0,adjustments bigint not null default 0,net bigint not null default 0 check(net>=0),closed_at timestamptz,
 created_by uuid not null references public.profiles(id) on delete restrict,created_at timestamptz not null default clock_timestamp(),
 unique(employee_id,month),check(ends_on>=starts_on),check(scheduled_on=ends_on+delay_days),check(deductions between 0 and base)
);
create table public.pay_reservations (
 period_id uuid not null references public.pay_periods(id) on delete restrict,debt_id uuid not null references public.debts(id) on delete restrict,
 amount bigint not null check(amount>0),repaid_externally bigint not null default 0,settled bigint not null default 0,recovered_after_payment bigint not null default 0,
 primary key(period_id,debt_id),check(repaid_externally>=0 and settled>=0 and repaid_externally+settled<=amount),check(recovered_after_payment between 0 and settled)
);
create index pay_reservations_debt_idx on public.pay_reservations(debt_id);
create table public.debt_recoveries (
 id uuid primary key default gen_random_uuid(),debt_id uuid not null references public.debts(id) on delete restrict,
 period_id uuid not null references public.pay_periods(id) on delete restrict,amount bigint not null check(amount>0),
 date date not null,method text not null check(method in ('cash','momo')),note text not null,created_at timestamptz not null default clock_timestamp(),created_by uuid not null references public.profiles(id) on delete restrict
);
create table public.pay_adjustments (
 id uuid primary key default gen_random_uuid(),employee_id uuid not null references public.employees(id) on delete restrict,
 month text not null check(month~'^\d{4}-(0[1-9]|1[0-2])$'),amount bigint not null check(amount<>0),reason text not null,
 source_id uuid not null,origin_period_id uuid references public.pay_periods(id) on delete restrict,created_at timestamptz not null default clock_timestamp(),
 unique(source_id,origin_period_id)
);
create table public.pay_adjustment_allocations (
 adjustment_id uuid primary key references public.pay_adjustments(id) on delete restrict,period_id uuid not null references public.pay_periods(id) on delete restrict
);
create table public.salary_payments (
 id uuid primary key,period_id uuid not null references public.pay_periods(id) on delete restrict,amount bigint not null check(amount>0),
 date date not null,method text not null check(method in ('cash','momo')),author uuid not null references public.profiles(id) on delete restrict,
 created_at timestamptz not null default clock_timestamp()
);
create index salary_payments_period_idx on public.salary_payments(period_id);
create table public.payslips (
 id uuid primary key default gen_random_uuid(),number text not null unique,period_id uuid not null references public.pay_periods(id) on delete restrict,
 previous_slip_id uuid unique references public.payslips(id) on delete restrict,reason text not null,snapshot jsonb not null,
 created_at timestamptz not null default clock_timestamp(),created_by uuid not null references public.profiles(id) on delete restrict
);
create index payslips_period_idx on public.payslips(period_id,created_at);
create sequence public.payslip_numbers;
revoke all on sequence public.payslip_numbers from public,anon,authenticated;
create table public.pay_corrections (
 id uuid primary key default gen_random_uuid(),period_id uuid not null references public.pay_periods(id) on delete restrict,
 previous_slip_id uuid not null references public.payslips(id) on delete restrict,reversal_amount bigint not null,replacement_amount bigint not null check(replacement_amount>=0),
 reason text not null check(length(trim(reason))>=5),created_at timestamptz not null default clock_timestamp(),created_by uuid not null references public.profiles(id) on delete restrict
);

create function public.next_pay_month(p_employee uuid,p_after text) returns text language sql stable security definer set search_path=public,pg_temp as $$
 select to_char(greatest((p_after||'-01')::date+interval '1 month',coalesce((select max((month||'-01')::date)+interval '1 month' from public.pay_periods where employee_id=p_employee and status='closed'),(p_after||'-01')::date+interval '1 month')),'YYYY-MM')
$$;
create function public.period_salary(p_monthly bigint,p_from date,p_to date,p_full_month boolean,p_unpaid integer default 0) returns bigint
language plpgsql immutable set search_path=public,pg_temp as $$
declare days integer;begin
 if p_monthly is null or p_monthly<0 or p_from is null or p_to is null or p_to<p_from or p_unpaid is null or p_unpaid<0 then raise exception 'Période ou salaire invalide.';end if;
 days:=greatest(0,p_to-p_from+1-p_unpaid);
 return greatest(0,least(p_monthly,case when p_full_month then p_monthly-(p_monthly*p_unpaid+29)/30 else p_monthly*days/30 end));
end $$;
create function public.payroll_net(p_base bigint,p_bonus bigint,p_debts bigint,p_cap integer,p_adjustment bigint default 0) returns jsonb
language plpgsql immutable set search_path=public,pg_temp as $$
declare deduction bigint;begin
 if least(p_base,p_bonus,p_debts)<0 or p_cap not between 0 and 100 then raise exception 'Salaire ou retenue invalide.';end if;
 deduction:=least(p_debts,p_base*p_cap/100);
 return jsonb_build_object('deductions',deduction,'net',greatest(0,p_base+p_bonus-deduction+p_adjustment));
end $$;
create function public.pay_period_json(p_id uuid) returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('id',p.id,'employeeId',p.employee_id,'month',p.month,'startsOn',p.starts_on,'endsOn',p.ends_on,'scheduledOn',p.scheduled_on,'delayDays',p.delay_days,'status',p.status,
 'monthlySalary',p.monthly_salary,'base',p.base,'bonus',p.bonus,'daysWorked',p.days_worked,'unpaidDays',p.unpaid_days,'suspensionDays',p.suspension_days,'deductions',p.deductions,'adjustments',p.adjustments,'net',p.net,'closedAt',p.closed_at,
 'reservations',coalesce((select jsonb_agg(jsonb_build_object('debtId',r.debt_id,'amount',r.amount,'repaidExternally',r.repaid_externally,'settled',r.settled,'recoveredAfterPayment',r.recovered_after_payment,'kind',case when exists(select 1 from public.punishments where debt_id=r.debt_id) then 'fine' else d.kind end,'note',d.note) order by d.date,d.id) from public.pay_reservations r join public.debts d on d.id=r.debt_id where r.period_id=p.id),'[]'),
 'adjustmentIds',coalesce((select jsonb_agg(adjustment_id) from public.pay_adjustment_allocations where period_id=p.id),'[]')) from public.pay_periods p where p.id=p_id
$$;
create function public.effective_pay_net(p_id uuid) returns bigint language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce((select replacement_amount from public.pay_corrections where period_id=p_id order by created_at desc,id desc limit 1),(select net from public.pay_periods where id=p_id))
$$;
create function public.make_payslip(p_id uuid,p_reason text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare period public.pay_periods%rowtype;previous uuid;paid bigint;actual date;net_v bigint;content jsonb;begin
 select * into strict period from public.pay_periods where id=p_id;
 select id into previous from public.payslips where period_id=p_id order by created_at desc,id desc limit 1;
 select coalesce(sum(amount),0),max(date) into paid,actual from public.salary_payments where period_id=p_id;
 net_v:=public.effective_pay_net(p_id);
 content:=jsonb_build_object('employee',(select jsonb_build_object('id',id,'name',name,'phone',phone,'sponsor',sponsor,'hiredOn',hired_on,'salary',period.monthly_salary,'status',status,'departedOn',departed_on,'color',color,'restDay',rest_day) from public.employees where id=period.employee_id),
 'organization',(select jsonb_build_object('barName',bar_name,'location',location) from public.bar_settings where id=1),
 'punishments',coalesce((select jsonb_agg(jsonb_build_object('id',id,'employeeId',employee_id,'date',date,'kind',kind,'reason',reason,'amount',amount,'month',month,'status',status,'author',author,'createdAt',created_at,'startsOn',starts_on,'endsOn',ends_on)) from public.punishments where employee_id=period.employee_id and status='validated' and (month=period.month or (kind='suspension' and starts_on<=period.ends_on and ends_on>=period.starts_on))),'[]'),
 'period',public.pay_period_json(p_id),'effectiveNet',net_v,'paid',paid,'remaining',greatest(0,net_v-paid),'actualPaidOn',actual,
 'payments',coalesce((select jsonb_agg(jsonb_build_object('id',id,'periodId',period_id,'amount',amount,'date',date,'method',method,'author',author) order by date,created_at) from public.salary_payments where period_id=p_id),'[]'),
 'sales',(select coalesce(sum(case when entry_mode='amount' then merchandise_value else (select sum(coalesce(l.sale_amount,l.sold*l.price)) from public.sale_lines l where l.sheet_id=s.id) end),0) from public.daily_sheets s where employee_id=period.employee_id and status='validated' and date between period.starts_on and period.ends_on),
 'cash',(select coalesce(sum(cash),0) from public.daily_sheets where employee_id=period.employee_id and status='validated' and date between period.starts_on and period.ends_on),
 'momo',(select coalesce(sum(momo),0) from public.daily_sheets where employee_id=period.employee_id and status='validated' and date between period.starts_on and period.ends_on),
 'debts',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'employeeId',employee_id,'date',date,'kind',kind,'amount',amount,'balance',balance,'note',note)) from public.debts d where employee_id=period.employee_id and balance>0),'[]'),
 'paidHistory',coalesce((select jsonb_agg(to_jsonb(h) order by h.date desc) from (
  select p.month as period,sum(s.amount)::bigint amount,max(s.date) date from public.pay_periods p join public.salary_payments s on s.period_id=p.id where p.employee_id=period.employee_id and p.id<>p_id group by p.id
  union all select month,net,paid_on from public.payrolls where employee_id=period.employee_id
 ) h),'[]'),
 'corrections',coalesce((select jsonb_agg(jsonb_build_object('id',id,'periodId',period_id,'previousSlipId',previous_slip_id,'reversalAmount',reversal_amount,'replacementAmount',replacement_amount,'reason',reason,'createdAt',created_at) order by created_at) from public.pay_corrections where period_id=p_id),'[]'),
 'adjustmentDetails',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'employeeId',employee_id,'month',month,'amount',amount,'reason',reason,'sourceId',source_id,'originPeriodId',origin_period_id)) from public.pay_adjustments a join public.pay_adjustment_allocations x on x.adjustment_id=a.id where x.period_id=p_id),'[]'));
 insert into public.payslips(number,period_id,previous_slip_id,reason,snapshot,created_by)
 values('PAIE-'||to_char(public.local_day(),'YYYY')||'-'||lpad(nextval('public.payslip_numbers')::text,7,'0'),p_id,previous,p_reason,content,auth.uid());
end $$;
create function public.settle_pay_reservations(p_id uuid) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.pay_reservations%rowtype;amount_v bigint;begin
 for r in select * from public.pay_reservations where period_id=p_id order by debt_id for update loop
  amount_v:=r.amount-r.repaid_externally-r.settled;
  if amount_v>0 then
   insert into public.settlements(debt_id,amount,date,method,note) values(r.debt_id,amount_v,public.local_day(),'payroll','Retenue de la période '||p_id);
   update public.debts set balance=balance-amount_v where id=r.debt_id;
   update public.pay_reservations set settled=settled+amount_v where period_id=p_id and debt_id=r.debt_id;
  end if;
 end loop;
end $$;
create function public.guard_pay_period() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if old.status='open' and new.status='open' and (to_jsonb(old)-array['ends_on','scheduled_on']) is not distinct from (to_jsonb(new)-array['ends_on','scheduled_on']) then return new;end if;
 if old.status<>'open' or new.status<>'closed' or (to_jsonb(old)-array['status','base','bonus','days_worked','unpaid_days','suspension_days','deductions','adjustments','net','closed_at']) is distinct from (to_jsonb(new)-array['status','base','bonus','days_worked','unpaid_days','suspension_days','deductions','adjustments','net','closed_at']) then raise exception 'Période validée : créez une correction liée au bulletin.';end if;
 return new;
end $$;
create trigger guard_update before update on public.pay_periods for each row execute function public.guard_pay_period();

alter function public.apply_command(uuid,jsonb) rename to apply_command_punishments_v4;
revoke all on function public.apply_command_punishments_v4(uuid,jsonb) from public,anon,authenticated;
create function public.apply_command(p_id uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare p jsonb:=p_command->'payload';action text:=p_command->>'type';actor public.profiles%rowtype;emp public.employees%rowtype;period public.pay_periods%rowtype;
 debt_v public.debts%rowtype;reservation public.pay_reservations%rowtype;pun public.punishments%rowtype;source_sheet public.daily_sheets%rowtype;
 target uuid;month_v text;start_v date;end_v date;delay_v integer;absence_v integer;suspension_v integer;days_v integer;base_v bigint;deduction_v bigint:=0;adjustment_v bigint;available bigint;remaining_v bigint;paid_v bigint;net_v bigint;reserved_v bigint;external_v bigint;amount_v bigint;old_net bigint;recoverable_v bigint;normal_v bigint;recovery_v bigint;previous uuid;event_id uuid:=gen_random_uuid();
begin
 if action not in ('employee.pay-delay','absence.create','payroll.open','payroll.close','payroll.payment','payroll.correct','payroll.pay','settings.update','debt.settle','punishment.validate','punishment.cancel','employee.salary','employee.depart') then return public.apply_command_punishments_v4(p_id,p_command);end if;
 if public.prepare_command(p_id,p_command) then return jsonb_build_object('ok',true,'replayed',true);end if;
 select * into strict actor from public.profiles where id=auth.uid();
 if action not in ('debt.settle','employee.depart') and actor.role<>'admin' then raise exception 'Action réservée à l’administrateur.';end if;
 if action='payroll.pay' then raise exception 'Utilisez la période de paie et ses paiements partiels.';end if;
 if action='settings.update' then
  perform public.apply_command_punishments_v4(p_id,p_command);
  update public.bar_settings set payment_delay_days=case when p ? 'paymentDelayDays' then public.nat(p,'paymentDelayDays',90) else payment_delay_days end where id=1;
  return jsonb_build_object('ok',true,'replayed',false);
 elsif action='employee.depart' then
  start_v:=public.valid_date(p->>'date');
  if exists(select 1 from public.pay_periods where employee_id=(p->>'id')::uuid and status='closed' and ends_on>start_v) then raise exception 'Ce départ affecte une paie validée : une régularisation est nécessaire.';end if;
  if exists(select 1 from public.pay_periods where employee_id=(p->>'id')::uuid and status='open' and starts_on>start_v) then raise exception 'Le départ précède une période déjà ouverte.';end if;
  perform public.apply_command_punishments_v4(p_id,p_command);
  update public.pay_periods set ends_on=least(ends_on,start_v),scheduled_on=least(ends_on,start_v)+delay_days where employee_id=(p->>'id')::uuid and status='open';
  return jsonb_build_object('ok',true,'replayed',false);
 elsif action='employee.salary' then
  if exists(select 1 from public.pay_periods where employee_id=(p->>'id')::uuid and status='open') then raise exception 'Clôturez les périodes ouvertes avant de modifier le salaire.';end if;
  return public.apply_command_punishments_v4(p_id,p_command);
 elsif action='employee.pay-delay' then
  update public.employees set payment_delay_days=case when p->>'days' is null then null else public.nat(p,'days',90) end where id=(p->>'id')::uuid;
  if not found then raise exception 'Serveuse introuvable.';end if;
 elsif action='absence.create' then
  start_v:=(p->>'startsOn')::date;end_v:=(p->>'endsOn')::date;
  if exists(select 1 from public.pay_periods where employee_id=(p->>'employeeId')::uuid and status='closed' and starts_on<=end_v and ends_on>=start_v) then raise exception 'Période déjà clôturée : créez une correction de paie.';end if;
  insert into public.unpaid_absences(id,employee_id,starts_on,ends_on,reason,created_by) values((p->>'id')::uuid,(p->>'employeeId')::uuid,start_v,end_v,trim(p->>'reason'),actor.id);
 elsif action='payroll.open' then
  month_v:=p->>'month';if month_v is null or month_v!~'^\d{4}-(0[1-9]|1[0-2])$' or month_v>to_char(public.local_day(),'YYYY-MM') then raise exception 'Mois invalide.';end if;
  select * into emp from public.employees where id=(p->>'employeeId')::uuid;if not found or emp.salary<=0 then raise exception 'Définissez le salaire mensuel.';end if;
  if exists(select 1 from public.payrolls where employee_id=emp.id and month=month_v) then raise exception 'Ce mois possède déjà un paiement historique.';end if;
  start_v:=greatest((month_v||'-01')::date,emp.hired_on);end_v:=least(((month_v||'-01')::date+interval '1 month - 1 day')::date,coalesce(emp.departed_on,'infinity'::date));
  if start_v>end_v then raise exception 'Aucun jour de contrat dans ce mois.';end if;
  select coalesce(emp.payment_delay_days,payment_delay_days) into delay_v from public.bar_settings where id=1;
  insert into public.pay_periods(id,employee_id,month,starts_on,ends_on,scheduled_on,delay_days,monthly_salary,created_by) values((p->>'id')::uuid,emp.id,month_v,start_v,end_v,end_v+delay_v,delay_v,emp.salary,actor.id);
 elsif action='payroll.close' then
  target:=(p->>'id')::uuid;select * into period from public.pay_periods where id=target for update;
  if not found or period.status<>'open' then raise exception 'Période absente ou déjà clôturée.';end if;
  if period.ends_on>=public.local_day() then raise exception 'La période travaillée doit être terminée avant clôture.';end if;
  -- Unique calendar days prevent double deductions for overlapping absences/suspensions.
  select count(*) filter(where absent or suspended),count(*) filter(where suspended) into absence_v,suspension_v from (
   select exists(select 1 from public.unpaid_absences a where a.employee_id=period.employee_id and d::date between a.starts_on and a.ends_on) absent,
   exists(select 1 from public.punishments u where u.employee_id=period.employee_id and u.kind='suspension' and u.status='validated' and d::date between u.starts_on and u.ends_on) suspended
   from generate_series(period.starts_on::timestamp,period.ends_on::timestamp,interval '1 day') d
  ) x;
  days_v:=period.ends_on-period.starts_on+1-absence_v;
  base_v:=public.period_salary(period.monthly_salary,period.starts_on,period.ends_on,period.starts_on=(period.month||'-01')::date and period.ends_on=((period.month||'-01')::date+interval '1 month - 1 day')::date,absence_v);
  remaining_v:=base_v*(select deduction_cap from public.bar_settings where id=1)/100;
  for debt_v in select * from public.debts where employee_id=period.employee_id and date<=period.ends_on and balance>0 order by date,id for update loop
   select coalesce(sum(amount-repaid_externally-settled),0) into reserved_v from public.pay_reservations where debt_id=debt_v.id;
   available:=least(greatest(0,debt_v.balance-reserved_v),remaining_v);exit when remaining_v=0;
   if available>0 then insert into public.pay_reservations(period_id,debt_id,amount) values(target,debt_v.id,available);deduction_v:=deduction_v+available;remaining_v:=remaining_v-available;end if;
  end loop;
  insert into public.pay_adjustment_allocations select a.id,target from public.pay_adjustments a where a.employee_id=period.employee_id and a.month<=period.month and not exists(select 1 from public.pay_adjustment_allocations x where x.adjustment_id=a.id);
  select coalesce(sum(a.amount),0) into adjustment_v from public.pay_adjustments a join public.pay_adjustment_allocations x on x.adjustment_id=a.id where x.period_id=target;
  net_v:=greatest(0,base_v+public.nat(p,'bonus')-deduction_v+adjustment_v);
  update public.pay_periods set status='closed',base=base_v,bonus=public.nat(p,'bonus'),days_worked=days_v,unpaid_days=absence_v,suspension_days=suspension_v,deductions=deduction_v,adjustments=adjustment_v,net=net_v,closed_at=clock_timestamp() where id=target;
  if net_v=0 then perform public.settle_pay_reservations(target);end if;
  perform public.make_payslip(target,'Validation de la période');
 elsif action='payroll.payment' then
  target:=(p->>'periodId')::uuid;select * into period from public.pay_periods where id=target for update;
  if not found or period.status<>'closed' then raise exception 'Clôturez d’abord la période.';end if;
  start_v:=public.valid_date(p->>'date');
  if start_v<period.scheduled_on then raise exception 'Paiement prévu à partir du %.',period.scheduled_on;end if;
  select coalesce(sum(amount),0) into paid_v from public.salary_payments where period_id=target;
  amount_v:=public.nat(p,'amount');net_v:=public.effective_pay_net(target);
  if amount_v=0 or amount_v>net_v-paid_v then raise exception 'Le versement dépasse le reste dû.';end if;
  insert into public.salary_payments(id,period_id,amount,date,method,author) values((p->>'id')::uuid,target,amount_v,start_v,p->>'method',actor.id);
  if paid_v+amount_v=net_v then perform public.settle_pay_reservations(target);end if;
  perform public.make_payslip(target,'Paiement '||amount_v||' FCFA');
 elsif action='payroll.correct' then
  target:=(p->>'id')::uuid;select * into period from public.pay_periods where id=target for update;
  if not found or period.status<>'closed' or length(trim(coalesce(p->>'reason','')))<5 then raise exception 'Période validée et motif détaillé obligatoires.';end if;
  net_v:=public.nat(p,'net');select coalesce(sum(amount),0) into paid_v from public.salary_payments where period_id=target;
  if net_v<paid_v then raise exception 'Le net corrigé ne peut pas être inférieur aux versements déjà effectués.';end if;
  old_net:=public.effective_pay_net(target);select id into previous from public.payslips where period_id=target order by created_at desc,id desc limit 1;
  insert into public.pay_corrections(period_id,previous_slip_id,reversal_amount,replacement_amount,reason,created_by) values(target,previous,-old_net,net_v,trim(p->>'reason'),actor.id);
  if net_v=paid_v then perform public.settle_pay_reservations(target);end if;
  perform public.make_payslip(target,trim(p->>'reason'));
 elsif action='debt.settle' then
  select * into debt_v from public.debts where id=(p->>'id')::uuid for update;if not found then raise exception 'Dette introuvable.';end if;
  select * into source_sheet from public.daily_sheets where id=debt_v.sheet_id;
  if source_sheet.manager_id is not null and actor.role='manager' and source_sheet.manager_id<>actor.id then raise exception 'Cette dette appartient à un autre compte gérant.';end if;
  amount_v:=public.nat(p,'amount');start_v:=public.valid_date(p->>'date');
  select coalesce(sum(amount-repaid_externally-settled),0),coalesce(sum(settled-recovered_after_payment),0) into reserved_v,recoverable_v from public.pay_reservations where debt_id=debt_v.id;
  if amount_v=0 or amount_v>debt_v.balance+recoverable_v or start_v<debt_v.date or coalesce(p->>'method','') not in ('cash','momo') then raise exception 'Montant, date ou mode de remboursement invalide.';end if;
  normal_v:=least(amount_v,debt_v.balance);recovery_v:=amount_v-normal_v;
  external_v:=greatest(0,normal_v-greatest(0,debt_v.balance-reserved_v));
  if normal_v>0 then insert into public.settlements(debt_id,amount,date,method,note) values(debt_v.id,normal_v,start_v,p->>'method',coalesce(p->>'note',''));update public.debts set balance=balance-normal_v where id=debt_v.id;end if;
  if source_sheet.manager_id is not null then insert into public.manager_ledger(manager_id,date,kind,merchandise_delta,cash_delta,momo_delta,employee_debt,note,created_by) values(source_sheet.manager_id,start_v,'repayment',0,case when p->>'method'='cash' then amount_v else 0 end,case when p->>'method'='momo' then amount_v else 0 end,-normal_v,'Remboursement : '||debt_v.note,actor.id);end if;
  for reservation in select * from public.pay_reservations where debt_id=debt_v.id and amount>repaid_externally+settled order by period_id for update loop
   exit when external_v=0;available:=least(external_v,reservation.amount-reservation.repaid_externally-reservation.settled);
   select * into strict period from public.pay_periods where id=reservation.period_id;
   update public.pay_reservations set repaid_externally=repaid_externally+available where period_id=reservation.period_id and debt_id=debt_v.id;
   insert into public.pay_adjustments(employee_id,month,amount,reason,source_id,origin_period_id) values(debt_v.employee_id,public.next_pay_month(debt_v.employee_id,period.month),available,'Dette remboursée après clôture : '||debt_v.note,p_id,period.id);
   external_v:=external_v-available;
  end loop;
  for reservation in select * from public.pay_reservations where debt_id=debt_v.id and settled>recovered_after_payment order by period_id for update loop
   exit when recovery_v=0;available:=least(recovery_v,reservation.settled-reservation.recovered_after_payment);select * into strict period from public.pay_periods where id=reservation.period_id;
   update public.pay_reservations set recovered_after_payment=recovered_after_payment+available where period_id=period.id and debt_id=debt_v.id;
   insert into public.debt_recoveries(debt_id,period_id,amount,date,method,note,created_by) values(debt_v.id,period.id,available,start_v,p->>'method',coalesce(p->>'note',''),actor.id);
   insert into public.pay_adjustments(employee_id,month,amount,reason,source_id,origin_period_id) values(debt_v.employee_id,public.next_pay_month(debt_v.employee_id,period.month),available,'Remboursement après retenue sur salaire : '||debt_v.note,p_id,period.id);
   recovery_v:=recovery_v-available;
  end loop;
 elsif action='punishment.validate' then
  select * into pun from public.punishments where id=(p->>'id')::uuid;
  if exists(select 1 from public.pay_periods where employee_id=pun.employee_id and status='closed' and ((pun.kind='suspension' and starts_on<=pun.ends_on and ends_on>=pun.starts_on) or month=pun.month)) then raise exception 'Période déjà clôturée : choisissez une période ouverte ou créez une correction de paie.';end if;
  return public.apply_command_punishments_v4(p_id,p_command);
 elsif action='punishment.cancel' then
  select * into pun from public.punishments where id=(p->>'id')::uuid;
  -- A fine already held or paid is restored through a following-period adjustment.
  if pun.debt_id is not null then
   for reservation in select * from public.pay_reservations where debt_id=pun.debt_id loop
    select * into strict period from public.pay_periods where id=reservation.period_id;
    available:=reservation.amount-reservation.repaid_externally-reservation.recovered_after_payment;
    if available>0 then insert into public.pay_adjustments(employee_id,month,amount,reason,source_id,origin_period_id) values(pun.employee_id,public.next_pay_month(pun.employee_id,period.month),available,'Amende annulée : '||pun.reason,event_id,period.id);end if;
    update public.pay_reservations set repaid_externally=amount-settled,recovered_after_payment=settled where period_id=reservation.period_id and debt_id=pun.debt_id;
   end loop;
  elsif pun.kind='suspension' and pun.status='validated' then
   for period in select * from public.pay_periods where employee_id=pun.employee_id and status='closed' and starts_on<=pun.ends_on and ends_on>=pun.starts_on loop
    select count(*) filter(where absent or suspended),count(*) filter(where absent or other_suspended) into absence_v,suspension_v from (
     select exists(select 1 from public.unpaid_absences a where a.employee_id=pun.employee_id and d::date between a.starts_on and a.ends_on) absent,
      exists(select 1 from public.punishments u where u.employee_id=pun.employee_id and u.kind='suspension' and u.status='validated' and d::date between u.starts_on and u.ends_on) suspended,
      exists(select 1 from public.punishments u where u.employee_id=pun.employee_id and u.id<>pun.id and u.kind='suspension' and u.status='validated' and d::date between u.starts_on and u.ends_on) other_suspended
     from generate_series(period.starts_on::timestamp,period.ends_on::timestamp,interval '1 day') d
    ) x;
    base_v:=public.period_salary(period.monthly_salary,period.starts_on,period.ends_on,period.starts_on=(period.month||'-01')::date and period.ends_on=((period.month||'-01')::date+interval '1 month - 1 day')::date,absence_v);
    available:=public.period_salary(period.monthly_salary,period.starts_on,period.ends_on,period.starts_on=(period.month||'-01')::date and period.ends_on=((period.month||'-01')::date+interval '1 month - 1 day')::date,suspension_v)-base_v;
    if available>0 then insert into public.pay_adjustments(employee_id,month,amount,reason,source_id,origin_period_id) values(pun.employee_id,public.next_pay_month(pun.employee_id,period.month),available,'Mise à pied annulée : '||pun.reason,event_id,period.id);end if;
   end loop;
  end if;
  return public.apply_command_punishments_v4(p_id,p_command);
 end if;
 return public.finish_command(p_id,p_command);
end $$;

alter function public.get_snapshot() rename to get_snapshot_punishments_v4;
revoke all on function public.get_snapshot_punishments_v4() from public,anon,authenticated;
create function public.get_snapshot() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;begin
 result:=public.get_snapshot_punishments_v4();
 result:=jsonb_set(result,'{data,settings,paymentDelayDays}',to_jsonb((select payment_delay_days from public.bar_settings where id=1)));
 result:=jsonb_set(result,'{data,employees}',coalesce((select jsonb_agg(item||jsonb_build_object('paymentDelayDays',e.payment_delay_days)) from jsonb_array_elements(result#>'{data,employees}') item join public.employees e on e.id=(item->>'id')::uuid),'[]'));
 result:=jsonb_set(result,'{data,absences}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'employeeId',employee_id,'startsOn',starts_on,'endsOn',ends_on,'reason',reason)) from public.unpaid_absences),'[]'));
 result:=jsonb_set(result,'{data,payPeriods}',coalesce((select jsonb_agg(public.pay_period_json(id) order by month,id) from public.pay_periods),'[]'));
 result:=jsonb_set(result,'{data,salaryPayments}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'periodId',period_id,'amount',amount,'date',date,'method',method,'author',author) order by created_at) from public.salary_payments),'[]'));
 result:=jsonb_set(result,'{data,debtRecoveries}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'debtId',debt_id,'periodId',period_id,'amount',amount,'date',date,'method',method,'note',note) order by created_at) from public.debt_recoveries),'[]'));
 result:=jsonb_set(result,'{data,payAdjustments}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'employeeId',employee_id,'month',month,'amount',amount,'reason',reason,'sourceId',source_id,'originPeriodId',origin_period_id)) from public.pay_adjustments),'[]'));
 result:=jsonb_set(result,'{data,payCorrections}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'periodId',period_id,'previousSlipId',previous_slip_id,'reversalAmount',reversal_amount,'replacementAmount',replacement_amount,'reason',reason,'createdAt',created_at) order by created_at) from public.pay_corrections),'[]'));
 result:=jsonb_set(result,'{data,payslips}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'number',number,'periodId',period_id,'previousSlipId',previous_slip_id,'reason',reason,'createdAt',created_at,'snapshot',snapshot) order by created_at) from public.payslips),'[]'));
 return result;
end $$;

do $$ declare t text;begin
 foreach t in array array['unpaid_absences','pay_periods','pay_reservations','pay_adjustments','pay_adjustment_allocations','salary_payments','payslips','pay_corrections','debt_recoveries'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('create policy deny_direct_access on public.%I for all to anon,authenticated using(false) with check(false)',t);
  execute format('create trigger audit_change after insert or update on public.%I for each row execute function public.capture_audit()',t);
  if t in ('pay_periods','pay_reservations') then execute format('create trigger no_deletion before delete on public.%I for each row execute function public.forbid_mutation()',t);
  else execute format('create trigger immutable_entry before update or delete on public.%I for each row execute function public.forbid_mutation()',t);end if;
 end loop;
end $$;
revoke all on function public.next_pay_month(uuid,text),public.period_salary(bigint,date,date,boolean,integer),public.payroll_net(bigint,bigint,bigint,integer,bigint),public.pay_period_json(uuid),public.effective_pay_net(uuid),public.make_payslip(uuid,text),public.settle_pay_reservations(uuid),public.guard_pay_period(),public.apply_command(uuid,jsonb),public.get_snapshot() from public,anon,authenticated;
grant execute on function public.apply_command(uuid,jsonb),public.get_snapshot(),public.period_salary(bigint,date,date,boolean,integer),public.payroll_net(bigint,bigint,bigint,integer,bigint) to authenticated;
notify pgrst,'reload schema';commit;
