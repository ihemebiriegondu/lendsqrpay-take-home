import { Money } from '@/components/atoms/money';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/atoms/table';
import { InstalmentStatusBadge } from '@/components/molecules/status-badge';
import { formatDate } from '@/lib/format';
import type { Instalment } from '@/lib/types';

function unpaidLateFee(instalment: Instalment): number {
  return Math.max(0, (instalment.lateFee ?? 0) - (instalment.lateFeePaid ?? 0));
}

export function RepaymentSchedule({ schedule }: { schedule: Instalment[] }) {
  const showLateFee = schedule.some((instalment) => (instalment.lateFee ?? 0) > 0);

  return (
    <section className="rounded-2xl border">
      <h2 className="px-6 pt-5 pb-2 text-base font-semibold">Repayment schedule</h2>
      <div className="px-3 pb-3">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>#</TableHead>
              <TableHead>Due date</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              {showLateFee ? <TableHead className="text-right">Late fee</TableHead> : null}
              <TableHead className="text-right">Paid</TableHead>
              <TableHead className="text-right">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {schedule.map((instalment) => (
              <TableRow key={instalment.number}>
                <TableCell className="text-muted-foreground">{instalment.number}</TableCell>
                <TableCell>{formatDate(instalment.dueDate)}</TableCell>
                <TableCell className="text-right">
                  <Money amount={instalment.amount} />
                </TableCell>
                {showLateFee ? (
                  <TableCell className="text-right">
                    <Money amount={unpaidLateFee(instalment)} />
                  </TableCell>
                ) : null}
                <TableCell className="text-right text-muted-foreground">
                  <Money amount={instalment.amountPaid} />
                </TableCell>
                <TableCell className="text-right">
                  <span className="inline-flex justify-end">
                    <InstalmentStatusBadge instalment={instalment} />
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
