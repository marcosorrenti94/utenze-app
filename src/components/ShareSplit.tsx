import { formatEuro } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Quote di una bolletta: chi paga la quota (viola) e il proprietario (verde).
 * `note` sostituisce gli importi quando la quota non si può calcolare (es. manca la lettura).
 */
export function ShareSplit({
  names,
  tenant,
  owner,
  note,
  size = 'md',
  className,
}: {
  names: { tenant: string; owner: string };
  tenant: number | null;
  owner: number | null;
  note?: string;
  size?: 'md' | 'lg';
  className?: string;
}) {
  if (note) return <p className={cn('text-xs text-muted-foreground', className)}>{note}</p>;
  const value = size === 'lg' ? 'text-xl font-semibold' : 'text-sm font-semibold';
  return (
    <div className={cn('grid grid-cols-2 gap-3', className)}>
      <div>
        <p className="text-xs text-muted-foreground">Quota {names.tenant}</p>
        <p className={cn(value, 'tabular text-violet-600 dark:text-violet-300')}>{formatEuro(tenant)}</p>
      </div>
      <div>
        <p className="text-xs text-muted-foreground">Quota {names.owner}</p>
        <p className={cn(value, 'tabular text-emerald-600 dark:text-emerald-400')}>{formatEuro(owner)}</p>
      </div>
    </div>
  );
}
