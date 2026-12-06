import { getLocalDateString, getWeekDates } from './dates';

export function getShiftRepeatWeeks(shiftDate: string) {
  const nextWeekDate = new Date(`${shiftDate}T12:00:00`);
  nextWeekDate.setDate(nextWeekDate.getDate() + 7);
  return [
    getWeekDates(shiftDate),
    getWeekDates(getLocalDateString(nextWeekDate)),
  ];
}

export function getShiftRepeatDates(
  shiftDate: string,
  today: string,
  currentDays: Record<number, boolean>,
  nextDays?: Record<number, boolean>,
): string[] {
  const weeks = getShiftRepeatWeeks(shiftDate);
  const selectedDays = [currentDays, nextDays];
  const extras = weeks.flatMap((week, index) =>
    week
      .filter(
        ({ date, dayOfWeek }) =>
          date >= today &&
          date !== shiftDate &&
          selectedDays[index]?.[dayOfWeek],
      )
      .map(({ date }) => date),
  );
  return [shiftDate, ...extras];
}
