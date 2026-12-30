export type Role = 'admin' | 'manager' | 'pending';
export type Page = 'dashboard' | 'daily' | 'team' | 'products' | 'stock' | 'manager' | 'debts' | 'punishments' | 'payroll' | 'reports' | 'settings' | 'corrections';
export type DebtKind = 'shortage' | 'credit' | 'advance' | 'other';
export interface Profile { id: string; name: string; role: Role }
export interface Employee {
  id: string; name: string; phone: string; sponsor: string; hiredOn: string;
  salary: number; status: 'active' | 'departed'; departedOn?: string; departureReason?: string;
  color: string; restDay: number; paymentDelayDays?: number | null;
  approvalStatus?: 'approved' | 'pending' | 'rejected'; requestedBy?: string; approvedBy?: string;
  approvedAt?: string; rejectionReason?: string; attendanceFrom?: string;
  releaseStatus?: 'pending' | 'approved' | 'rejected'; releaseRequestedOn?: string; releaseReason?: string;
  releaseRequestedBy?: string; releaseDecidedBy?: string; releaseDecidedAt?: string; releaseRejectionReason?: string;
}
export type AttendanceStatus = 'worked' | 'rest' | 'absent';
export interface Attendance { id: string; employeeId: string; date: string; status: AttendanceStatus; author: string; createdAt: string; reason?: string }
export interface AttendanceInput { employeeId: string; status: AttendanceStatus }
export interface Product {
  id: string; name: string; category: 'Locale' | 'Importée' | 'Sans alcool' | 'Autre';
  pack: number; cost: number; price: number; threshold: number; stock: number;
  stockUnit?: 'case' | 'bottle';
  family?: 'sobebra' | 'other'; casePrice?: number; priceQuantity?: number;
  reserveStock?: number | null;
}
export interface ClientCredit { client: string; contact: string; amount: number }
export interface SaleLine { productId: string; received: number; sold: number; price: number; priceQuantity?: number; cost: number; casesSold?: number; casePrice?: number; amount?: number }
export interface Sheet {
  id: string; date: string; employeeId: string; lines: SaleLine[];
  cash: number; momo: number; expense: number; expenseNote: string; deposit: number;
  credit: number; client: string; note: string; shortage: number;
  status: 'validated' | 'reversed'; createdAt: string; reversalReason?: string;
  shortageBasis?: 'sold' | 'received' | 'amount';
  mode?: 'amount' | 'products'; merchandiseValue?: number; importedValue?: number | null;
  managerId?: string; clientCredits?: ClientCredit[];
  managerAssignment?: 'connected';
  collectionStatus?: 'pending' | 'recorded';
  collectionSheetId?: string;
  sobebraValue?: number; otherValue?: number;
  entrySource?: 'daily_receipt';
}
export interface Debt {
  id: string; employeeId: string; date: string; kind: DebtKind;
  amount: number; balance: number; note: string; sheetId?: string;
  managerId?: string; managerInventoryId?: string;
}
export interface Settlement { id: string; debtId: string; amount: number; date: string; method: 'cash' | 'momo' | 'payroll' | 'reversal'; note: string }
export type ConsignmentStatus = 'pending' | 'withdrawn' | 'cancelled';
/**
 * Approbation par l'administrateur après constatation : le gérant enregistre
 * une casse/fuite ou une consignation, ses effets sont provisoires mais
 * immédiats (stock, responsabilité, argent du point), affichés « en attente
 * d'approbation ». L'administrateur approuve (statut seul) ou rejette avec
 * motif (effets annulés proprement, historique conservé). Un enregistrement
 * de l'administrateur est approuvé d'emblée. Un ancien enregistrement sans
 * ce champ est traité comme approuvé partout.
 */
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export interface ApprovalFields {
  approvalStatus?: ApprovalStatus; decidedBy?: string; decidedAt?: string; decisionReason?: string;
}
/**
 * Boissons consignées : bouteilles payées (ou à payer au retrait) laissées
 * au comptoir au nom d'un client, servies par une serveuse nommée.
 * En attente, elles restent physiquement au bar, identifiées « consignées »,
 * et ne sont plus disponibles à la vente. Payées, leur valeur est déjà
 * sortie de la responsabilité du gérant ; à payer, elle y reste jusqu'au
 * retrait. Jamais comptées comme une vente de produit.
 */
