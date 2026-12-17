import { db, type Executor } from '../../db/knex';
import { roundMoney } from '../../lib/money';

export async function accruedFeesForLoans(
  loanIds: number[],
  executor: Executor = db,
): Promise<Map<number, Map<number, number>>> {
  const grouped = new Map<number, Map<number, number>>();
  if (loanIds.length === 0) return grouped;

  const rows = (await executor('late_fee_accruals')
    .whereIn('loan_id', loanIds)
    .groupBy('loan_id', 'instalment_number')
    .select('loan_id', 'instalment_number')
    .sum({ total: 'fee_amount' })) as Array<{ loan_id: number; instalment_number: number; total: number | string }>;

  for (const row of rows) {
    const loanId = Number(row.loan_id);
    const instalmentNumber = Number(row.instalment_number);
    const fees = grouped.get(loanId) ?? new Map<number, number>();
    fees.set(instalmentNumber, roundMoney(Number(row.total)));
    grouped.set(loanId, fees);
  }
  return grouped;
}

export async function accruedFeesForLoan(loanId: number, executor: Executor = db): Promise<Map<number, number>> {
  const grouped = await accruedFeesForLoans([loanId], executor);
  return grouped.get(loanId) ?? new Map();
}
