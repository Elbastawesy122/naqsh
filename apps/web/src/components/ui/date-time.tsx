// Date display (F4): Arabic, Gregorian, Asia/Riyadh, Latin digits (see lib/format.ts).
import { EMPTY_VALUE, formatDate, type DateStyle } from '@/lib/format';
import { cn } from '@/lib/utils';

export function DateTime({
  value,
  dateStyle = 'datetime',
  className,
}: {
  /** ISO-8601 timestamp from the API. */
  value: string | null | undefined;
  dateStyle?: DateStyle;
  className?: string;
}) {
  const formatted = value == null ? undefined : formatDate(value, dateStyle);
  if (value == null || formatted === undefined) {
    return <span className={cn('text-muted-foreground', className)}>{EMPTY_VALUE}</span>;
  }
  return (
    // Server (Node ICU) and browser ICU can differ in spacing marks; the value is the same.
    <time dateTime={value} className={cn('whitespace-nowrap', className)} suppressHydrationWarning>
      {formatted}
    </time>
  );
}