export interface Consignment extends ApprovalFields {
  id: string; productId: string; quantity: number; clientName: string;
  employeeId: string; managerId: string; date: string; createdAt: string;
  paid: boolean; amount: number; family: 'sobebra' | 'other';
  price: number; priceQuantity?: number; pack?: number; casePrice?: number;
  status: ConsignmentStatus; note?: string; createdBy?: string;
  withdrawnOn?: string; withdrawnAt?: string; withdrawnByEmployeeId?: string; withdrawnBy?: string;
  cancelledOn?: string; cancelledAt?: string; cancellationReason?: string;
}
export type LossReason = 'casse' | 'fuite';
export type LossSource = 'reserve' | 'counter';
export interface Movement extends ApprovalFields {
  id: string; date: string; productId: string; quantity: number;
  type: 'supply' | 'issue' | 'inventory' | 'reversal' | 'loss' | 'consignment'; note: string; sheetId?: string; recordedAt?: string;
  lossReason?: LossReason; lossSource?: LossSource; managerId?: string;
  costAmount?: number; saleAmount?: number; createdBy?: string; consignmentId?: string;
}
export interface Payroll {
  id: string; employeeId: string; month: string; base: number; bonus: number;
  deductions: number; net: number; paidOn: string; allocations: { debtId: string; amount: number }[];
}
export interface Audit { id: string; date: string; actor: string; action: string; detail: string }
export interface ProductSalesEntry { productId: string; name?: string; date?: string; sold: number; casesSold?: number; price: number; priceQuantity?: number; cost: number; casePrice?: number | null; amount: number; costAmount?: number }
export interface DailyProductTotal extends ProductSalesEntry { name: string }
export interface Closure { id: string; date: string; closedAt: string; note: string; productTotals?: DailyProductTotal[] }
export interface DailyManagerPoint { id: string; managerId: string; date: string; total: number; sobebra: number; other: number; cash: number; momo: number; shortage: number; credit: number; note: string; createdAt: string }
export interface DailyEmployeeInput { id: string; date: string; employeeId: string; status: AttendanceStatus; cash: number; momo: number; shortage: number; clientCredits: ClientCredit[] }
export interface CustodyLine { productId: string; quantity: number; price: number; priceQuantity?: number; stockUnit: 'case' | 'bottle'; pack?: number; casePrice?: number | null; amount?: number }
export interface ManagerEntry {
  id: string; managerId: string; date: string; kind: 'entrust' | 'sales' | 'collection' | 'deposit' | 'repayment' | 'reversal' | 'family_allocation' | 'loss' | 'inventory_adjustment' | 'consignment';
  merchandiseDelta: number; cashDelta: number; momoDelta: number; employeeDebt: number;
  note: string; sheetId?: string; reversalOf?: string; lines?: CustodyLine[];
  sobebraDelta?: number; otherDelta?: number;
  reserveTracked?: boolean;
}
export interface ManagerInventory { id: string; managerId: string; date: string; expected: number; actual: number; gap: number; note: string;
  expectedSobebra?: number; expectedOther?: number; actualSobebra?: number; actualOther?: number;
  shortage?: number; surplus?: number; debtId?: string; employeeId?: string; validated?: boolean }
