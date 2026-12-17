import { addCalendarDays } from '../../src/lib/dates';
import { planLateFees, type AccruedDays } from '../../src/modules/loans/late-fees';
import { allocateRepayment, buildLoanTerms } from '../../src/modules/loans/schedule';
import type { Instalment } from '../../src/modules/loans/loan.types';

function instalment(overrides: Partial<Instalment> = {}): Instalment {
  return {
    number: 1,
    dueDate: '2026-06-10',
    principal: 10_000,
    interest: 500,
    amount: 10_500,
    amountPaid: 0,
    status: 'pending',
    paidAt: null,
    ...overrides,
  };
}

function accrued(rows: { number: number; dates: string[]; fee: number }[]): Map<number, AccruedDays> {
  return new Map(
    rows.map((row) => [row.number, { total: row.fee, dates: new Set(row.dates) }]),
  );
}

describe('planLateFees', () => {
  it('charges nothing on the due date and one day from the next Lagos day', () => {
    const schedule = [instalment()];
    expect(planLateFees(schedule, new Map(), '2026-06-10')).toEqual([]);

    const nextDay = planLateFees(schedule, new Map(), '2026-06-11');
    expect(nextDay).toEqual([
      {
        instalmentNumber: 1,
        accruedOn: '2026-06-11',
        unpaidPrincipal: 10_000,
        dailyRate: 0.005,
        feeAmount: 50,
      },
    ]);
  });

  it('rounds each day half up to the kobo', () => {
    const [row] = planLateFees([instalment({ principal: 333.33, interest: 16.67, amount: 350 })], new Map(), '2026-06-11');
    expect(row?.feeAmount).toBe(1.67);
  });

  it('stops at 20% of the instalment amount', () => {
    const today = addCalendarDays('2026-06-10', 50);
    const rows = planLateFees([instalment()], new Map(), today);
    const total = rows.reduce((sum, row) => sum + row.feeAmount, 0);
    expect(total).toBe(2_100);
    expect(rows).toHaveLength(42);
  });

  it('plans nothing for a Lagos day that was already charged', () => {
    const first = planLateFees([instalment()], new Map(), '2026-06-12');
    const again = planLateFees(
      [instalment()],
      accrued([{ number: 1, dates: first.map((row) => row.accruedOn), fee: 100 }]),
      '2026-06-12',
    );
    expect(again).toEqual([]);
  });
});

describe('allocateRepayment fees', () => {
  it('takes the late fee, then interest, then principal, and leaves the next instalment', () => {
    const { schedule } = buildLoanTerms({
      principal: 20_000,
      tenureMonths: 2,
      monthlyInterestRate: 0.05,
      startDate: new Date('2026-06-01T10:00:00.000Z'),
    });
    const withFee = schedule.map((row, index) => (index === 0 ? { ...row, lateFee: 40 } : row));

    const feeOnly = allocateRepayment(withFee, 40, new Date('2026-06-12T10:00:00.000Z'));
    expect(feeOnly.feePaid).toBe(40);
    expect(feeOnly.interestPaid).toBe(0);
    expect(feeOnly.principalPaid).toBe(0);
    expect(feeOnly.schedule[0]).toMatchObject({ lateFeePaid: 40, amountPaid: 0, status: 'partially_paid' });
    expect(feeOnly.schedule[1]?.amountPaid).toBe(0);

    const rest = allocateRepayment(feeOnly.schedule, 1_500, new Date('2026-06-12T11:00:00.000Z'));
    expect(rest.feePaid).toBe(0);
    expect(rest.interestPaid).toBe(1_000);
    expect(rest.principalPaid).toBe(500);
    expect(rest.schedule[0]).toMatchObject({ interestPaid: 1_000, principalPaid: 500, amountPaid: 1_500 });
    expect(rest.schedule[1]?.amountPaid).toBe(0);
  });
});
