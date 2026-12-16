import { db, type Executor } from '../../db/knex';
import { BusinessRuleError, NotFoundError } from '../../lib/errors';
import { generateReference } from '../../lib/ids';
import { roundMoney } from '../../lib/money';
import type { AuthenticatedUser } from '../auth/auth.types';
import { insertLedgerEntries } from '../wallets/ledger.repository';
import {
  creditWallet,
  debitWallet,
  findWalletByAccountNumber,
  lockWalletById,
} from '../wallets/wallet.repository';
import { calculateTransferFee } from './fees';
import type { CreateTransferInput } from './transfer.schemas';
import { clock } from '../../lib/clock';

export interface TransferReceipt {
  reference: string;
  amount: number;
  fee: number;
  totalDebited: number;
  recipient: { accountNumber: string };
  narration: string | null;
  balanceAfter: number;
  createdAt: string;
}

export async function createTransfer(
  user: AuthenticatedUser,
  input: CreateTransferInput,
  conn: Executor = db,
): Promise<TransferReceipt> {
  const amount = roundMoney(input.amount);
  const fee = calculateTransferFee(amount);
  const totalDebit = roundMoney(amount + fee);
  const narration = input.narration || null;

  const perform = async (trx: Executor): Promise<TransferReceipt> => {
    const recipient = await findWalletByAccountNumber(input.accountNumber, trx);
    if (!recipient || recipient.status !== 'active') {
      throw new NotFoundError('Recipient account');
    }
    if (recipient.id === user.walletId) {
      throw new BusinessRuleError('SELF_TRANSFER', 'You cannot transfer to your own wallet');
    }

    const [firstId, secondId] = [user.walletId, recipient.id].sort((a, b) => a - b);
    const first = await lockWalletById(firstId, trx);
    const second = await lockWalletById(secondId, trx);
    const sender = first?.id === user.walletId ? first : second;
    const receiver = first?.id === recipient.id ? first : second;

    if (!sender) {
      throw new NotFoundError('Wallet');
    }
    if (sender.status !== 'active') {
      throw new BusinessRuleError('WALLET_FROZEN', 'Your wallet is not active');
    }
    if (!receiver || receiver.status !== 'active') {
      throw new NotFoundError('Recipient account');
    }
    if (Number(sender.balance) < totalDebit) {
      throw new BusinessRuleError('INSUFFICIENT_FUNDS', 'Your balance is too low for this transfer');
    }

    const reference = generateReference('TRF');
    const balanceAfter = roundMoney(Number(sender.balance) - totalDebit);

    await debitWallet(sender.id, totalDebit, trx);
    await creditWallet(receiver.id, amount, trx);

    await insertLedgerEntries(
      [
        {
          wallet_id: sender.id,
          direction: 'debit',
          amount,
          category: 'transfer_out',
          reference,
          counterparty_wallet_id: receiver.id,
          narration,
        },
        {
          wallet_id: sender.id,
          direction: 'debit',
          amount: fee,
          category: 'transfer_fee',
          reference,
          counterparty_wallet_id: null,
          narration: 'Transfer fee',
        },
        {
          wallet_id: receiver.id,
          direction: 'credit',
          amount,
          category: 'transfer_in',
          reference,
          counterparty_wallet_id: sender.id,
          narration,
        },
      ],
      trx,
    );

    await trx('transfers').insert({
      reference,
      sender_wallet_id: sender.id,
      receiver_wallet_id: receiver.id,
      amount,
      fee,
      narration,
      status: 'completed',
    });

    return {
      reference,
      amount,
      fee,
      totalDebited: totalDebit,
      recipient: { accountNumber: receiver.account_number },
      narration,
      balanceAfter,
      createdAt: clock.now().toISOString(),
    };
  };

  if (isOpenTransaction(conn)) {
    return perform(conn);
  }
  return db.transaction(perform);
}

function isOpenTransaction(conn: Executor): boolean {
  return Boolean((conn as { isTransaction?: boolean }).isTransaction);
}
