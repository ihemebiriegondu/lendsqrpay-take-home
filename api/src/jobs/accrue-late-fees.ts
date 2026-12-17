import { db } from '../db/knex';
import { clock } from '../lib/clock';
import { lagosDateString } from '../lib/dates';
import { roundMoney } from '../lib/money';
import { accruedFeesForLoan } from '../modules/loans/late-fee.repository';
import { planLateFees, withAccruedFees, type AccruedDays } from '../modules/loans/late-fees';
import { parseSchedule } from '../modules/loans/loan.presenter';
import type { LoanRow } from '../modules/loans/loan.types';

export interface AccrueLateFeesResult {
  loans: number;
  charged: number;
}

function dayKey(value: string | Date): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

async function accrueOne(loanId: number, today: string): Promise<number> {
  return db.transaction(async (trx) => {
    const loan = await trx<LoanRow>('loans').where({ id: loanId }).forUpdate().first();
    if (!loan || loan.status === 'closed') return 0;

    const existing = await trx('late_fee_accruals')
      .where({ loan_id: loanId })
      .select('instalment_number', 'accrued_on', 'fee_amount');
    const already = new Map<number, AccruedDays>();
    for (const row of existing) {
      const number = Number(row.instalment_number);
      const bucket = already.get(number) ?? { total: 0, dates: new Set<string>() };
      bucket.total = roundMoney(bucket.total + Number(row.fee_amount));
      bucket.dates.add(dayKey(row.accrued_on));
      already.set(number, bucket);
    }

    const planned = planLateFees(parseSchedule(loan.schedule), already, today);
    if (planned.length === 0) return 0;

    const before = existing.length;
    // One row per instalment per Lagos day. A second run inserts nothing.
    await trx('late_fee_accruals')
      .insert(
        planned.map((row) => ({
          loan_id: loanId,
          instalment_number: row.instalmentNumber,
          accrued_on: row.accruedOn,
          unpaid_principal: row.unpaidPrincipal,
          daily_rate: row.dailyRate,
          fee_amount: row.feeAmount,
        })),
      )
      .onConflict(['loan_id', 'instalment_number', 'accrued_on'])
      .ignore();

    const [{ n }] = await trx('late_fee_accruals').where({ loan_id: loanId }).count({ n: '*' });
    const inserted = Number(n) - before;
    if (inserted <= 0) return 0;

    const fees = await accruedFeesForLoan(loanId, trx);
    const schedule = withAccruedFees(parseSchedule(loan.schedule), fees);
    await trx('loans').where({ id: loanId }).update({ schedule: JSON.stringify(schedule) });
    return inserted;
  });
}

export async function accrueLateFees(now: Date = clock.now()): Promise<AccrueLateFeesResult> {
  const today = lagosDateString(now);
  let lastId = 0;
  let loans = 0;
  let charged = 0;

  for (;;) {
    const batch = await db<LoanRow>('loans')
      .whereIn('status', ['active', 'overdue'])
      .whereNotNull('next_due_date')
      .where('next_due_date', '<', today)
      .where('id', '>', lastId)
      .orderBy('id', 'asc')
      .limit(100)
      .select('id');
    if (batch.length === 0) break;

    for (const loan of batch) {
      const added = await accrueOne(Number(loan.id), today);
      charged += added;
      if (added > 0) loans += 1;
    }
    lastId = Number(batch[batch.length - 1]?.id);
  }

  return { loans, charged };
}
