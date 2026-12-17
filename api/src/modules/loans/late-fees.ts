import { addCalendarDays, isPastDue } from '../../lib/dates';
import { fromKobo, roundMoney, toKobo } from '../../lib/money';
import type { Instalment } from './loan.types';

export const LATE_FEE_DAILY_RATE = 0.005;
export const LATE_FEE_CAP_RATE = 0.2;

export interface PlannedLateFee {
  instalmentNumber: number;
  accruedOn: string;
  unpaidPrincipal: number;
  dailyRate: number;
  feeAmount: number;
}

export interface AccruedDays {
  total: number;
  dates: Set<string>;
}

// A payment from the previous API raised amountPaid and left the split empty.
// That gap is interest, then principal. It is not a fee.
export function explainInstalment(instalment: Instalment): Instalment {
  const lateFee = roundMoney(instalment.lateFee ?? 0);
  const lateFeePaid = roundMoney(instalment.lateFeePaid ?? 0);
  let interestPaid = roundMoney(instalment.interestPaid ?? 0);
  let principalPaid = roundMoney(instalment.principalPaid ?? 0);
  const contractualPaid = Math.min(roundMoney(instalment.amountPaid), roundMoney(instalment.amount));
  let gap = roundMoney(contractualPaid - interestPaid - principalPaid);
  if (gap > 0) {
    const toInterest = Math.min(gap, Math.max(0, roundMoney(instalment.interest - interestPaid)));
    interestPaid = roundMoney(interestPaid + toInterest);
    gap = roundMoney(gap - toInterest);
    const toPrincipal = Math.min(gap, Math.max(0, roundMoney(instalment.principal - principalPaid)));
    principalPaid = roundMoney(principalPaid + toPrincipal);
  }

  return { ...instalment, lateFee, lateFeePaid, interestPaid, principalPaid };
}

export function withAccruedFees(schedule: Instalment[], fees: Map<number, number>): Instalment[] {
  return schedule.map((instalment) => explainInstalment({ ...instalment, lateFee: fees.get(instalment.number) ?? 0 }));
}

export function unpaidLateFees(schedule: Instalment[]): number {
  return roundMoney(
    schedule.reduce((total, instalment) => {
      const explained = explainInstalment(instalment);
      return total + Math.max(0, roundMoney((explained.lateFee ?? 0) - (explained.lateFeePaid ?? 0)));
    }, 0),
  );
}

export function loanOutstanding(
  loan: { total_repayable: number; amount_paid: number },
  schedule: Instalment[],
): number {
  return roundMoney(loan.total_repayable - loan.amount_paid + unpaidLateFees(schedule));
}

export function stillOwed(instalment: Instalment): number {
  const explained = explainInstalment(instalment);
  const fee = Math.max(0, roundMoney((explained.lateFee ?? 0) - (explained.lateFeePaid ?? 0)));
  const interest = Math.max(0, roundMoney(explained.interest - (explained.interestPaid ?? 0)));
  const principal = Math.max(0, roundMoney(explained.principal - (explained.principalPaid ?? 0)));
  return roundMoney(fee + interest + principal);
}

export function pastDueBalance(schedule: Instalment[], now?: Date): number {
  return roundMoney(
    schedule
      .filter((instalment) => instalment.status !== 'paid' && isPastDue(instalment.dueDate, now))
      .reduce((total, instalment) => total + stillOwed(instalment), 0),
  );
}

export function dailyLateFee(unpaidPrincipal: number): number {
  if (unpaidPrincipal <= 0) return 0;
  return fromKobo(Math.round((toKobo(unpaidPrincipal) * 5) / 1000));
}

export function lateFeeCap(instalmentAmount: number): number {
  return fromKobo(Math.round((toKobo(instalmentAmount) * 20) / 100));
}

export function eachDayAfter(dueDate: string, today: string): string[] {
  const days: string[] = [];
  let cursor = addCalendarDays(dueDate, 1);
  while (cursor <= today) {
    days.push(cursor);
    cursor = addCalendarDays(cursor, 1);
  }
  return days;
}

function chargeForDay(unpaidPrincipal: number, already: number, cap: number): number {
  const room = roundMoney(cap - already);
  if (room <= 0) return 0;
  const raw = dailyLateFee(unpaidPrincipal);
  if (raw <= 0) return 0;
  return Math.min(raw, room);
}

export function planLateFees(schedule: Instalment[], already: Map<number, AccruedDays>, today: string): PlannedLateFee[] {
  const planned: PlannedLateFee[] = [];
  for (const raw of schedule) {
    const instalment = explainInstalment(raw);
    if (instalment.dueDate >= today) continue;
    const unpaidPrincipal = roundMoney(instalment.principal - (instalment.principalPaid ?? 0));
    if (unpaidPrincipal <= 0) continue;
    const cap = lateFeeCap(instalment.amount);
    const prior = already.get(instalment.number);
    let total = prior?.total ?? 0;
    const dates = prior?.dates ?? new Set<string>();
    for (const day of eachDayAfter(instalment.dueDate, today)) {
      if (dates.has(day)) continue;
      const feeAmount = chargeForDay(unpaidPrincipal, total, cap);
      if (feeAmount <= 0) break;
      planned.push({
        instalmentNumber: instalment.number,
        accruedOn: day,
        unpaidPrincipal,
        dailyRate: LATE_FEE_DAILY_RATE,
        feeAmount,
      });
      total = roundMoney(total + feeAmount);
    }
  }
  return planned;
}
