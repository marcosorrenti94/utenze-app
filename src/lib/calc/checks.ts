import type { Database, ElectricityBill, GasBill, Reading, Settings } from '@/types';
import type { CalcWarning } from './electricity';
import { readingForMonth } from './readings';
import { safeNumber } from './round';

/** Mese AAAA-MM + n mesi. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

const fmt = (n: number, digits = 2) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: digits }).format(n);
const fmtDate = (iso: string) => iso.split('-').reverse().join('/');

// ---------------------------------------------------------------------------------------------
// Periodo in cui chi paga la quota abita nell'appartamento
// ---------------------------------------------------------------------------------------------

/**
 * true se nel mese chi paga la quota abitava lì (anche solo per una parte del mese).
 * Senza date impostate vale per tutti i mesi.
 */
export function isTenantMonth(settings: Pick<Settings, 'tenantFrom' | 'tenantTo'>, month: string): boolean {
  const from = settings.tenantFrom?.slice(0, 7);
  const to = settings.tenantTo?.slice(0, 7);
  return (!from || month >= from) && (!to || month <= to);
}

// ---------------------------------------------------------------------------------------------
// Controlli automatici sulle bollette (avvisi, non errori)
// ---------------------------------------------------------------------------------------------

const KWH_CATEGORIES = new Set(['energia', 'trasporto', 'oneri', 'accise']);

/** Costo delle voci a consumo per kWh (energia, trasporto, oneri e accise a consumo), IVA esclusa. */
export function consumptionUnitCost(bill: ElectricityBill): number | null {
  const kwh = safeNumber(bill.totalKwh);
  if (kwh <= 0) return null;
  const pool = bill.lines.filter((l) => KWH_CATEGORIES.has(l.category)).reduce((s, l) => s + safeNumber(l.consumo), 0);
  return pool / kwh;
}

function previous<T extends { month: string }>(bills: T[], month: string, count: number): T[] {
  return bills
    .filter((b) => b.month < month)
    .sort((a, b) => a.month.localeCompare(b.month))
    .slice(-count);
}

function consumptionCheck(value: number, history: number[], unit: string, thresholdPercent: number, hint = ''): CalcWarning | null {
  const valid = history.filter((v) => v > 0);
  if (!valid.length || value <= 0) return null;
  const avg = valid.reduce((s, v) => s + v, 0) / valid.length;
  const change = ((value - avg) / avg) * 100;
  if (change > thresholdPercent) {
    return {
      level: 'warning',
      code: 'consumption-spike',
      message: `Consumo di ${fmt(value)} ${unit}: +${fmt(change, 0)}% rispetto alla media dei mesi precedenti (${fmt(avg, 1)} ${unit}).${hint}`,
    };
  }
  if (change < -thresholdPercent) {
    return {
      level: 'info',
      code: 'consumption-drop',
      message: `Consumo di ${fmt(value)} ${unit}: ${fmt(change, 0)}% rispetto alla media dei mesi precedenti (${fmt(avg, 1)} ${unit}).`,
    };
  }
  return null;
}

/** Avvisi su una bolletta luce confrontata con quelle dei mesi precedenti. */
export function electricityBillChecks(db: Database, bill: ElectricityBill): CalcWarning[] {
  const out: CalcWarning[] = [];
  const prev = previous(db.electricityBills.filter((b) => b.id !== bill.id), bill.month, 6);
  const threshold = db.settings.anomalyThresholdPercent || 50;

  const spike = consumptionCheck(safeNumber(bill.totalKwh), prev.map((b) => safeNumber(b.totalKwh)), 'kWh', threshold);
  if (spike) out.push(spike);

  const unit = consumptionUnitCost(bill);
  const last = prev[prev.length - 1];
  const lastUnit = last ? consumptionUnitCost(last) : null;
  if (unit !== null && lastUnit) {
    const change = ((unit - lastUnit) / lastUnit) * 100;
    if (Math.abs(change) > 10) {
      out.push({
        level: 'warning',
        code: 'unit-cost-change',
        message: `Il costo delle voci a consumo è passato da ${fmt(lastUnit, 4)} a ${fmt(unit, 4)} €/kWh (${change > 0 ? '+' : ''}${fmt(change, 0)}%) rispetto alla bolletta precedente: verifica se sono cambiate le condizioni.`,
      });
    }
  }

  // Canone RAI: in bolletta da gennaio a ottobre
  const m = Number(bill.month.slice(5, 7));
  const rai = bill.lines.filter((l) => l.category === 'rai').reduce((s, l) => s + safeNumber(l.consumo) + safeNumber(l.fisso) + safeNumber(l.potenza), 0);
  if (m >= 1 && m <= 10 && rai === 0 && bill.lines.length) {
    out.push({ level: 'info', code: 'rai-missing', message: 'Canone RAI non presente: di solito è addebitato nelle bollette da gennaio a ottobre.' });
  }
  if (m >= 11 && rai > 0) {
    out.push({ level: 'info', code: 'rai-unexpected', message: `Canone RAI di ${fmt(rai)} € in una bolletta di ${m === 11 ? 'novembre' : 'dicembre'}: di solito si paga da gennaio a ottobre.` });
  }
  return out;
}

