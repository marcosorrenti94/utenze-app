import { describe, expect, it } from 'vitest';
import type { BillLine, Database, ElectricityBill, GasBill } from '@/types';
import { emptyDatabase } from './defaults';
import { buildAllSummaries, buildMonthSummary } from './summary';
import {
  electricityBillChecks,
  gasBillChecks,
  isTenantMonth,
  monthsToClose,
  nextReadingMonth,
  offerExpiryNotices,
} from './checks';

const line = (category: BillLine['category'], consumo: number, fisso = 0): BillLine => ({
  id: `${category}-${consumo}`,
  category,
  label: '',
  consumo,
  fisso,
  potenza: 0,
  vatExempt: category === 'rai',
});

/** Bolletta luce semplice: voci a consumo = kwh × unit, quota fissa 20 €, senza IVA. */
function elec(month: string, kwh: number, unit = 0.167, rai = 0): ElectricityBill {
  const lines = [line('energia', +(kwh * unit).toFixed(2), 20)];
  if (rai) lines.push(line('rai', 0, rai));
  return { id: `e${month}`, month, totalKwh: kwh, totalAmount: +(kwh * unit + 20 + rai).toFixed(2), vatRate: 0, vatAmount: 0, lines, createdAt: '' };
}

const gas = (month: string, smc: number, extra: Partial<GasBill> = {}): GasBill => ({ id: `g${month}`, month, smc, totalAmount: smc, createdAt: '', ...extra });

function db(): Database {
  const d = emptyDatabase();
  d.settings.tenantFrom = '2026-11-15';
  d.readings = [
    { id: 'i', month: '2026-11', date: '2026-11-15', value: 19.6, isInitial: true },
    { id: 'n', month: '2026-11', date: '2026-11-30', value: 45.7, isInitial: false },
  ];
  d.electricityBills = [elec('2026-10', 280), elec('2026-11', 260)];
  d.gasBills = [gas('2026-10', 42), gas('2026-11', 92)];
  d.payments = { '2026-10': { paid: true, date: '2026-11-23' } }; // pagamento registrato per errore
  return d;
}

describe('periodo in cui Ester abita lì', () => {
  it('mesi dentro e fuori dal periodo', () => {
    const s = { tenantFrom: '2026-11-15', tenantTo: '2027-06-30' };
    expect(isTenantMonth(s, '2026-10')).toBe(false);
    expect(isTenantMonth(s, '2026-11')).toBe(true); // mese di arrivo: conta tutto (opzione "mese intero")
    expect(isTenantMonth(s, '2027-06')).toBe(true);
    expect(isTenantMonth(s, '2027-07')).toBe(false);
    expect(isTenantMonth({}, '2020-01')).toBe(true);
  });

  it('ottobre, prima dell’arrivo: nessuna quota a Ester, tutto a Marco, anche se risultava pagato', () => {
    const oct = buildMonthSummary(db(), '2026-10');
    expect(oct.tenantPresent).toBe(false);
    expect(oct.tenantTotal).toBe(0);
    expect(oct.ownerTotal).toBe(Math.round((280 * 0.167 + 20 + 42) * 100) / 100);
    const nov = buildMonthSummary(db(), '2026-11');
    expect(nov.tenantPresent).toBe(true);
    expect(nov.tenantTotal).toBeGreaterThan(0);
  });

  it('i grafici restano completi: ottobre c’è, con il consumo tutto a Marco', () => {
    expect(buildAllSummaries(db()).map((s) => s.month)).toEqual(['2026-11', '2026-10']);
  });
});

describe('controlli automatici sulle bollette', () => {
  it('luce: consumo molto sopra la media e costo a consumo cambiato', () => {
    const d = db();
    const codes = electricityBillChecks(d, elec('2026-12', 600, 0.2)).map((w) => w.code);
    expect(codes).toContain('consumption-spike');
    expect(codes).toContain('unit-cost-change');
  });

  it('luce: nessun avviso per una bolletta normale', () => {
    expect(electricityBillChecks(db(), elec('2026-12', 270))).toEqual([]);
  });

  it('luce: canone RAI assente tra gennaio e ottobre, presente a novembre-dicembre', () => {
    expect(electricityBillChecks(db(), elec('2027-02', 270)).map((w) => w.code)).toContain('rai-missing');
    expect(electricityBillChecks(db(), elec('2027-02', 270, 0.167, 9))).toEqual([]);
    expect(electricityBillChecks(db(), elec('2026-12', 270, 0.167, 9)).map((w) => w.code)).toContain('rai-unexpected');
  });

  it('gas: consumo raddoppiato in inverno, con il suggerimento del riscaldamento', () => {
    const w = gasBillChecks(db(), gas('2026-12', 150));
    expect(w[0].code).toBe('consumption-spike');
    expect(w[0].message).toContain('riscaldamento');
  });

  it('gas: tutta l’IVA al 22% sotto i 480 Smc l’anno → da verificare', () => {
    const vat22 = gas('2026-12', 60, { vatBreakdown: [{ rate: 22, taxable: 88.37, amount: 19.44 }] });
    expect(gasBillChecks(db(), vat22).map((w) => w.code)).toContain('gas-vat-22');
    const mixed = gas('2026-12', 60, { vatBreakdown: [{ rate: 10, taxable: 4.46, amount: 0.45 }, { rate: 22, taxable: 33.12, amount: 7.29 }] });
    expect(gasBillChecks(db(), mixed).map((w) => w.code)).not.toContain('gas-vat-22');
  });
});

describe('letture e mesi da chiudere', () => {
  it('propone il mese dopo l’ultima lettura (o quello della lettura iniziale)', () => {
    expect(nextReadingMonth(db().readings)).toBe('2026-12');
    expect(nextReadingMonth(db().readings.filter((r) => r.isInitial))).toBe('2026-11');
    expect(nextReadingMonth([])).toBeNull();
  });

  it('il 12 gennaio: da chiudere novembre (non pagato) e dicembre (manca tutto); ottobre escluso', () => {
    const months = monthsToClose(db(), '2027-01-12');
    expect(months.map((m) => m.month)).toEqual(['2026-11', '2026-12']);
    expect(months[0]).toMatchObject({ reading: true, electricity: true, gas: true, paid: false });
    expect(months[1]).toMatchObject({ reading: false, electricity: false, gas: false });
  });

  it('mesi pagati non compaiono', () => {
    const d = db();
    d.payments['2026-11'] = { paid: true, date: '2026-12-20' };
    expect(monthsToClose(d, '2026-12-22')).toEqual([]);
  });
});

describe('scadenza dell’offerta', () => {
  it('avvisa negli ultimi 45 giorni, non prima', () => {
    const d = db();
    d.electricityBills[1].offerValidUntil = '2027-02-28';
    expect(offerExpiryNotices(d, '2026-12-22')).toEqual([]);
    const n = offerExpiryNotices(d, '2027-01-20');
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ kind: 'luce', daysLeft: 39 });
    expect(n[0].message).toContain('28/02/2027');
  });
});
