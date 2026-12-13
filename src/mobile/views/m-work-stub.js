// src/mobile/views/m-work-stub.js
// Viste P2A di instradamento pulito per Preventivi, Servizi e Abbonamenti sotto tab "Lavoro".
// Mostra i dati reali presenti in store con azioni rapide già attive (es. gestione pagamenti preventivi),
// in attesa delle viste editoriali dedicate di P2B.

import { store } from '../../services/store.js';
import { setUiMode } from '../../utils/device.js';
import { header, mi, esc, eur, clientName } from '../ui.js';
import { openQuotePaymentSheet } from '../forms.js';

const QUOTE_TONE = { accettato: 'green', inviato: 'blue', bozza: '', rifiutato: 'red', scaduto: 'amber' };

function renderQuotes(container, ctx) {
  const quotes = store.getAll('quotes')
    .sort((a, b) => String(b.created_at || b.issue_date || '').localeCompare(String(a.created_at || a.issue_date || '')));
  const clientsById = new Map(store.getAll('clients').map(c => [c.id, c]));
  const totalAgreed = quotes
    .filter(q => q.status === 'accettato')
    .reduce((sum, q) => sum + (Number(q.agreed_total) || 0), 0);

  container.innerHTML = `
    ${header({
      title: 'Preventivi',
      subtitle: `${quotes.length} in archivio · ${eur(totalAgreed)} accettati`,
      back: ctx.canGoBack,
      initial: ctx.initial,
    })}
    <div class="m-page">
      <div class="m-list">
        ${quotes.length ? quotes.slice(0, 60).map(q => {
          const client = q.client_id ? clientsById.get(q.client_id) : null;
          const tone = QUOTE_TONE[q.status] || '';
          return `
            <button type="button" class="m-row" data-open-quote="${esc(q.id)}">
              <span class="m-icon-badge ${tone}">${mi('doc', 19)}</span>
              <span class="m-row-main">
                <span class="m-row-title">${esc(q.quote_number ? `${q.quote_number} · ` : '')}${esc(q.title || 'Preventivo')}</span>
                <span class="m-row-sub">${esc([clientName(client), q.work_status || '', q.agreed_total ? eur(q.agreed_total) : ''].filter(Boolean).join(' · ') || 'Tocca per stato e incassi')}</span>
              </span>
              <span class="m-row-end">
                <span class="m-tag ${tone}">${esc(q.status || 'bozza')}</span>
                ${mi('chevron', 17)}
              </span>
            </button>`;
        }).join('') : '<div class="m-empty">Nessun preventivo in archivio.</div>'}
      </div>

      <div class="m-card m-card-compact">
        <p class="m-small m-mb-2">Il builder preventivi mobile completo è in arrivo. Intanto puoi aggiornare stati e incassi toccando un preventivo, oppure aprire l'editor PDF completo su Vista Desktop.</p>
        <button type="button" class="m-btn m-btn-sm m-btn-block" data-open-desktop>${mi('monitor', 17)} Apri Vista Desktop</button>
      </div>
    </div>`;

  container.querySelectorAll('[data-open-quote]').forEach(btn => {
    btn.addEventListener('click', () => {
      openQuotePaymentSheet(btn.dataset.openQuote, { onChange: () => ctx.refresh() });
    });
  });
  container.querySelector('[data-open-desktop]')?.addEventListener('click', () => setUiMode('desktop'));
}

