/** Shared selectable day cell for calendar dates and weekly schedules. */
import type { ReactNode } from 'react';

/** Day-cell content and state; the picker owns selection and date validation. */
type Props = {
  label: string;
  selected: boolean;
  disabled?: boolean;
  className?: string;
  title?: string;
  children: ReactNode;
  onClick: () => void;
};

/**
 * Render a day with shared hover, focus, and top-right selection-check styles.
 * @returns A toggle button; clicking delegates selection changes to its picker.
 */
export default function DayButton({
  label,
  selected,
  disabled,
  className = '',
  title,
  children,
  onClick,
}: Props) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={selected}
      disabled={disabled}
      className={['calendar-day', className].filter(Boolean).join(' ')}
      title={title}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
