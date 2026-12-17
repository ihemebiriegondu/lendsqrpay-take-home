import { isPastDue, toDateString } from '../../lib/dates';
import { clock } from '../../lib/clock';
import { loanOutstanding, withAccruedFees } from './late-fees';
import type { Instalment, LoanRow } from './loan.types';

export function parseSchedule(schedule: LoanRow['schedule']): Instalment[] {
  return typeof schedule === 'string' ? (JSON.parse(schedule) as Instalment[]) : schedule;
}

export function normaliseDate(value: string | Date | null): string | null {
  if (!value) {
    return null;
  }
  return value instanceof Date ? toDateString(value) : value;
}

export function presentLoanSummary(loan: LoanRow, fees: Map<number, number> = new Map()) {
  const schedule = withAccruedFees(parseSchedule(loan.schedule), fees);
  return {
    id: loan.id,
    reference: loan.reference,
    principal: loan.principal,
    totalRepayable: loan.total_repayable,
    amountPaid: loan.amount_paid,
    outstanding: loanOutstanding(loan, schedule),
    tenureMonths: loan.tenure_months,
    status: loan.status,
    nextDueDate: normaliseDate(loan.next_due_date),
    disbursedAt: loan.disbursed_at,
  };
}

export function presentLoanDetail(loan: LoanRow, fees: Map<number, number> = new Map(), now: Date = clock.now()) {
  const schedule = withAccruedFees(parseSchedule(loan.schedule), fees);
  return {
    ...presentLoanSummary(loan, fees),
    interestRate: loan.interest_rate,
    interest: loan.interest,
    closedAt: loan.closed_at,
    schedule: schedule.map((instalment) => ({
      ...instalment,
      overdue: instalment.status !== 'paid' && isPastDue(instalment.dueDate, now),
    })),
  };
}
