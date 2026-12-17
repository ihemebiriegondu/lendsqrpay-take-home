import type { Knex } from 'knex';
import { db } from '../../db/knex';
import { clock } from '../../lib/clock';
import { lagosDateString } from '../../lib/dates';
import { BusinessRuleError, NotFoundError } from '../../lib/errors';
import { generateReference } from '../../lib/ids';
import { roundMoney } from '../../lib/money';
import type { AuthenticatedUser } from '../auth/auth.types';
import { accruedFeesForLoan } from '../loans/late-fee.repository';
import { loanOutstanding, withAccruedFees } from '../loans/late-fees';
import { presentLoanDetail, parseSchedule } from '../loans/loan.presenter';
import type { LoanRow } from '../loans/loan.types';
import { allocateRepayment, nextDueDate } from '../loans/schedule';
import type { RepaymentInput } from '../loans/loan.schemas';
import { insertLedgerEntries } from '../wallets/ledger.repository';
import { lockWalletById, setWalletBalance, type WalletRow } from '../wallets/wallet.repository';

export type RepaymentSource = 'manual' | 'auto_collect' | 'auto_repay';

export async function settleLoan(
  trx: Knex.Transaction,
  loan: LoanRow,
  wallet: WalletRow,
  amount: number,
  source: RepaymentSource,
  options: { skipDebit?: boolean; reference?: string } = {},
): Promise<string> {
  const paidAt = clock.now();
  const fees = await accruedFeesForLoan(loan.id, trx);
  const allocation = allocateRepayment(withAccruedFees(parseSchedule(loan.schedule), fees), amount, paidAt);
  const { schedule } = allocation;
  // amount_paid stays the original instalment. The fee is in this same debit, so the
  // ledger still matches the balance, and the fee stays out of total_repayable.
  const amountPaid = roundMoney(loan.amount_paid + allocation.interestPaid + allocation.principalPaid);
  const fullyRepaid = loanOutstanding({ total_repayable: loan.total_repayable, amount_paid: amountPaid }, schedule) <= 0;
  const upcoming = nextDueDate(schedule);
  const reference = options.reference ?? generateReference('RPY');
  const narration =
    source === 'auto_collect'
      ? `Auto-collection for loan ${loan.reference}`
      : source === 'auto_repay'
        ? `Auto-repay for loan ${loan.reference}`
        : `Repayment for loan ${loan.reference}`;

  if (!options.skipDebit) {
    await setWalletBalance(wallet.id, roundMoney(wallet.balance - amount), trx);
    await insertLedgerEntries(
      [
        {
          wallet_id: wallet.id,
          direction: 'debit',
          amount,
          category: 'loan_repayment',
          reference,
          narration,
        },
      ],
      trx,
    );
  }
  await trx('repayments').insert({
    reference,
    loan_id: loan.id,
    wallet_id: wallet.id,
    amount,
    source,
    fee_paid: allocation.feePaid,
    interest_paid: allocation.interestPaid,
    principal_paid: allocation.principalPaid,
  });

  const today = lagosDateString(paidAt);
  const status = fullyRepaid ? 'closed' : loan.status === 'overdue' && upcoming && upcoming > today ? 'active' : loan.status;
  await trx('loans')
    .where({ id: loan.id })
    .update({
      schedule: JSON.stringify(schedule),
      amount_paid: amountPaid,
      next_due_date: fullyRepaid ? null : upcoming,
      status,
      closed_at: fullyRepaid ? paidAt : null,
    });

  return reference;
}

export async function repayLoan(user: AuthenticatedUser, loanId: number, input: RepaymentInput) {
  return db.transaction(async (trx) => {
    const loan = await trx<LoanRow>('loans').where({ id: loanId, user_id: user.id }).first();
    if (!loan) {
      throw new NotFoundError('Loan');
    }

    // Wallet first, then the loan. Salary funding already locks the wallet
    // before it locks an overdue loan, and the other way around deadlocks.
    const wallet = await lockWalletById(loan.wallet_id, trx);
    if (!wallet) {
      throw new NotFoundError('Wallet');
    }

    const locked = await trx<LoanRow>('loans').where({ id: loanId, user_id: user.id }).forUpdate().first();
    if (!locked) {
      throw new NotFoundError('Loan');
    }
    if (locked.status === 'closed') {
      throw new BusinessRuleError('LOAN_CLOSED', 'This loan is already fully repaid');
    }

    const outstanding = loanOutstanding(
      locked,
      withAccruedFees(parseSchedule(locked.schedule), await accruedFeesForLoan(locked.id, trx)),
    );
    if (input.amount > outstanding) {
      throw new BusinessRuleError('OVERPAYMENT', `You only owe NGN ${outstanding.toFixed(2)} on this loan`);
    }
    if (wallet.balance < input.amount) {
      throw new BusinessRuleError('INSUFFICIENT_FUNDS', 'Your wallet balance is too low for this repayment');
    }

    const reference = await settleLoan(trx, locked, wallet, input.amount, 'manual');
    const updated = await trx<LoanRow>('loans').where({ id: locked.id }).first();
    const fees = await accruedFeesForLoan(locked.id, trx);
    return { reference, amount: input.amount, loan: presentLoanDetail(updated as LoanRow, fees) };
  });
}
