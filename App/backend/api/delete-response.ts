/** Deletes a shared response after validating its event and revision. */
import { Problem, checkId } from '../shared/validation.js';
import { readEvent, requireEventResponse } from '../shared/event-queries.js';
import { body } from '../shared/request.js';
import type { RequestHandler } from 'express';
import type { Database } from '../db/types.js';

/** URL identifiers accepted by this endpoint. */
type RouteParams = { id: string; responseId: string };

/**
 * Delete the reviewed reply revision, checking its event and schedule again at the write.
 * Foreign keys remove only this reply's availability; conflicts leave it unchanged.
 * @returns An Express handler sending the deleted id or forwarding validation/write errors.
 */
export default function deleteResponse(database: Database): RequestHandler<RouteParams> {
  /** Validate the confirmed revision and atomically delete the matching reply. */
  return async (req, res) => {
    const event = await readEvent(database, req.params.id);
    const id = req.params.responseId;
    checkId(id);
    const input = body(req);
    if (
      typeof input.revision !== 'number' ||
      !Number.isInteger(input.revision) ||
      input.revision < 1
    ) {
      throw new Problem(400, 'Please reload this response before deleting it.');
    }
    const expectedSchedule = input.schedule_revision ?? event.schedule_revision;
    if (expectedSchedule !== event.schedule_revision) {
      throw new Problem(409, 'The event schedule changed. Reload before saving your changes.');
    }
    await requireEventResponse(database, event.id, id);
    // Parent lock serializes deletion with writes; FK cascade removes only this response's
    // availability.
    const removed = await database.query<{ id: string }>(
      `WITH gate AS (
      UPDATE events SET write_revision=write_revision+1
      WHERE id=$2 AND schedule_revision=$4 AND expires_at>clock_timestamp() RETURNING id
    ) DELETE FROM responses WHERE id=$1 AND event_id=$2 AND revision=$3
      AND EXISTS (SELECT 1 FROM gate) RETURNING id`,
      [id, event.id, input.revision, expectedSchedule],
    );
    if (!removed.length) {
      await readEvent(database, event.id);
      throw new Problem(409, 'This response changed. Review it before deleting.');
    }
    return res.json({ id: removed[0].id });
  };
}
