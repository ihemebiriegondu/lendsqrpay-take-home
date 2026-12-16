import { config } from '../../config';
import { roundMoney } from '../../lib/money';

export function calculateTransferFee(amount: number): number {
  const { feeRate, feeMin, feeCap } = config.transfers;
  return roundMoney(Math.min(Math.max(amount * feeRate, feeMin), feeCap));
}
