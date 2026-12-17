import { addCalendarDays, lagosDateString, lagosTime } from '../../lib/dates';

const DUE_DAY_HOURS = [8, 14, 20];
const MAX_CATCH_UP_DAYS = 366;

export function collectionSlots(dueDate: string, now: Date): Date[] {
  const today = lagosDateString(now);
  if (dueDate > today) return [];

  const slots: Date[] = [];
  let day = dueDate;
  let guard = 0;
  while (day <= today && guard < MAX_CATCH_UP_DAYS) {
    guard += 1;
    const hours = day === dueDate ? DUE_DAY_HOURS : [8];
    for (const hour of hours) {
      const at = lagosTime(day, hour);
      if (at.getTime() <= now.getTime()) slots.push(at);
    }
    day = addCalendarDays(day, 1);
  }
  return slots;
}

export function nextSlotAfter(dueDate: string, after: Date): Date {
  const today = lagosDateString(after);
  const horizon = addCalendarDays(today > dueDate ? today : dueDate, 2);
  let day = dueDate;
  while (day <= horizon) {
    const hours = day === dueDate ? DUE_DAY_HOURS : [8];
    for (const hour of hours) {
      const at = lagosTime(day, hour);
      if (at.getTime() > after.getTime()) return at;
    }
    day = addCalendarDays(day, 1);
  }
  return lagosTime(addCalendarDays(horizon, 1), 8);
}

export function nextOpenSlot(dueDate: string, now: Date, settledAt: Set<number>): Date {
  const due = collectionSlots(dueDate, now);
  const latest = due[due.length - 1];
  if (latest && !settledAt.has(latest.getTime())) return latest;
  return nextSlotAfter(dueDate, now);
}
