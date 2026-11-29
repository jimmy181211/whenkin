import { allSlots, SLOT } from './time';
import type { ResponseData } from '../../shared/types';

/**
 * Count responders at each stored slot start, in milliseconds.
 * Overlapping ranges from one responder still count as one person.
 * @param duration - Event-specific milliseconds per slot; defaults to legacy slots.
 * @returns A lookup from slot timestamp to available responder count.
 */
export function groupAvailability(responses: ResponseData[], duration = SLOT) {
  const counts = new Map<number, number>();
  for (const response of responses) {
    for (const stamp of allSlots(response.ranges, duration)) {
      counts.set(stamp, (counts.get(stamp) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Map the available fraction to the group heatmap.
 * @returns A CSS color expression; empty slots use the neutral background color.
 */
export function availabilityColor(count: number, total: number) {
  if (!total || !count) {
    return '#fafbf8';
  }
  const percent = Math.round((100 * Math.min(count, total)) / total);
  return `color-mix(in srgb, var(--primary) ${percent}%, var(--lime))`;
}

/**
 * Check each responder against all slots in the inspected block.
 * Keep the input order and attach each person's full/partial availability directly.
 * Check only the inspected starts instead of expanding each person's entire schedule.
 * @param stamps - Stored starts of every slot in the block.
 * @param duration - Slot length for this event, in milliseconds; defaults to legacy slots.
 * @returns Responder states and the fully available count; empty blocks have no full matches.
 */
export function inspectAvailability(responses: ResponseData[], stamps: number[], duration = SLOT) {
  let availableCount = 0;
  const responders = responses.map(
    /** Determine this person's state once, including legacy partial blocks. */
    (person) => {
      const count = stamps.filter(
        /** Match a complete saved slot, including its alignment to the range start. */
        (stamp) =>
          person.ranges.some(
            /** Overlapping ranges still count this inspected start only once. */
            ({ start, end }) => {
              const offset = stamp - Date.parse(start);
              return offset >= 0 && offset % duration === 0 && stamp + duration <= Date.parse(end);
            },
          ),
      ).length;
      const available = stamps.length > 0 && count === stamps.length;
      if (available) {
        availableCount++;
      }
      return { person, available, partial: count > 0 && !available };
    },
  );
  return { responders, availableCount };
}
