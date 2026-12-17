import { collectionSlots, nextSlotAfter } from '../../src/modules/auto-repay/slots';

describe('auto-repay slots', () => {
  const due = '2026-06-10';

  it('waits until 08:00 Lagos on the due date', () => {
    expect(collectionSlots(due, new Date('2026-06-10T06:59:00.000Z'))).toEqual([]);
    expect(collectionSlots(due, new Date('2026-06-10T07:00:00.000Z')).map((slot) => slot.toISOString())).toEqual([
      '2026-06-10T07:00:00.000Z',
    ]);
  });

  it('adds 14:00 and 20:00 on the due date, then only 08:00 on later days', () => {
    const afterTwenty = collectionSlots(due, new Date('2026-06-10T19:20:00.000Z')).map((slot) => slot.toISOString());
    expect(afterTwenty).toEqual(['2026-06-10T07:00:00.000Z', '2026-06-10T13:00:00.000Z', '2026-06-10T19:00:00.000Z']);

    const nextDayAfterEight = collectionSlots(due, new Date('2026-06-11T08:00:00.000Z')).map((slot) => slot.toISOString());
    expect(nextDayAfterEight).toEqual([
      '2026-06-10T07:00:00.000Z',
      '2026-06-10T13:00:00.000Z',
      '2026-06-10T19:00:00.000Z',
      '2026-06-11T07:00:00.000Z',
    ]);
  });

  it('does not open the next morning while the clock is still before 08:00 Lagos', () => {
    const crossed = collectionSlots(due, new Date('2026-06-10T23:30:00.000Z'));
    expect(crossed.some((slot) => slot.toISOString() === '2026-06-11T07:00:00.000Z')).toBe(false);
    expect(nextSlotAfter(due, new Date('2026-06-10T23:30:00.000Z')).toISOString()).toBe('2026-06-11T07:00:00.000Z');
  });
});
