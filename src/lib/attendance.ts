import type { AttendanceInput, AttendanceStatus, Data, Employee, Profile } from '../types';
import { shiftDate, today } from './format';

export const attendanceLabels: Record<AttendanceStatus, string> = { worked: 'A travaillé', rest: 'Repos', absent: 'N’a pas travaillé' };
export const approvedEmployee = (e: Employee) => !e.approvalStatus || e.approvalStatus === 'approved';
export const employedOn = (e: Employee, date: string) => approvedEmployee(e) && e.hiredOn <= date && (!e.departedOn || e.departedOn >= date);
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
export const isRestDay = (employee: Pick<Employee, 'restDay'>, date: string) => employee.restDay === weekdayOf(date);
export const attendanceRequired = (data: Data, date: string) => data.dailyControlVersion === 1 && date >= (data.attendanceStartsOn || today());
export const attendanceRoster = (data: Data, date: string) => data.employees.filter(e => employedOn(e, date) && (!e.attendanceFrom || e.attendanceFrom <= date));
export function weekStart(date: string) { return shiftDate(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7)); }
export function assertDailyAttendance(data: Data, until: string, employeeId?: string) {
  if (!attendanceRequired(data, until)) return;
  const start = data.attendanceStartsOn || today();
  for (const employee of data.employees.filter(e => approvedEmployee(e) && (!employeeId || e.id === employeeId))) {
    const from = [start, employee.hiredOn, employee.attendanceFrom || start].sort().at(-1)!;
    const through = employee.departedOn && employee.departedOn < until ? employee.departedOn : until;
    for (let date = from; date <= through; date = shiftDate(date, 1)) {
      if (!data.attendance?.some(a => a.employeeId === employee.id && a.date === date)) throw new Error(`Renseignez la présence de ${employee.name} le ${date} avant de clôturer.`);
    }
    let week = weekStart(from);
    if (week < from) week = shiftDate(week, 7);
    for (; shiftDate(week, 6) <= through; week = shiftDate(week, 7)) {
      if ((data.attendance?.filter(a => a.employeeId === employee.id && a.date >= week && a.date <= shiftDate(week, 6) && a.status === 'rest').length || 0) > 1) throw new Error('Une seule journée de repos est autorisée du lundi au dimanche.');
    }
  }
}

export function validateAttendance(data: Data, employeeId: string, date: string, status: AttendanceStatus, replacingId?: string) {
  const employee = data.employees.find(e => e.id === employeeId);
  if (!employee || !employedOn(employee, date)) throw new Error('Cette serveuse n’est pas en service à cette date.');
  if (!['worked', 'rest', 'absent'].includes(status)) throw new Error('Choisissez une situation pour chaque serveuse.');
  if (status === 'rest' && employee.restDay !== weekdayOf(date)) throw new Error('Le repos doit correspondre au jour de repos habituel de cette serveuse.');
  if (isRestDay(employee, date)) {
    const validated = data.sheets.some(s => s.employeeId === employeeId && s.date === date && s.status === 'validated');
    if (status === 'absent' || (status === 'worked' && !validated)) throw new Error(`Jour de repos bloquant : ${employee.name} doit être en repos ce jour-là.`);
  }
  if (status !== 'worked' && data.sheets.some(s => s.employeeId === employeeId && s.date === date && s.status === 'validated')) throw new Error(`${employee.name} a des prises enregistrées : choisissez « A travaillé ».`);
  if (status === 'rest' && data.attendance?.some(a => a.id !== replacingId && a.employeeId === employeeId && a.status === 'rest' && weekStart(a.date) === weekStart(date))) throw new Error(`${employee.name} a déjà un jour de repos dans cette semaine (lundi à dimanche).`);
  if (data.payPeriods?.some(p => p.employeeId === employeeId && p.status === 'closed' && p.startsOn <= date && p.endsOn >= date)) throw new Error('Période de paie déjà clôturée : une correction de paie est nécessaire.');
}

export function recordAttendance(data: Data, date: string, rows: AttendanceInput[], profile: Profile, uid: () => string, now: string, requireAll = true) {
  if (rows.length > 500 || new Set(rows.map(r => r.employeeId)).size !== rows.length) throw new Error('Liste des présences invalide ou en double.');
  data.attendance ||= [];
  const roster = attendanceRoster(data, date);
  for (const row of rows) {
    const previous = data.attendance.find(a => a.employeeId === row.employeeId && a.date === date);
    if (previous) { if (previous.status !== row.status) throw new Error('Cette présence est déjà enregistrée. Une correction administrateur est nécessaire.'); continue; }
    if (!roster.some(e => e.id === row.employeeId)) throw new Error('Cette serveuse ne fait pas partie de l’effectif à pointer.');
    validateAttendance(data, row.employeeId, date, row.status);
    data.attendance.push({ id: uid(), employeeId: row.employeeId, date, status: row.status, author: profile.id, createdAt: now });
  }
  const missing = roster.filter(e => !data.attendance!.some(a => a.employeeId === e.id && a.date === date));
  if (requireAll && missing.length) throw new Error(`Renseignez la situation de chaque serveuse : ${missing.map(e => e.name).join(', ')}.`);
}