export interface Settings {
  barName: string; location: string; shortageAlert: number; debtLimit: number;
  advanceLimit: number; deductionCap: number; creditAllowed: boolean;
  paymentDelayDays?: number;
}
export interface StockReceipt { id: string; productId: string; date: string; quantity: number; purchaseAmount: number; supplier: string; reference: string; cost: number; price: number; priceQuantity?: number; createdAt: string }
export interface InventoryLine { productId: string; opening: number; supplies: number; losses?: number; consignmentWithdrawals?: number; consigned?: number; counted: number; sold: number; declared: number; gap: number; cost: number; price: number; priceQuantity?: number; openingAt: string;previousStock?:number;baselineQuantity?:number }
export interface Inventory { id: string; date: string; kind: 'initial' | 'periodic'; note: string; createdAt: string; lines: InventoryLine[] }
export interface InventoryBaseline { productId: string; quantity: number; at: string }
export interface Punishment { id: string; employeeId: string; date: string; kind: 'warning' | 'fine' | 'suspension'; reason: string; amount: number; month: string; startsOn?: string; endsOn?: string; status: 'proposed' | 'validated' | 'cancelled'; author: string; createdAt: string; validatedBy?: string; validatedAt?: string; cancellationReason?: string; cancelledBy?: string; cancelledAt?: string; debtId?: string }
export interface UnpaidAbsence { id: string; employeeId: string; startsOn: string; endsOn: string; reason: string }
export interface PayAdjustment { id: string; employeeId: string; month: string; amount: number; reason: string; sourceId: string; originPeriodId?: string }
export interface PayReservation { debtId: string; amount: number; repaidExternally: number; settled: number;recoveredAfterPayment?:number; kind: DebtKind | 'fine'; note: string }
export interface DebtRecovery {id:string;debtId:string;periodId:string;amount:number;date:string;method:'cash'|'momo';note:string}
export interface PayPeriod { id: string; employeeId: string; month: string; startsOn: string; endsOn: string; scheduledOn: string; delayDays: number; status: 'open' | 'closed'; monthlySalary: number; base: number; bonus: number; daysWorked: number; unpaidDays: number; suspensionDays: number; deductions: number; adjustments: number; net: number; closedAt?: string; reservations: PayReservation[]; adjustmentIds: string[]; dailyAbsenceDays?: number; dailyAbsenceAmount?: number }
export interface SalaryPayment { id: string; periodId: string; amount: number; date: string; method: 'cash' | 'momo'; author: string }
export interface PayCorrection { id: string; periodId: string; previousSlipId: string; reversalAmount: number; replacementAmount: number; reason: string; createdAt: string }
export interface PayslipSnapshot { employee: Employee; period: PayPeriod; effectiveNet: number; paid: number; remaining: number; actualPaidOn?: string; payments: SalaryPayment[]; sales: number; cash: number; momo: number; debts: Debt[]; paidHistory: { period: string; amount: number; date: string }[]; corrections: PayCorrection[]; adjustmentDetails: PayAdjustment[];organization?:{barName:string;location:string};punishments?:Punishment[]; attendance?: { date: string; status: AttendanceStatus; reason?: string }[] }
export interface StockReversal { id:string;receiptId?:string;inventoryId?:string;reason:string;date:string }
export interface Payslip { id: string; number: string; periodId: string; previousSlipId?: string; reason: string; createdAt: string; snapshot: PayslipSnapshot; archived?: boolean }
export interface Data {
  correctionVersion?: number;
  reserveVersion?: number;
  lossVersion?: number;
  inventoryCycleVersion?: number;
  consignmentVersion?: number;
  approvalVersion?: number;
  deletionVersion?: number;
  consignments?: Consignment[];
  operations?: OperationRecord[];
  payslipArchives?: Payslip[];
  securityVersion?: number;
  pendingOperations?: number;
  calculationVersion?: number;
  featureVersion?: number;
  dailyProductReportVersion?: number;
  pricingVersion?: number;
  connectedManagerVersion?: number;
  dailyCollectionVersion?: number;
  dailyControlVersion?: number; attendanceStartsOn?: string; attendance?: Attendance[];
  dailyReceiptVersion?: number; dailyReceiptStartsOn?: string; dailyManagerPoints?: DailyManagerPoint[];
  employees: Employee[]; products: Product[]; sheets: Sheet[]; debts: Debt[];
  settlements: Settlement[]; movements: Movement[]; payrolls: Payroll[];
  audit: Audit[]; closures: Closure[]; settings: Settings;
  managerLedger: ManagerEntry[]; managerInventories: ManagerInventory[];
  stockReceipts?: StockReceipt[]; inventories?: Inventory[]; inventoryBaselines?: InventoryBaseline[];
  stockReversals?:StockReversal[];
  punishments?: Punishment[]; absences?: UnpaidAbsence[]; payAdjustments?: PayAdjustment[];
  payPeriods?: PayPeriod[]; salaryPayments?: SalaryPayment[]; payCorrections?: PayCorrection[]; payslips?: Payslip[];
  debtRecoveries?:DebtRecovery[];
}
export type Command =
  | { type: 'operation.edit'; payload: { id: string; version: number; reason: string; payload: Record<string, unknown> } }
  | { type: 'operation.delete'; payload: { id: string; version: number; reason: string } }
  | { type: 'day.employee'; payload: DailyEmployeeInput }
  | { type: 'day.finalize'; payload: { id: string; date: string; managerId: string; other: number; note: string } }
  | { type: 'sheet.issue'; payload: { id: string; date: string; employeeId: string; merchandiseValue: number; sobebraValue?: number; otherValue?: number } }
  | { type: 'employee.create'; payload: Employee }
  | { type: 'employee.approve'; payload: { id: string; salary: number; hiredOn: string } }
  | { type: 'employee.reject'; payload: { id: string; reason: string } }
  | { type: 'attendance.correct'; payload: { id: string; status: AttendanceStatus; reason: string } }
  | { type: 'employee.depart'; payload: { id: string; date: string; reason: string } }
  | { type: 'employee.depart.approve'; payload: { id: string } }
  | { type: 'employee.depart.reject'; payload: { id: string; reason: string } }
  | { type: 'employee.salary'; payload: { id: string; salary: number } }
  | { type: 'product.create'; payload: Product }
  | { type: 'product.update'; payload: Product }
  | { type: 'stock.supply'; payload: { id?:string;productId: string; quantity: number; note: string; date: string; purchaseAmount?: number; supplier?: string; reference?: string } }
  | { type: 'stock.inventory'; payload: { productId: string; actual: number; note: string; date: string } }
  | { type: 'stock.reserve'; payload: { productId: string; actual: number; note: string; date: string } }
  | { type: 'stock.loss'; payload: { id: string; productId: string; quantity: number; reason: LossReason; source: LossSource; managerId?: string; note: string; date: string } }
  | { type: 'consignment.create'; payload: { id: string; productId: string; quantity: number; clientName: string; employeeId: string; managerId?: string; date: string; paid: boolean; note?: string } }
  | { type: 'consignment.withdraw'; payload: { id: string; employeeId: string; date: string } }
  | { type: 'consignment.cancel'; payload: { id: string; date: string; reason: string } }
  | { type: 'stock.loss.decide'; payload: { id: string; decision: 'approved' | 'rejected'; reason?: string } }
  | { type: 'consignment.decide'; payload: { id: string; decision: 'approved' | 'rejected'; reason?: string } }
  | { type: 'inventory.record'; payload: { id: string; date: string; kind: Inventory['kind']; note: string; lines: { productId: string; actual: number }[] } }
  | {type:'stock.receipt.reverse'|'inventory.reverse';payload:{id:string;reason:string}}
  | { type: 'punishment.propose'; payload: Omit<Punishment, 'status' | 'author' | 'createdAt'> }
  | { type: 'punishment.validate'; payload: { id: string } }
  | { type: 'punishment.cancel'; payload: { id: string; reason: string } }
  | { type: 'employee.pay-delay'; payload: { id: string; days: number | null } }
  | { type: 'absence.create'; payload: UnpaidAbsence }
  | { type: 'payroll.open'; payload: { id: string; employeeId: string; month: string } }
  | { type: 'payroll.close'; payload: { id: string; bonus: number } }
  | { type: 'payroll.payment'; payload: { id: string; periodId: string; amount: number; date: string; method: 'cash' | 'momo' } }
  | { type: 'payroll.correct'; payload: { id: string; net: number; reason: string } }
  | { type: 'sheet.create'; payload: Sheet }
  | { type: 'sheet.reverse'; payload: { id: string; reason: string } }
  | { type: 'debt.create'; payload: Debt }
  | { type: 'debt.settle'; payload: { id: string; amount: number; method: 'cash' | 'momo'; note: string; date: string } }
  | { type: 'payroll.pay'; payload: { employeeId: string; month: string; bonus: number } }
  | { type: 'day.close'; payload: { date: string; note: string; productTotals?: { productId: string; sold: number; casesSold: number }[]; collections?: SheetCollection[]; attendance?: AttendanceInput[] } }
  | { type: 'day.products'; payload: { date: string; productTotals: { productId: string; sold: number; casesSold: number }[] } }
  | { type: 'settings.update'; payload: Settings }
  | { type: 'profile.role'; payload: { id: string; role: Role } }
  | { type: 'employee.delete'; payload: { id: string; reason: string } }
  | { type: 'profile.delete'; payload: { id: string; reason: string } }
  | CustodyCommand;
