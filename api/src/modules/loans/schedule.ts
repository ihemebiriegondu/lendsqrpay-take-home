import { addMonths, toDateString } from '../../lib/dates';
import { fromKobo, roundMoney, toKobo } from '../../lib/money';
import { explainInstalment, stillOwed } from './late-fees';
import type { Instalment } from './loan.types';

export interface LoanTermsInput {
  principal: number;
  tenureMonths: number;
  monthlyInterestRate: number;
  startDate: Date;
}

export interface LoanTerms {
  principal: number;
  interestRate: number;
  interest: number;
  totalRepayable: number;
  schedule: Instalment[];
}

export function buildLoanTerms({ principal, tenureMonths, monthlyInterestRate, startDate }: LoanTermsInput): LoanTerms {
  const interest = roundMoney(principal * monthlyInterestRate * tenureMonths);
  const totalRepayable = roundMoney(principal + interest);

  return {
    principal,
    interestRate: monthlyInterestRate,
    interest,
    totalRepayable,
    schedule: buildRepaymentSchedule({ principal, interest, tenureMonths, startDate }),
  };
}

export function buildRepaymentSchedule({
  principal,
  interest,
  tenureMonths,
  startDate,
}: {
  principal: number;
  interest: number;
  tenureMonths: number;
  startDate: Date;
}): Instalment[] {
  const principalKobo = toKobo(principal);
  const interestKobo = toKobo(interest);
  const principalBase = Math.floor(principalKobo / tenureMonths);
  const interestBase = Math.floor(interestKobo / tenureMonths);
  // Rounding every row on its own drops or adds a kobo. The leftover sits on the last instalment.
  const principalRemainder = principalKobo - principalBase * tenureMonths;
  const interestRemainder = interestKobo - interestBase * tenureMonths;

  return Array.from({ length: tenureMonths }, (_, index) => {
    const last = index === tenureMonths - 1;
    const principalPart = principalBase + (last ? principalRemainder : 0);
    const interestPart = interestBase + (last ? interestRemainder : 0);
    return {
      number: index + 1,
      dueDate: toDateString(addMonths(startDate, index + 1)),
      principal: fromKobo(principalPart),
      interest: fromKobo(interestPart),
      amount: fromKobo(principalPart + interestPart),
      amountPaid: 0,
      status: 'pending' as const,
      paidAt: null,
    };
  });
}

export function outstandingOnSchedule(schedule: Instalment[]): number {
  return roundMoney(schedule.reduce((total, instalment) => total + (instalment.amount - instalment.amountPaid), 0));
}

export function allocateRepayment(
  schedule: Instalment[],
  amount: number,
  paidAt: Date,
): { schedule: Instalment[]; allocated: number; feePaid: number; interestPaid: number; principalPaid: number } {
  let remaining = amount;
  let feePaid = 0;
  let interestPaidTotal = 0;
  let principalPaidTotal = 0;

  const updated = schedule.map((raw) => {
    const instalment = explainInstalment(raw);
    if (remaining <= 0 || stillOwed(instalment) <= 0) {
      return instalment;
    }

    const take = (owed: number): number => {
      const applied = Math.min(Math.max(roundMoney(owed), 0), remaining);
      remaining = roundMoney(remaining - applied);
      return applied;
    };

    const fee = take((instalment.lateFee ?? 0) - (instalment.lateFeePaid ?? 0));
    const interest = take(instalment.interest - (instalment.interestPaid ?? 0));
    const principal = take(instalment.principal - (instalment.principalPaid ?? 0));
    feePaid = roundMoney(feePaid + fee);
    interestPaidTotal = roundMoney(interestPaidTotal + interest);
    principalPaidTotal = roundMoney(principalPaidTotal + principal);

    const lateFeePaid = roundMoney((instalment.lateFeePaid ?? 0) + fee);
    const interestPaid = roundMoney((instalment.interestPaid ?? 0) + interest);
    const principalPaid = roundMoney((instalment.principalPaid ?? 0) + principal);
    const next: Instalment = {
      ...instalment,
      lateFeePaid,
      interestPaid,
      principalPaid,
      amountPaid: roundMoney(interestPaid + principalPaid),
    };
    const settled = stillOwed(next) <= 0;
    return {
      ...next,
      status: settled ? ('paid' as const) : ('partially_paid' as const),
      paidAt: settled ? paidAt.toISOString() : instalment.paidAt,
    };
  });

  return {
    schedule: updated,
    allocated: roundMoney(amount - remaining),
    feePaid,
    interestPaid: interestPaidTotal,
    principalPaid: principalPaidTotal,
  };
}

export function nextDueDate(schedule: Instalment[]): string | null {
  return schedule.find((instalment) => instalment.status !== 'paid')?.dueDate ?? null;
}
