// Money display (F4). Value is the F1 `Money` string ("1234.50", SAR, VAT-inclusive totals); it is
// never parsed as a float. The number is isolated left-to-right inside the Arabic sentence.
import { CURRENCY_LABEL, EMPTY_VALUE, formatMoney } from '@/lib/format';
import { cn } from '@/lib/utils';

export function Amount({
  value,
  className,
  showCurrency = true,
}: {
  value: string | null | undefined;
  className?: string;
  showCurrency?: boolean;
}) {
  const formatted = value == null ? undefined : formatMoney(value);
  if (formatted === undefined) {
    return <span className={cn('text-muted-foreground', className)}>{EMPTY_VALUE}</span>;
  }
  return (
    <span
      data-slot="amount"
      className={cn('inline-flex items-baseline gap-1 whitespace-nowrap', className)}
    >
      <bdi dir="ltr" className="tabular-nums">
        {formatted}
      </bdi>
      {showCurrency && (
        <span className="text-muted-foreground text-[0.85em]">{CURRENCY_LABEL}</span>
      )}
    </span>
  );
}
