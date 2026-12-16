import { db, type Executor } from '../../db/knex';

export type LedgerCategory =
  | 'funding'
  | 'transfer_in'
  | 'transfer_out'
  | 'transfer_fee'
  | 'loan_disbursement'
  | 'loan_repayment';

export interface LedgerEntryInput {
  wallet_id: number;
  direction: 'credit' | 'debit';
  amount: number;
  category: LedgerCategory;
  reference: string;
  counterparty_wallet_id?: number | null;
  narration?: string | null;
}

export interface LedgerEntryRow extends Required<LedgerEntryInput> {
  id: number;
  created_at: Date;
}

export interface LedgerPageRow extends LedgerEntryRow {
  counterparty_first_name: string | null;
  counterparty_last_name: string | null;
  counterparty_account_number: string | null;
}

export async function insertLedgerEntries(entries: LedgerEntryInput[], conn: Executor = db): Promise<void> {
  if (entries.length === 0) {
    return;
  }
  await conn('ledger_entries').insert(entries);
}

export interface LedgerPageQuery {
  walletId: number;
  page: number;
  limit: number;
  sort: string;
}

export async function listLedgerEntries({ walletId, page, limit, sort }: LedgerPageQuery) {
  const direction = sort === 'ASC' ? 'asc' : 'desc';
  const rows = await db<LedgerPageRow>('ledger_entries as le')
    .leftJoin('wallets as cw', 'cw.id', 'le.counterparty_wallet_id')
    .leftJoin('users as cu', 'cu.id', 'cw.user_id')
    .where('le.wallet_id', walletId)
    .orderBy('le.created_at', direction)
    .orderBy('le.id', direction)
    .limit(limit)
    .offset((page - 1) * limit)
    .select(
      'le.id',
      'le.direction',
      'le.amount',
      'le.category',
      'le.reference',
      'le.counterparty_wallet_id',
      'le.narration',
      'le.created_at',
      'cu.first_name as counterparty_first_name',
      'cu.last_name as counterparty_last_name',
      'cw.account_number as counterparty_account_number',
    );

  const countRow = await db('ledger_entries').where('wallet_id', walletId).count<{ total: number }[]>({ total: '*' });

  return { rows, total: Number(countRow[0]?.total ?? 0) };
}