/** Avvisi su una bolletta gas confrontata con quelle dei mesi precedenti. */
export function gasBillChecks(db: Database, bill: GasBill): CalcWarning[] {
  const out: CalcWarning[] = [];
  const others = db.gasBills.filter((b) => b.id !== bill.id);
  const prev = previous(others, bill.month, 6);
  const threshold = db.settings.anomalyThresholdPercent || 50;
  const m = Number(bill.month.slice(5, 7));
  const heating = m >= 10 || m <= 3 ? ' In autunno e inverno di solito dipende dal riscaldamento.' : '';

  const spike = consumptionCheck(safeNumber(bill.smc), prev.map((b) => safeNumber(b.smc)), 'Smc', threshold, heating);
  if (spike) out.push(spike);

  // IVA agevolata al 10% sui primi 480 Smc l'anno per uso domestico
  const vat = bill.vatBreakdown ?? [];
  if (vat.length && vat.every((v) => v.rate >= 20)) {
    const year = bill.month.slice(0, 4);
    const yearSmc = others.filter((b) => b.month.startsWith(year) && b.month < bill.month).reduce((s, b) => s + safeNumber(b.smc), 0) + safeNumber(bill.smc);
    if (yearSmc <= 480) {
      out.push({
        level: 'warning',
        code: 'gas-vat-22',
        message: `Tutta l'IVA della bolletta è al ${fmt(vat[0].rate, 0)}%, ma quest'anno risultano ${fmt(yearSmc, 0)} Smc: per uso domestico i primi 480 Smc l'anno hanno l'IVA al 10%. Da verificare con il fornitore.`,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Letture
// ---------------------------------------------------------------------------------------------

/**
 * Mese a cui dovrebbe riferirsi la prossima lettura: quello dopo l'ultima lettura mensile,
 * oppure il mese della lettura iniziale se non ce ne sono ancora. null se non ci sono letture.
 */
export function nextReadingMonth(readings: Reading[]): string | null {
  const monthly = readings.filter((r) => !r.isInitial).map((r) => r.month).sort();
  if (monthly.length) return addMonths(monthly[monthly.length - 1], 1);
  return readings.find((r) => r.isInitial)?.month ?? null;
}

// ---------------------------------------------------------------------------------------------
// Mesi da chiudere e promemoria
// ---------------------------------------------------------------------------------------------

export interface MonthStatus {
  month: string;
  reading: boolean;
  electricity: boolean;
  gas: boolean;
  paid: boolean;
}

/**
 * Mesi già finiti (fino al mese prima di oggi) in cui chi paga la quota abitava lì e che non risultano pagati,
 * dal più vecchio: per ognuno cosa c'è e cosa manca.
 */
export function monthsToClose(db: Database, today: string, limit = 3): MonthStatus[] {
  const initial = db.readings.find((r) => r.isInitial);
  const first =
    db.settings.tenantFrom?.slice(0, 7) ??
    initial?.month ??
    [...db.readings.map((r) => r.month), ...db.electricityBills.map((b) => b.month), ...db.gasBills.map((b) => b.month)].sort()[0];
  if (!first) return [];
  const last = addMonths(today.slice(0, 7), -1);
  const out: MonthStatus[] = [];
  for (let month = first; month <= last && out.length < limit; month = addMonths(month, 1)) {
    if (!isTenantMonth(db.settings, month)) continue;
    const paid = Boolean(db.payments[month]?.paid);
    if (paid) continue;
    out.push({
      month,
      reading: readingForMonth(db.readings, month) !== null,
      electricity: db.electricityBills.some((b) => b.month === month),
      gas: db.gasBills.some((b) => b.month === month),
      paid,
    });
  }
  return out;
}

export interface OfferNotice {
  kind: 'luce' | 'gas';
  validUntil: string;
  daysLeft: number;
  message: string;
}

/** Promemoria quando le condizioni dell'offerta (dall'ultima bolletta) scadono entro `withinDays` giorni. */
export function offerExpiryNotices(db: Database, today: string, withinDays = 45): OfferNotice[] {
  const out: OfferNotice[] = [];
  const latest = <T extends { month: string; offerValidUntil?: string }>(bills: T[]) =>
    [...bills].sort((a, b) => b.month.localeCompare(a.month)).find((b) => b.offerValidUntil);
  for (const [kind, bill] of [
    ['luce', latest(db.electricityBills)],
    ['gas', latest(db.gasBills)],
  ] as const) {
    if (!bill?.offerValidUntil) continue;
    const daysLeft = Math.round((Date.parse(bill.offerValidUntil) - Date.parse(today)) / 86_400_000);
    if (!Number.isFinite(daysLeft) || daysLeft > withinDays) continue;
    out.push({
      kind,
      validUntil: bill.offerValidUntil,
      daysLeft,
      message:
        daysLeft >= 0
          ? `Le condizioni dell'offerta ${kind} scadono il ${fmtDate(bill.offerValidUntil)} (tra ${daysLeft} giorni): controlla le nuove condizioni inviate dal fornitore.`
          : `Le condizioni dell'offerta ${kind} sono scadute il ${fmtDate(bill.offerValidUntil)}: verifica i nuovi prezzi nella prossima bolletta.`,
    });
  }
  return out;
}
