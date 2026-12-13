import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  getPeriodRange,
  shiftPeriod,
  isDateInRange,
} from '../src/mobile/time-scope.js';
import { layoutOverlappingEvents } from '../src/mobile/views/m-agenda.js';
import { summarizeTradingForPeriod } from '../src/mobile/views/m-finances.js';
import { summarizeSubscriptionsForPeriod } from '../src/mobile/views/m-subscriptions.js';

describe('BLOCCO P2B — Motore Temporale Unificato (time-scope.js)', () => {
  it('calcola correttamente getPeriodRange per giorno, settimana, mese e allTime', () => {
    const day = getPeriodRange('day', '2026-03-18');
    expect(day.startIso).toBe('2026-03-18');
    expect(day.endIso).toBe('2026-03-18');
    expect(day.days).toEqual(['2026-03-18']);

    // 2026-03-18 è mercoledì -> settimana lun 16 - dom 22 marzo 2026
    const week = getPeriodRange('week', '2026-03-18');
    expect(week.startIso).toBe('2026-03-16');
    expect(week.endIso).toBe('2026-03-22');
    expect(week.days).toHaveLength(7);
    expect(week.days[0]).toBe('2026-03-16');
    expect(week.days[6]).toBe('2026-03-22');

    // Settimana a cavallo d'anno (gio 31 dic 2026 -> lun 28 dic 2026 - dom 3 gen 2027)
    const crossYear = getPeriodRange('week', '2026-12-31');
    expect(crossYear.startIso).toBe('2026-12-28');
    expect(crossYear.endIso).toBe('2027-01-03');
    expect(crossYear.label).toContain('2026');
    expect(crossYear.label).toContain('2027');

    // Mese bisestile (febbraio 2024 = 29 giorni)
    const leapFeb = getPeriodRange('month', '2024-02-10');
    expect(leapFeb.startIso).toBe('2024-02-01');
    expect(leapFeb.endIso).toBe('2024-02-29');
    expect(leapFeb.days).toHaveLength(29);

    const all = getPeriodRange('allTime', '2026-03-18');
    expect(all.startIso).toBe('0000-01-01');
    expect(all.endIso).toBe('9999-12-31');
  });

  it('sposta correttamente anchorIso con shiftPeriod e valida isDateInRange', () => {
    expect(shiftPeriod('day', '2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftPeriod('week', '2026-03-18', 1)).toBe('2026-03-25');
    // Clamping fine mese: 31 gennaio + 1 mese = 28 febbraio (non 3 marzo!)
    expect(shiftPeriod('month', '2026-01-31', 1)).toBe('2026-02-28');

    expect(isDateInRange('2026-03-16T09:30:00', '2026-03-16', '2026-03-22')).toBe(true);
    expect(isDateInRange('2026-03-22', '2026-03-16', '2026-03-22')).toBe(true);
    expect(isDateInRange('2026-03-23', '2026-03-16', '2026-03-22')).toBe(false);
    expect(isDateInRange('', '2026-03-16', '2026-03-22')).toBe(false);
  });
});

describe('BLOCCO P2B — Agenda Google Calendar: layoutOverlappingEvents()', () => {
  it('applica durata fallback di 60 minuti quando end_time manca o precede start_time', () => {
    const out = layoutOverlappingEvents([
      { id: 'e1', start_time: '2026-03-18T09:00' },
      { id: 'e2', start_time: '2026-03-18T14:30', end_time: '2026-03-18T14:00' },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: 'e1', startMin: 540, endMin: 600, col: 0, cols: 1 });
    expect(out[1]).toMatchObject({ id: 'e2', startMin: 870, endMin: 930, col: 0, cols: 1 });
  });

  it('affianca eventi sovrapposti in colonne uguali senza nasconderne alcuno', () => {
    const out = layoutOverlappingEvents([
      { id: 'a', start_time: '2026-03-18T10:00', end_time: '2026-03-18T12:00' },
      { id: 'b', start_time: '2026-03-18T10:30', end_time: '2026-03-18T11:30' },
      { id: 'c', start_time: '2026-03-18T11:00', end_time: '2026-03-18T13:00' },
      { id: 'd', start_time: '2026-03-18T15:00', end_time: '2026-03-18T16:00' },
    ]);

    const byId = Object.fromEntries(out.map(e => [e.id, e]));
    // a, b, c si sovrappongono tutti alle 11:00 -> 3 colonne distinte (0, 1, 2)
    expect(byId.a.cols).toBe(3);
    expect(byId.b.cols).toBe(3);
    expect(byId.c.cols).toBe(3);
    expect(new Set([byId.a.col, byId.b.col, byId.c.col])).toEqual(new Set([0, 1, 2]));

    // d è isolato nel pomeriggio -> colonna singola piena
    expect(byId.d).toMatchObject({ col: 0, cols: 1 });
  });

  it('riusa una colonna liberata nello stesso cluster di collisioni (A 09-11, B 10-12, C 11-13 -> 2 colonne)', () => {
    const out = layoutOverlappingEvents([
      { id: 'a', start_time: '2026-03-18T09:00', end_time: '2026-03-18T11:00' },
      { id: 'b', start_time: '2026-03-18T10:00', end_time: '2026-03-18T12:00' },
      { id: 'c', start_time: '2026-03-18T11:00', end_time: '2026-03-18T13:00' },
    ]);
    const byId = Object.fromEntries(out.map(e => [e.id, e]));
    expect(byId.a).toMatchObject({ col: 0, cols: 2 });
    expect(byId.b).toMatchObject({ col: 1, cols: 2 });
    expect(byId.c).toMatchObject({ col: 0, cols: 2 });
  });
});

describe('BLOCCO P2B — Aggregazione Compravendita (In stock atemporale, purchase_date vs sale_date)', () => {
  const items = [
    // Acquistato a gennaio, venduto a marzo: costo 110 (100+10), vendita 180, fee 10 -> utile netto 60
    {
      id: 't1',
      title: 'iPhone',
      status: 'sold',
      purchase_date: '2026-01-10',
      sale_date: '2026-03-05',
      purchase_price: 100,
      extra_costs: 10,
      platform_fees: 10,
      sale_price: 180,
    },
    // Acquistato a febbraio, ancora in stock: costo 200
    {
      id: 't2',
      title: 'iPad',
      status: 'in_stock',
      purchase_date: '2026-02-14',
      sale_date: null,
      purchase_price: 200,
      extra_costs: 0,
      platform_fees: 0,
      sale_price: null,
    },
    // Acquistato e venduto a marzo: costo 50, vendita 90, fee 0 -> utile netto 40
    {
      id: 't3',
      title: 'AirPods',
      status: 'sold',
      purchase_date: '2026-03-02',
      sale_date: '2026-03-20',
      purchase_price: 50,
      extra_costs: 0,
      platform_fees: 0,
      sale_price: 90,
    },
    // Reso (escluso dai KPI)
    {
      id: 't4',
      title: 'Reso',
      status: 'returned',
      purchase_date: '2026-03-01',
      purchase_price: 80,
    },
  ];

  it('mantiene In stock atemporale e filtra acquisti su purchase_date e vendite/utile su sale_date', () => {
    const jan = summarizeTradingForPeriod(items, { startIso: '2026-01-01', endIso: '2026-01-31' });
    expect(jan.stockCapital).toBe(200);
    expect(jan.inStockCount).toBe(1);
    expect(jan.purchasedCount).toBe(1);
    expect(jan.purchasedSpend).toBe(110);
    expect(jan.soldCount).toBe(0);
    expect(jan.realizedProfit).toBe(0);

    const feb = summarizeTradingForPeriod(items, { startIso: '2026-02-01', endIso: '2026-02-28' });
    expect(feb.stockCapital).toBe(200);
    expect(feb.purchasedCount).toBe(1);
    expect(feb.purchasedSpend).toBe(200);
    expect(feb.soldCount).toBe(0);

    const mar = summarizeTradingForPeriod(items, { startIso: '2026-03-01', endIso: '2026-03-31' });
    expect(mar.stockCapital).toBe(200); // sempre atemporale
    expect(mar.purchasedCount).toBe(1); // solo t3 comprato a marzo
    expect(mar.purchasedSpend).toBe(50);
    expect(mar.soldCount).toBe(2);      // t1 (comprato a gen) + t3 venduti a marzo!
    expect(mar.soldRevenue).toBe(270);
    expect(mar.realizedProfit).toBe(100); // 60 + 40
  });
});

describe('BLOCCO P2B — Abbonamenti (scadenze nel periodo vs costo equivalente normalizzato)', () => {
  const txs = [
    // Annuale 120€ con scadenza il 15 gennaio -> equivalente mensile 10€, settimanale 2.31€
    {
      id: 'sub-year',
      type: 'expense',
      amount: 120,
      date: '2026-01-15',
      recurrence_start_date: '2026-01-15',
      description: 'Dominio + Hosting',
      is_recurring: true,
      recurrence_frequency: 'yearly',
      is_suspended: false,
    },
    // Mensile 20€ ogni 5 del mese -> equivalente mensile 20€, annuale 240€
    {
      id: 'sub-month',
      type: 'expense',
      amount: 20,
      date: '2026-01-05',
      recurrence_start_date: '2026-01-05',
      description: 'Figma Pro',
      is_recurring: true,
      recurrence_frequency: 'monthly',
      is_suspended: false,
    },
    // Sospeso 50€/mese -> escluso dai totali
    {
      id: 'sub-paused',
      type: 'expense',
      amount: 50,
      date: '2026-01-01',
      recurrence_start_date: '2026-01-01',
      description: 'Tool in pausa',
      is_recurring: true,
      recurrence_frequency: 'monthly',
      is_suspended: true,
    },
    // Figlio materializzato -> NON è un parent, non deve essere contato doppio
    {
      id: 'child-1',
      type: 'expense',
      amount: 20,
      date: '2026-02-05',
      recurrence_parent_id: 'sub-month',
      is_recurring: false,
    },
  ];

  it('distingue correttamente scadenza effettiva nel periodo (getRecurrenceDates) da costo normalizzato', () => {
    // Gennaio: scadono sia l'annuale (120) sia il mensile (20) = 140€
    const jan = summarizeSubscriptionsForPeriod(txs, {
      scope: 'month',
      startIso: '2026-01-01',
      endIso: '2026-01-31',
    });
    expect(jan.activeCount).toBe(2);
    expect(jan.suspendedCount).toBe(1);
    expect(jan.dueInPeriod).toBe(140);
    expect(jan.occurrencesCount).toBe(2);
    expect(jan.normalizedMonthly).toBe(30); // 10 + 20
    expect(jan.normalizedYearly).toBe(360); // 120 + 240
    expect(jan.normalizedForScope).toBe(30);

    // Febbraio: scade SOLO il mensile (20€), mentre il costo normalizzato mensile resta 30€!
    const feb = summarizeSubscriptionsForPeriod(txs, {
      scope: 'month',
      startIso: '2026-02-01',
      endIso: '2026-02-28',
    });
    expect(feb.dueInPeriod).toBe(20);
    expect(feb.occurrencesCount).toBe(1);
    expect(feb.normalizedMonthly).toBe(30);

    // Scope settimana: normalizedForScope è settimanale (360 / 52 = 6.92)
    const wk = summarizeSubscriptionsForPeriod(txs, {
      scope: 'week',
      startIso: '2026-02-02',
      endIso: '2026-02-08',
    });
    expect(wk.dueInPeriod).toBe(20);
    expect(wk.normalizedWeekly).toBe(6.92);
    expect(wk.normalizedForScope).toBe(6.92);
  });
});

describe('BLOCCO P2B — Vincoli pragmatici ⚙ Impostazioni', () => {
  it('espone il pulsante ⚙ solo sulle sotto-tab con reali impostazioni e non su Clienti/Progetti/Preventivi', () => {
    const withSettings = [
      'src/mobile/views/m-agenda.js',
      'src/mobile/views/m-finances.js',
      'src/mobile/views/m-subscriptions.js',
      'src/mobile/views/m-body.js',
      'src/mobile/views/m-services.js',
    ];
    for (const file of withSettings) {
      const src = readFileSync(resolve(file), 'utf8');
      expect(src, `${file} dovrebbe esporre ⚙ Impostazioni`).toContain("mi('settings'");
    }

    const withoutSettings = [
      'src/mobile/views/m-clients.js',
      'src/mobile/views/m-projects.js',
      'src/mobile/views/m-quotes.js',
    ];
    for (const file of withoutSettings) {
      const src = readFileSync(resolve(file), 'utf8');
      expect(src, `${file} non deve avere un ⚙ vuoto`).not.toContain("mi('settings'");
    }
  });
});
