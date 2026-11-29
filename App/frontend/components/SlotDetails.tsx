import { useLanguage } from '../i18n/LanguageProvider';
import { Check, X } from 'lucide-react';
import { displayRange, slotDuration } from '../utils/time';
import { inspectAvailability } from '../utils/group-availability';
import type { MeetingEvent, TimeRange } from '../../shared/types';

/**
 * Stored slot starts, displayed range, and optional anchor for
 * availability details.
 */
export type SlotInspection = { stamps: number[]; range: TimeRange; anchor?: HTMLElement };

/**
 * Responder-breakdown component for a selected time block.
 * @returns The inspected range and each responder's full, partial, or
 * unavailable status.
 */
export default function SlotDetails({
  event,
  zone,
  inspection,
}: {
  event: MeetingEvent;
  zone: string;
  inspection: SlotInspection;
}) {
  const { t, locale } = useLanguage();
  const { responders, availableCount } = inspectAvailability(
    event.responses,
    inspection.stamps,
    slotDuration(event),
  );
  return (
    <section id="slot-details" className="slot-details" aria-label={t('Availability at This Time')}>
      <h2>{t('Availability at This Time')}</h2>
      <p className="slot-detail-time">
        {displayRange(
          inspection.range,
          event.schedule_mode === 'weekdays' ? 'UTC' : zone,
          event.schedule_mode === 'weekdays',
          locale,
        )}
      </p>
      <p className="slot-detail-count">
        {t('{count} of {total} available', {
          count: availableCount,
          total: event.responses.length,
        })}
      </p>
      <ul className="slot-responders">
        {responders.map(
          /**
           * @returns One responder row with the corresponding availability
           * indicator.
           */
          ({ person, available, partial }) => (
            <li key={person.id}>
              <span className="slot-responder-name">
                {person.name}
                {partial && <small>{t('Partly available')}</small>}
              </span>
              <span
                className={available ? 'slot-presence available' : 'slot-presence unavailable'}
                role="img"
                aria-label={t(
                  available ? 'Available' : partial ? 'Partly available' : 'Unavailable',
                )}
              >
                {available ? (
                  <Check size={18} aria-hidden="true" />
                ) : (
                  <X size={18} aria-hidden="true" />
                )}
              </span>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}
