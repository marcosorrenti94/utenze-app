import { motion } from 'framer-motion';
import { BellRing, CheckCircle2, Circle, ListChecks } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { MonthStatus, OfferNotice } from '@/lib/calc/checks';
import type { Route } from '@/hooks/useHashRoute';
import { formatMonth } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * "Cosa manca" per chiudere i mesi passati (lettura, bollette, pagamento) e promemoria sulla scadenza
 * delle condizioni dell'offerta. Ogni voce porta alla pagina in cui completarla.
 */
export function MonthChecklist({
  months,
  notices,
  navigate,
  readOnly,
}: {
  months: MonthStatus[];
  notices: OfferNotice[];
  navigate: (r: Route, p?: string) => void;
  readOnly: boolean;
}) {
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05, duration: 0.4 }} className="mt-6 space-y-3">
      {notices.map((n) => (
        <div
          key={n.kind}
          role="status"
          className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
        >
          <BellRing className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{n.message}</span>
        </div>
      ))}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2">
            <ListChecks className="size-4 text-violet-500" aria-hidden /> Cosa manca
          </CardTitle>
          <CardDescription>
            {months.length ? 'Mesi passati ancora da chiudere: tocca una voce per completarla.' : 'Tutti i mesi passati sono chiusi e pagati.'}
          </CardDescription>
        </CardHeader>
        {months.length > 0 && (
          <CardContent className="space-y-3 pt-2">
            {months.map((m) => {
              const steps: { done: boolean; label: string; route: Route; param?: string }[] = [
                { done: m.reading, label: 'Lettura', route: 'letture' },
                { done: m.electricity, label: 'Bolletta luce', route: 'luce' },
                { done: m.gas, label: 'Bolletta gas', route: 'gas' },
                { done: m.paid, label: 'Pagamento', route: 'riepilogo', param: m.month },
              ];
              const missing = steps.filter((s) => !s.done).length;
              return (
                <div key={m.month} className="flex flex-col gap-2 rounded-xl border bg-muted/20 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm font-medium">
                    {formatMonth(m.month)}{' '}
                    <span className="text-xs font-normal text-muted-foreground">· {missing === 1 ? 'manca 1 passaggio' : `mancano ${missing} passaggi`}</span>
                  </p>
                  <ul className="flex flex-wrap gap-1.5">
                    {steps.map((s) => (
                      <li key={s.label}>
                        <button
                          type="button"
                          disabled={readOnly && !s.done}
                          onClick={() => navigate(s.route, s.param)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                            s.done
                              ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
                              : 'border-amber-500/40 bg-amber-500/5 text-amber-800 hover:bg-amber-500/10 dark:text-amber-200',
                          )}
                          aria-label={`${s.label}: ${s.done ? 'fatto' : 'da fare'}`}
                        >
                          {s.done ? <CheckCircle2 className="size-3.5" aria-hidden /> : <Circle className="size-3.5" aria-hidden />}
                          {s.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </CardContent>
        )}
      </Card>
    </motion.div>
  );
}
