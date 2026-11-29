/** Creates or updates a reply and saves its availability in one SQL statement. */
import { isTimezone } from '../../shared/time.js';
import { Problem, checkId, trimText } from '../shared/validation.js';
import { readEvent, requireEventResponse } from '../shared/event-queries.js';
import { body } from '../shared/request.js';
import type { RequestHandler } from 'express';
import type { Database } from '../db/types.js';

/** A reply id is present only on the route for editing an existing response. */
type RouteParams = { id: string; responseId?: string };

/**
 * Build the shared reply-saving handler. POST creates a record; PUT requires an
 * existing reply and its expected revision. Both paths replace availability
 * atomically, retaining expiry and schedule checks at the database write.
 * @returns An Express handler returning the saved id and revision, with status
 * 201 for creation or 200 for updates. Invalid input and conflicts raise API errors.
 */
export default function saveResponse(database: Database): RequestHandler<RouteParams> {
  /** Validate reply metadata and save submitted ranges using PostgreSQL's constraints. */
  return async (req, res) => {
    const event = await readEvent(database, req.params.id);
    const responseId = req.params.responseId;
    if (responseId) {
      checkId(responseId);
      await requireEventResponse(database, event.id, responseId);
    }
    const input = body(req);
    const name = trimText(input.name);
    if (
      typeof input.timezone !== 'string' ||
      !isTimezone(input.timezone) ||
      (responseId &&
        (typeof input.revision !== 'number' ||
          !Number.isInteger(input.revision) ||
          input.revision < 1))
    ) {
      throw new Problem(
        400,
        responseId
          ? 'Please reload this response and choose a valid time zone.'
          : 'Please choose a valid time zone.',
      );
    }
    const expectedSchedule = input.schedule_revision ?? event.schedule_revision;
    const scheduleChanged = 'The event schedule changed. Reload before saving your changes.';
    if (expectedSchedule !== event.schedule_revision) {
      throw new Problem(409, scheduleChanged);
    }
    // Only record creation differs; the gate and availability replacement are shared.
    const recordSql = responseId
      ? `UPDATE responses
  SET name = $4, timezone = $5, revision = revision + 1, updated_at = now()
  WHERE id = $3 AND event_id = $1 AND revision = $7
    AND EXISTS (SELECT 1 FROM gate)
  RETURNING id, revision`
      : `INSERT INTO responses(id, event_id, name, timezone, edit_hash)
  SELECT $3, gate.id, $4, $5, '' FROM gate
  RETURNING id, revision`;
    const params: unknown[] = [
      event.id,
      expectedSchedule,
      responseId ?? crypto.randomUUID(),
      name,
      input.timezone,
      JSON.stringify(input.ranges),
    ];
    if (responseId) {
      params.push(input.revision);
    }
    const saved = await database.query<{ id: string; revision: number }>(
      `WITH gate AS (
  UPDATE events
  SET write_revision = write_revision + 1
  WHERE id = $1 AND schedule_revision = $2 AND expires_at > clock_timestamp()
  RETURNING id
), target AS (
  ${recordSql}
), removed AS (
  DELETE FROM availability
  WHERE response_id IN (SELECT id FROM target)
  RETURNING id
), inserted AS (
  INSERT INTO availability(response_id, starts_at, ends_at)
  SELECT target.id, a.start::timestamptz, a.end::timestamptz
  FROM target
  CROSS JOIN jsonb_to_recordset($6::jsonb) AS a(start text, "end" text)
  WHERE (SELECT count(*) FROM removed) >= 0
  RETURNING id
)
SELECT id, revision FROM target`,
      params,
    );
    if (!saved.length) {
      await readEvent(database, event.id);
      throw new Problem(
        409,
        responseId
          ? 'This response changed. Select the person again to load the latest version ' +
            'before saving.'
          : scheduleChanged,
      );
    }
    return res.status(responseId ? 200 : 201).json(saved[0]);
  };
}
