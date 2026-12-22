import type { BillLine, ElecCategory } from '@/types';
import { CATEGORIES, CATEGORY_LABELS } from '@/lib/calc/defaults';
import { amountsIn } from './common';
import { findTvLicence, type DetailParseResult } from './detail';

/**
 * Lettura dallo "Scontrino dell'energia" e dalle tabelle di riepilogo (imposte, IVA, oneri), per le bollette
 * che non includono la tabella "Elementi di dettaglio" (es. alcune bollette E.ON):
 *
 *   Spesa totale quota consumi 261,57 kWh x 0,144093 €/kWh 37,69 €
 *   Spesa totale quota fissa 1 mese x 11,010000 €/mese 11,01 €
 *   Spesa totale quota potenza 6,0 kW x 1 mese x 1,976667 €/kW 11,86 €
 *   Altre partite -0,15 €
 *   di cui importo per quota consumi 25,17 € · di cui importo per quota fissa 9,09 €   (box dell'offerta: vendita)
 *   Totale Imposte 261,568 5,94 · Totale oneri generali di sistema 8,67 · IVA 10% 66,50 6,65
 *
 * Vendita → materia energia; oneri generali → oneri di sistema; il resto delle quote consumi e fissa → trasporto.
 * Il risultato viene accettato solo se voci + IVA tornano al totale da pagare.
 */

const CONSUMI = /^spesa\s+totale\s+quota\s+consumi\b/i;
const FISSA = /^spesa\s+totale\s+quota\s+fissa\b/i;
const POTENZA = /^spesa\s+totale\s+quota\s+potenza\b/i;
const VENDITA_CONSUMI = /^di\s+cui\s+importo\s+per\s+quota\s+consumi\b/i;
const VENDITA_FISSA = /^di\s+cui\s+importo\s+per\s+quota\s+fissa\b/i;
const ONERI = /^totale\s+oneri\s+generali\s+di\s+sistema\b/i;
const IMPOSTE = /^totale\s+imposte\b/i;
const ALTRE = /^altre\s+partite\b/i;
/** Riga del riepilogo IVA: "IVA 10% 66,50 6,65" (imponibile e imposta) */
const VAT = /^iva\s+(\d{1,2}(?:,\d+)?)\s*%\s+(-?[\d.]+,\d{2})\s+(-?[\d.]+,\d{2})\b/i;
/** Partite fuori campo IVA: "F.C. ART.2 COM.3 L.A -0,15 0,00" */
const OUT_OF_SCOPE = /^f\.?\s?c\.?\s/i;

const num = (s: string) => Number(s.replace(/\./g, '').replace(',', '.'));
const r2 = (n: number) => Math.round(n * 100) / 100;

export function parseReceiptSection(text: string, totalAmount: number | null): DetailParseResult | null {
  if (totalAmount === null) return null;
  const found: Partial<Record<'consumi' | 'fissa' | 'potenza' | 'vConsumi' | 'vFissa' | 'oneri' | 'imposte' | 'altre', number>> = {};
  let vatAmount = 0;
  let vatTaxable = 0;
  let outOfScope = 0;

  const first = (key: keyof typeof found, line: string) => {
    if (found[key] !== undefined) return;
    const a = amountsIn(line);
    if (a.length) found[key] = a[a.length - 1];
  };

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (CONSUMI.test(line)) first('consumi', line);
    else if (FISSA.test(line)) first('fissa', line);
    else if (POTENZA.test(line)) first('potenza', line);
    else if (VENDITA_CONSUMI.test(line)) first('vConsumi', line);
    else if (VENDITA_FISSA.test(line)) first('vFissa', line);
    else if (ONERI.test(line)) first('oneri', line);
    else if (IMPOSTE.test(line)) first('imposte', line);
    else if (ALTRE.test(line)) first('altre', line);
    else {
      const vat = line.match(VAT);
      if (vat) {
        vatTaxable += num(vat[2]);
        vatAmount += num(vat[3]);
      } else if (OUT_OF_SCOPE.test(line) && !/su\s+imponibile/i.test(line)) {
        // Solo il riepilogo IVA: la stessa partita compare anche nel dettaglio ("… su imponibile di € -0,05")
        const a = amountsIn(line);
        if (a.length >= 1) outOfScope += a[0];
      }
    }
  }
  // Servono almeno il totale della quota consumi e un dato fisso/potenza, oltre all'IVA
  if (found.consumi === undefined || (found.fissa === undefined && found.potenza === undefined) || vatTaxable === 0) return null;

  const oneri = found.oneri ?? 0;
  const vConsumi = found.vConsumi ?? found.consumi - oneri;
  const vFissa = found.vFissa ?? 0;
  const sums: Record<ElecCategory, { consumo: number; fisso: number; potenza: number }> = {
    energia: { consumo: vConsumi, fisso: vFissa, potenza: 0 },
    trasporto: { consumo: found.consumi - vConsumi - oneri, fisso: (found.fissa ?? 0) - vFissa, potenza: found.potenza ?? 0 },
    oneri: { consumo: oneri, fisso: 0, potenza: 0 },
    accise: { consumo: found.imposte ?? 0, fisso: 0, potenza: 0 },
    rai: { consumo: 0, fisso: findTvLicence(text), potenza: 0 },
    altre: { consumo: found.altre ?? 0, fisso: 0, potenza: 0 },
  };

  const lines: BillLine[] = CATEGORIES.map((category) => ({
    id: crypto.randomUUID(),
    category,
    label: CATEGORY_LABELS[category],
    consumo: r2(sums[category].consumo),
    fisso: r2(sums[category].fisso),
    potenza: r2(sums[category].potenza),
    vatExempt: category === 'rai' || (category === 'altre' && outOfScope !== 0 && Math.abs(outOfScope - sums.altre.consumo) < 0.01),
  }));

  // Controllo: imponibile = voci soggette a IVA, e voci + IVA = totale da pagare
  const taxable = lines.filter((l) => !l.vatExempt).reduce((s, l) => s + l.consumo + l.fisso + l.potenza, 0);
  const total = lines.reduce((s, l) => s + l.consumo + l.fisso + l.potenza, 0) + vatAmount;
  if (Math.abs(taxable - vatTaxable) > 0.05 || Math.abs(total - totalAmount) > 0.05) return null;

  return { lines, vatRate: r2((vatAmount / vatTaxable) * 100), vatAmount: r2(vatAmount) };
}