export type CustodyCommand =
  | { type: 'manager.allocate'; payload: { id: string; managerId: string; date: string; expected: number; sobebra: number; other: number; note: string } }
  | { type: 'manager.entrust'; payload: { id: string; managerId: string; date: string; lines: { productId: string; quantity: number }[]; note: string } }
  | { type: 'manager.deposit'; payload: { id: string; managerId: string; date: string; amount: number; method: 'cash' | 'momo'; note: string } }
  | { type: 'manager.inventory'; payload: { id: string; managerId: string; date: string; actual: number; note: string;
      chargeShortage?: boolean; actualSobebra?: number; actualOther?: number; employeeId?: string } }
  | { type: 'manager.reverse'; payload: { id: string; reason: string } };
export interface DebtReference { sheetId: string;punishmentId?:string; kind: DebtKind; amount: number; note: string; index: number }
export interface SheetCollection { employeeId: string; managerId?: string; cash: number; momo: number; expense: number; expenseNote: string; clientCredits: ClientCredit[] }
export interface QueuedCommand {
  id: string; command: Command; createdAt: string; error?: string;
  debtReference?: DebtReference;
  // Persist the exact request before sending it, including resolved server IDs.
  serverCommand?: Command;
}
export type BusinessCommand = Exclude<Command, { type: 'operation.edit' | 'operation.delete' }>;
export interface OperationRevision { version: number; author: string; changedAt: string; reason: string; before: BusinessCommand; after?: BusinessCommand | null }
export interface OperationRecord { id: string; author: string; command: BusinessCommand; createdAt: string; expiresAt?: string; version: number; deleted: boolean; revisions: OperationRevision[] }
export interface LocalOperation extends OperationRecord { beforeData?: Data; generatedIds?: string[] }
