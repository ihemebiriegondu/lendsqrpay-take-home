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

## LP-102

Root cause: the transfer route checks for a saved idempotency response, then moves the money, then saves the response. Nothing holds the key during that gap, and `(user_id, idempotency_key)` is only a normal index, so two overlapping requests with the same key both see no saved response and both debit the wallet. A crash after the debit and before the save has the same result on retry. The saved row is also written only for a success, so a rejected transfer is not replayed.

Why this fix: the handler claims the key in `idempotency_claims` before it moves money, and the successful response is inserted in the same transaction as the debit and the ledger. The second request gets `409 IDEMPOTENCY_REQUEST_IN_PROGRESS` while that claim is open, and the same response once the first transaction commits. Rejected transfers (`4xx`) are saved too. `5xx` responses are not saved, so a failed post can be retried. Doing this only in the browser, by disabling the button, would leave the mobile app and any lost response unprotected.

Data already wrong: the seeded snapshot has 12 borrowers who were debited twice for one idempotency key (`duplicateTransferUserIds` in the seed plan). The extra debit is real ledger history. Do not delete those rows. After this code is the only version accepting transfers, credit the sender back the amount plus the fee and debit the recipient the amount, once per extra transfer, using a new reference so the repair cannot run twice.

List the duplicated keys and the transfer reference stored on each response. Keep the earliest row. Reverse every later reference:

```sql
SELECT
  k.user_id,
  k.idempotency_key,
  k.id,
  JSON_UNQUOTE(JSON_EXTRACT(k.response_body, '$.data.reference')) AS transfer_reference,
  k.created_at
FROM idempotency_keys k
INNER JOIN (
  SELECT user_id, idempotency_key
  FROM idempotency_keys
  GROUP BY user_id, idempotency_key
  HAVING COUNT(*) > 1
) duplicated ON duplicated.user_id = k.user_id AND duplicated.idempotency_key = k.idempotency_key
ORDER BY k.user_id, k.idempotency_key, k.id;
```

## LP-110

Root cause: a manual repayment locks the loan and then the wallet. A salary credit locks the wallet first (the credit itself) and then the overdue loan, because it may collect arrears. At 08:00 both run against the same borrower. Each waits for the row the other already holds, and MySQL kills one with a deadlock. The API returns 500. The borrower retries, and the second try usually works.

Why this fix: the repayment now locks the wallet and then the loan, the same order the salary credit already uses. A retry loop would still fail when the overlap is heavy, and it would leave the cycle in place for the next deploy. This only holds once every API process is on this version. A process still locking the loan first can still clash with a salary credit.

Data already wrong: the deadlock aborts the victim transaction, so the failed repayment did not commit a debit and the failed credit did not commit a balance. There is no balance to put back and no ledger row to reverse.

## LP-108

Root cause: `applyForLoan` looks for an open loan with a plain read, then locks the wallet and inserts. Two applications that overlap both see no open loan, and both disburse. The second request only fails when it arrives after the first one has committed.

Why this fix: the wallet is locked before that read, so the second application waits and then sees the loan the first one committed. A unique index on the borrower would also stop the second insert, but four borrowers already have two open loans, so the migration would fail on live data. A unique index on `user_id` alone would also block a new loan after an old one is closed.

Data already wrong: the seeded snapshot has four borrowers with two active loans each (`duplicateLoanUserIds`: 4127, 9154, 16630, 29871). Both disbursements are real credits. Do not delete the later loan or its ledger row. Leave both open and collect them. Once this version is the only one approving loans, a new application is refused while either loan is still open.

List every borrower who still has more than one open loan, and both loans:

```sql
SELECT
  l.user_id,
  l.id,
  l.reference,
  l.status,
  l.principal,
  l.total_repayable,
  l.amount_paid,
  l.disbursed_at
FROM loans l
INNER JOIN (
  SELECT user_id
  FROM loans
  WHERE status IN ('active', 'overdue')
  GROUP BY user_id
  HAVING COUNT(*) > 1
) duplicated ON duplicated.user_id = l.user_id
WHERE l.status IN ('active', 'overdue')
ORDER BY l.user_id, l.disbursed_at, l.id;
```

## LP-103

Root cause: each instalment amount is `Math.round(total kobo / months)`, and the principal on the row is rounded the same way. When the kobo do not divide by the number of months, every row is off by a fraction and the fractions do not cancel. A ₦10,000 loan over 3 months is ₦11,500.00 to repay, and the schedule shows ₦3,833.33 three times, which is ₦11,499.99. Rounding the other way makes the rows add up to more than the total.

Why this fix: the principal and the interest are split with integer division, and the leftover kobo is added to the last instalment. The rows then add up to the loan total, and each row's principal and interest add up to its amount. Rounding each row and then patching only the last amount can leave that row's principal plus interest different from the amount.

