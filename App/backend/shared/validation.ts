/** Converts event input for storage and supplies shared API error helpers. */
import { Temporal } from '@js-temporal/polyfill';
import { localToUTC } from '../../shared/time.js';
import type { CreateInput, TimeRange } from '../../shared/types.js';
import { weekdayDate } from '../../shared/weekly.js';
import { LAST_EVENT_DATE } from '../../shared/date-limits.js';
/** Report a request error with an HTTP status and a message safe to display. */
export class Problem extends Error {
  /** Keep the HTTP status alongside the safe validation message. */
  constructor(
    public status: 400 | 403 | 404 | 409 | 410 | 413 | 429 | 503,
    message: string,
  ) {
    super(message);
  }
}
const uid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reject malformed ids with the same 404 response as a missing record. */
export const checkId = (value: string) => {
  if (!uid.test(value)) {
    throw new Problem(404, 'This event or response could not be found.');
  }
};

/**
 * Trim string fields before storage without repeating the form's length or required rules.
 * @returns Trimmed text, or the original non-string value for the database to handle.
 */
export const trimText = (value: unknown) => (typeof value === 'string' ? value.trim() : value);

/**
 * Prepare form fields and convert the active schedule to sorted UTC windows.
 * Dated events use the organizer's timezone; weekly polls use a fixed encoded week.
 * Form rules stay in the frontend; database constraints still apply when saving.
 * @returns Trimmed fields and ISO ranges; conversion errors prevent saving.
 */
export function prepareEvent(input: CreateInput) {
  const mode = input.schedule_mode ?? 'dates';
  const dates = mode === 'weekdays' ? input.weekdays!.map(weekdayDate) : input.dates;
  const windows: TimeRange[] = dates.map(
    /* Convert each chosen date and its local clocks to stored instants. */
    (date) => eventWindow(date, input, mode),
  );
  return {
    title: trimText(input.title),
    organizer: trimText(input.organizer_name ?? ''),
    description: trimText(input.description ?? ''),
    mode,
    windows: windows.sort(
      /* Order event windows by their start instant. */
      (a, b) => Date.parse(a.start) - Date.parse(b.start),
    ),
  };
}

/**
 * Convert one offered local date/time into UTC without accepting DST ambiguity.
 * @returns UTC boundaries; unconvertible input or storage-year overflow throws Problem.
 */
function eventWindow(
  date: string,
  input: Pick<CreateInput, 'timezone' | 'startTime' | 'endTime'>,
  mode: 'dates' | 'weekdays',
): TimeRange {
  try {
    const clockZone = mode === 'weekdays' ? 'UTC' : input.timezone;
    const start = localToUTC(date, input.startTime, clockZone);
    const end = localToUTC(date, input.endTime, clockZone);
    // The final local day can cross into year 10000 after timezone conversion.
    // Reject that boundary explicitly rather than passing unsupported ISO text to SQL.
    if (Temporal.Instant.from(end).toZonedDateTimeISO('UTC').year > LAST_EVENT_DATE.year) {
      throw new Problem(400, 'Choose times within the supported year range.');
    }
    return { start, end };
  } catch (error) {
    if (error instanceof Problem) {
      throw error;
    }
    throw new Problem(
      400,
      'A chosen time is invalid or repeats during a daylight saving ' +
        'change. Choose a different start or end time.',
    );
  }
}