function renderServices(container, ctx) {
  const services = store.getAll('services')
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  container.innerHTML = `
    ${header({
      title: 'Servizi',
      subtitle: `${services.length} a listino`,
      back: ctx.canGoBack,
      initial: ctx.initial,
    })}
    <div class="m-page">
      <div class="m-list">
        ${services.length ? services.slice(0, 80).map(s => `
          <div class="m-row">
            <span class="m-icon-badge">${mi('package', 19)}</span>
            <span class="m-row-main">
              <span class="m-row-title">${esc(s.name || 'Servizio')}</span>
              <span class="m-row-sub">${esc([s.category || '', s.unit || '', s.description ? String(s.description).slice(0, 64) : ''].filter(Boolean).join(' · ') || 'Listino servizi')}</span>
            </span>
            <span class="m-row-end"><span class="m-amount">${eur(s.base_price ?? s.price ?? 0)}</span></span>
          </div>`).join('') : '<div class="m-empty">Nessun servizio nel listino.</div>'}
      </div>

      <div class="m-card m-card-compact">
        <p class="m-small m-mb-2">L'editor mobile del listino Servizi arriverà nel prossimo aggiornamento. Puoi consultare qui le tariffe o modificarle da Vista Desktop.</p>
        <button type="button" class="m-btn m-btn-sm m-btn-block" data-open-desktop>${mi('monitor', 17)} Apri Vista Desktop</button>
      </div>
    </div>`;

  container.querySelector('[data-open-desktop]')?.addEventListener('click', () => setUiMode('desktop'));
}

function renderSubscriptions(container, ctx) {
  const subs = store.getAll('subscriptions');
  const activeSubs = subs.filter(s => s.status === 'active' || s.status === 'attivo');
  const recurringCosts = store.getAll('recurring_costs');
  const clientsById = new Map(store.getAll('clients').map(c => [c.id, c]));
  const totalMrr = activeSubs.reduce((sum, s) => sum + (Number(s.monthly_amount ?? s.amount) || 0), 0);

  container.innerHTML = `
    ${header({
      title: 'Abbonamenti',
      subtitle: `${activeSubs.length} canoni attivi · ${eur(totalMrr)}/mese`,
      back: ctx.canGoBack,
      initial: ctx.initial,
    })}
    <div class="m-page">
      <section class="m-section">
        <div class="m-section-head"><h2>Canoni clienti</h2></div>
        <div class="m-list">
          ${subs.length ? subs.slice(0, 60).map(s => {
            const client = s.client_id ? clientsById.get(s.client_id) : null;
            const active = s.status === 'active' || s.status === 'attivo';
            return `
              <div class="m-row">
                <span class="m-icon-badge ${active ? 'green' : ''}">${mi('refresh', 18)}</span>
                <span class="m-row-main">
                  <span class="m-row-title">${esc(s.name || s.service_name || clientName(client) || 'Abbonamento')}</span>
                  <span class="m-row-sub">${esc([clientName(client), s.billing_cycle || 'mensile'].filter(Boolean).join(' · '))}</span>
                </span>
                <span class="m-row-end">
                  <span class="m-amount ${active ? 'm-in' : ''}">${eur(s.monthly_amount ?? s.amount ?? 0)}</span>
                </span>
              </div>`;
          }).join('') : '<div class="m-empty">Nessun abbonamento cliente registrato.</div>'}
        </div>
      </section>

      ${recurringCosts.length ? `
        <section class="m-section">
          <div class="m-section-head"><h2>Costi ricorrenti</h2></div>
          <div class="m-list">
            ${recurringCosts.slice(0, 40).map(c => `
              <div class="m-row">
                <span class="m-icon-badge red">${mi('wallet', 18)}</span>
                <span class="m-row-main">
                  <span class="m-row-title">${esc(c.name || c.title || 'Costo fisso')}</span>
                  <span class="m-row-sub">${esc([c.category || '', c.frequency || 'mensile'].filter(Boolean).join(' · '))}</span>
                </span>
                <span class="m-row-end"><span class="m-amount">${eur(-(Number(c.amount) || 0))}</span></span>
              </div>`).join('')}
          </div>
        </section>` : ''}

      <div class="m-card m-card-compact">
        <p class="m-small m-mb-2">La gestione completa di Abbonamenti e rinnovi su Mobile è in arrivo nel prossimo blocco.</p>
        <button type="button" class="m-btn m-btn-sm m-btn-block" data-open-desktop>${mi('monitor', 17)} Apri Vista Desktop</button>
      </div>
    </div>`;

  container.querySelector('[data-open-desktop]')?.addEventListener('click', () => setUiMode('desktop'));
}

export function render(container, ctx, route) {
  if (route === 'quotes') return renderQuotes(container, ctx);
  if (route === 'services') return renderServices(container, ctx);
  return renderSubscriptions(container, ctx);
}