Data already wrong: loans written before this change can have a schedule that is a few kobo off `total_repayable`. The ledger is the money that moved. Do not insert a ledger row for the difference. Add the difference to the last instalment. If that instalment is already paid, add it to `amountPaid` as well, because a fully repaid loan already collected the total and the row is what is short. Put the same difference on that row's principal or interest so those two still add up to the amount.

List every loan whose instalments do not add up to the total:

```sql
SELECT
  l.id AS loan_id,
  l.reference,
  l.total_repayable,
  ROUND(SUM(jt.amount), 2) AS schedule_total,
  ROUND(l.total_repayable - SUM(jt.amount), 2) AS drift
FROM loans l
JOIN JSON_TABLE(
  l.schedule,
  '$[*]' COLUMNS (amount DECIMAL(18, 2) PATH '$.amount')
) jt
GROUP BY l.id, l.reference, l.total_repayable
HAVING drift <> 0
ORDER BY l.id;
```

## LP-106

Root cause: `GET /wallet/transactions` takes `walletId` from the query string and lists that wallet. The signed-in user's own wallet is used only when the parameter is left off. The home page sends the id from the browser session, so changing it to another wallet returns that customer's ledger, including amounts, narrations, and who they paid.

Why this fix: the handler now always lists the wallet on the session. The page can keep sending `walletId`; it is no longer read. Checking that the id matches the session and returning 404 otherwise would still leave a parameter that means "whose book to open." Hiding the rows in the browser would leave the same request working from anywhere else.

Data already wrong: this was a read. Balances and ledger rows were not changed. There is nothing to repair.

## LP-104

Root cause: the overdue sweep treats `next_due_date < NOW()` as late, and `isPastDue` treats midnight UTC on that date as already past. `NOW()` is the database clock. A date compared with a datetime is midnight at the start of that date. Lagos is an hour ahead of UTC, so from 01:00 on the due date the loan is marked overdue and the instalment is flagged overdue. The borrower still has the rest of that Lagos day to pay.

Why this fix: both checks use the Lagos calendar date from `clock.now()`. The loan stays active through that whole day and becomes overdue when the next Lagos day starts. Comparing `NOW()` in a Lagos session would still mark the loan late a minute after midnight, and it would ignore the application clock.

Data already wrong: a loan whose status is overdue while `next_due_date` is still today or later in Lagos was marked early. Set those back to active. Do not change the ledger or the schedule. Instalment badges are calculated when the loan is read, so they follow this code without a rewrite. Loans whose due date is already before today stay overdue.

```sql
SELECT id, reference, status, next_due_date
FROM loans
WHERE status = 'overdue'
  AND next_due_date >= DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+01:00'));
```

```sql
UPDATE loans
SET status = 'active'
WHERE status = 'overdue'
  AND next_due_date >= DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+01:00'));
```

## LP-109

Root cause: `checkKarma` stores every result in memory and returns it forever, with no time limit on the call. Signup waits on that call for the email and the phone. When Karma accepts the connection and never answers, the request sits there. A clear result from yesterday is still treated as a reason to lend.

Why this fix: the call gives up after 4 seconds, so signup can answer inside 5 seconds, and a stored result is reused only while it is under an hour old. A later lending check asks Karma again. If that call fails, the old clear result is not used. Skipping the check when Karma is down would open accounts and loans with no answer. Caching for a day would keep lending on a result that is no longer a decision.

Data already wrong: the stored results live in the API process, not in the database. A hung signup did not create a user. There is no row that records which loan was approved on an old clear result, so there is nothing to reverse.

## LP-105

Root cause: `GET /wallet/transactions` filters `ledger_entries` by wallet and sorts by `created_at` and `id`, and that table has no index for those columns. MySQL reads the whole ledger, about 50,000 rows in the seeded snapshot, and filesorts it. The page then looks up the other party on each row with its own query.

Why this fix: an index on `(wallet_id, created_at, id)` lets one page come off that index, and the other party's name is joined in the same read. A cache of the page would go stale the next time money moved, and it would not help the first load. The index is a secondary index. MySQL 8 builds it on the live table while the previous API is still serving. It does not rewrite ledger rows.

Data already wrong: the rows are the money that moved. There is nothing to correct.

## LP-107

Root cause: every query on the dashboard is treated as fresh for 60 seconds, and focusing the window does not load it again. Home paints the balance and the transaction list from that copy. A salary credit, or a transfer made somewhere else, changes the wallet while the page keeps the old number. Opening Home again inside that minute shows the same copy.

Why this fix: the balance and the transaction list are stale immediately, and focusing the window loads them again. Coming back to Home does too. Leaving the 60 second copy in place and polling every few seconds would keep asking while the tab sits in the foreground, and it would still be wrong for the first minute.

Data already wrong: the number on the screen was the only thing behind. The wallet balance was already the ledger. There is nothing to correct.

## Not fixed yet

Part A is done. Part B, late fees, is in DESIGN.md. Next is Part C: auto-repay.
