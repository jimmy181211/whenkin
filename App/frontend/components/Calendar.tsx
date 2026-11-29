/** Selects event dates and coordinates month/year navigation. */
import { useLanguage } from '../i18n/LanguageProvider';
import { useState } from 'react';
import { Temporal } from '@js-temporal/polyfill';
import { FIRST_EVENT_DATE, LAST_EVENT_DATE, isEventDateAllowed } from '../../shared/date-limits';
import { EVENT_INPUT_LIMITS } from '../../shared/event-input';
import CalendarControls from './CalendarControls';

/**
 * Return the month's first day, limited to the supported calendar range.
 * @returns The first day of the requested month, clamped to the supported
 * calendar limits.
 */
export function clampCalendarMonth(value: Temporal.PlainDate) {
  const first = FIRST_EVENT_DATE;
  const last = LAST_EVENT_DATE.with({ day: 1 });
  const month = value.with({ day: 1 });
  return Temporal.PlainDate.compare(month, first) < 0
    ? first
    : Temporal.PlainDate.compare(month, last) > 0
      ? last
      : month;
}

/**
 * Date-selection component with native month selection, editable years, and date limits.
 * @param timezone - Determines today's date and which past dates are disabled.
 * @param onChange - Receives all selected dates after adding or removing a date.
 *
 * @returns A month calendar with individually selectable dates.
 */
export default function Calendar({
  value,
  onChange,
  timezone,
}: {
  value: string[];
  onChange: (dates: string[]) => void;
  timezone: string;
}) {
  const { t, locale } = useLanguage();
  const today = Temporal.Now.plainDateISO(timezone);
  const [visibleMonth, setVisibleMonth] = useState(today.with({ day: 1 }));
  const month = clampCalendarMonth(visibleMonth);

  /** Keep month navigation inside the calendar's supported date range. */
  const setMonth = (next: Temporal.PlainDate) => setVisibleMonth(clampCalendarMonth(next));

  /** Toggle a date; at the limit, keep the selection and still notify the parent. */
  const toggleDate = (date: string) => {
    if (value.includes(date)) {
      onChange(
        value.filter(
          /* Remove only the date that was selected again. */
          (selectedDate) => selectedDate !== date,
        ),
      );
      return;
    }
    if (value.length >= EVENT_INPUT_LIMITS.dates) {
      onChange(value);
      return;
    }
    onChange([...value, date].sort());
  };

  // Convert Monday-based Temporal numbering to the calendar's Sunday-first columns.
  const offset = month.dayOfWeek % 7;
  const weekdayFormat = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  const todayKey = today.toString();
  const dates = Array.from(
    { length: Math.ceil((offset + month.daysInMonth) / 7) * 7 },
    /** Fill complete calendar weeks around the currently visible month. */
    (_, i) => month.add({ days: i - offset }),
  );
  return (
    <div className="calendar" role="group" aria-label={t('Event dates')}>
      <CalendarControls month={month} setMonth={setMonth} />
      <div className="calendar-grid">
        {Array.from(
          { length: 7 },
          /* Build Sunday-first weekday headings in the selected language. */
          (_, i) => weekdayFormat.format(new Date(Date.UTC(2023, 0, 1 + i))),
        ).map(
          /**
           * @returns One localized weekday heading in the calendar.
           */
          (d, i) => (
            <span className="weekday" key={i}>
              {d}
            </span>
          ),
        )}
        {dates.map(
          /**
           * @returns A date button showing its allowed, selected, and
           * current-day state.
           */
          (d) => {
            const key = d.toString();
            const selected = value.includes(key);
            const disabled = !isEventDateAllowed(d, today);
            const dateClasses = [
              'calendar-day',
              d.month !== month.month ? 'other-month' : '',
              key === todayKey ? 'today' : '',
            ].join(' ');
            return (
              <button
                type="button"
                key={key}
                aria-label={key}
                aria-pressed={selected}
                disabled={disabled}
                className={dateClasses}
                onClick={
                  /* Apply this date through the shared selection action. */
                  () => toggleDate(key)
                }
              >
                {d.day}
              </button>
            );
          },
        )}
      </div>
    </div>
  );
}
