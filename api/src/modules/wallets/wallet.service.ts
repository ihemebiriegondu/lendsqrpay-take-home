import { NotFoundError } from '../../lib/errors';
import type { AuthenticatedUser } from '../auth/auth.types';
import { listLedgerEntries } from './ledger.repository';
import { findWalletById, findWalletOwner } from './wallet.repository';
import type { TransactionsQuery } from './wallet.schemas';

export async function getWalletSummary(user: AuthenticatedUser) {
  const wallet = await findWalletById(user.walletId);
  if (!wallet) {
    throw new NotFoundError('Wallet');
  }
  const owner = await findWalletOwner(wallet.id);
  return {
    id: wallet.id,
    accountNumber: wallet.account_number,
    accountName: owner ? `${owner.first_name} ${owner.last_name}` : null,
    balance: wallet.balance,
    currency: wallet.currency,
    status: wallet.status,
  };
}

export async function getWalletTransactions(user: AuthenticatedUser, query: TransactionsQuery) {
  const { rows, total } = await listLedgerEntries({
    walletId: user.walletId,
    page: query.page,
    limit: query.limit,
    sort: query.sort.toUpperCase(),
  });

  const items = rows.map((row) => ({
    id: row.id,
    direction: row.direction,
    amount: row.amount,
    category: row.category,
    reference: row.reference,
    narration: row.narration,
    counterparty: row.counterparty_account_number
      ? {
          name: `${row.counterparty_first_name} ${row.counterparty_last_name}`,
          accountNumber: row.counterparty_account_number,
        }
      : null,
    createdAt: row.created_at,
  }));

  return {
    items,
    pagination: { page: query.page, limit: query.limit, total, pages: Math.ceil(total / query.limit) },
  };
}
