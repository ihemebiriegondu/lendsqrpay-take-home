# Late fees

An instalment due on Lagos day D is on time for the whole of D. From the start of D+1, and again on each later Lagos day, it accrues 0.5% of the principal still unpaid on that instalment. Each day rounds half up to the kobo. Fees on one instalment stop at 20% of that instalment's amount. A payment clears unpaid fees, then interest, then principal, and finishes the oldest instalment before the next. The amount still owed on the loan includes unpaid fees.

D is the due date of that instalment, not the last day of the loan. The 0.5% is not added into the principal. It is a separate fee.

## Options

Keep the fee inside the schedule JSON. The current API already reads and writes that column, and a repayment copies fields it does not know, so a new field would survive. There is nowhere to record which day produced which fee, and a second run of the job can only avoid a double charge by trusting the number already in the JSON.

Record one row per instalment per Lagos day. A new table, `late_fee_accruals`, has a unique key on the loan, the instalment, and the Lagos date. The schedule JSON keeps `amount` and `amountPaid` for the original instalment, plus `lateFeePaid`, `interestPaid`, and `principalPaid`. The previous API does not read the new table. Its repayment copies JSON fields it does not know, so those totals stay. New columns on `repayments` default to 0, so the previous insert still succeeds.

## Decision

The daily table is the record. The JSON stays, so the previous API can keep serving on the migrated database.

What we gave up: a payment made by the previous API is applied to interest and then principal, not to fees, because that process does not know the fee. The new API shows that split. A payment made by the new API reduces `amountPaid` only by the interest and principal it cleared. The fee is taken from the wallet in the same ledger debit, and it is not added to `loans.amount_paid`, so the previous screen does not treat a fee as a repayment of the original instalment. The rate and the cap are fixed.

## Rollout

1. Expand migration, while the previous API is still serving. It creates `late_fee_accruals` and adds the repayment split columns with a default of 0.
2. Deploy the API that accrues and allocates fees. It still writes `loans.schedule`.
3. Run `npm run job -- accrue-late-fees`. That is the backfill. Each overdue instalment is charged from the day after its own due date through today, using the unpaid principal as it stands when the job runs. The same Lagos day inserts nothing the second time.
4. After the previous API is drained, `npm run migrate -- contract` drops those defaults. The previous insert, which does not name the split columns, then fails. That file name contains `_contract_`, and the default migrate skips it.

## Audit

Every fee is one row in `late_fee_accruals`: the loan, the instalment number, the Lagos date, the unpaid principal used, the rate `0.005`, and the kobo charged. The rate on the row is the rule that produced it. If the charged amount is below that day's 0.5% rounded half up, the remainder was the room left under 20% of the instalment amount. Summing `fee_amount` for an instalment is the late fee on `GET /loans/:id`.

## Exactly once

An auto-repay attempt is one row, unique on the loan, the instalment, and the Lagos slot (08:00, 14:00, or 20:00 on the due date, then 08:00 on later days). Two workers can insert that row; the database keeps one. The winner debits the wallet and commits that debit with the row marked `debited`, before it applies the money to the instalment. A crash in between leaves the row `debited`. The next sweep allocates that amount and does not debit again. If a manual repayment lands in the gap, allocation applies only what is still owed and credits the rest back, so the instalment is not paid twice. Turning auto-repay off does not change a row that is already `debited`.

Before this runs for all 40,000 borrowers I would take the 08:00 burst off this same 15 minute loop. A slow debit then delays the overdue marker for every other loan. A separate queue, with its own pool, keeps that sweep to the loans that are actually due.
