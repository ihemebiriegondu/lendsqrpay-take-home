# Fixes

## LP-101

Root cause: `createTransfer` credited the recipient on the pool connection, outside the transaction that wrote the ledger and the sender balance. When that transaction rolled back, the recipient kept the credit and the ledger did not. The sender balance was also replaced with a computed number, so a fee that was not already a whole kobo could leave the stored balance off the ledger lines.

Why this fix: the debit, the credit, and the ledger rows now use the same rounded amounts inside one transaction, and the two wallets are locked in id order. A job that later rewrites `wallets.balance` from the ledger would only hide the next failed transfer, and it would race with a credit that had already committed on the other connection.

Data already wrong: the seeded snapshot stands in for production. Nine wallets have a balance with no matching ledger entry, and the gap is NGN 18,450.00 in total. The ledger is the record of money that moved, so the repair sets each drifted balance back to its ledger sum. Run it after this code is the only version writing balances. Do not insert a ledger row for the difference. That would record money that was never received.

Find every wallet and the amount it is off by:

```sql
SELECT
  w.id AS wallet_id,
  w.account_number,
  w.balance AS wallet_balance,
  COALESCE(SUM(CASE le.direction WHEN 'credit' THEN le.amount ELSE -le.amount END), 0) AS ledger_balance,
  w.balance - COALESCE(SUM(CASE le.direction WHEN 'credit' THEN le.amount ELSE -le.amount END), 0) AS drift
FROM wallets w
LEFT JOIN ledger_entries le ON le.wallet_id = w.id
GROUP BY w.id, w.account_number, w.balance
HAVING drift <> 0
ORDER BY w.id;
```

Repair, one wallet at a time, after the report has been reviewed. Recompute the sum inside the same transaction that locks the row, so a transfer that commits during the repair is not overwritten:

```sql
START TRANSACTION;
SELECT id, balance FROM wallets WHERE id = ? FOR UPDATE;
-- set :ledger_balance from the query above, run again for this wallet id
UPDATE wallets SET balance = :ledger_balance WHERE id = ?;
COMMIT;
```

## Not fixed yet

LP-102 through LP-110 are still open. Next is LP-102: a repeated transfer can debit twice because the idempotency key is checked before the transfer and stored only after it succeeds.
