// src/mobile/views/m-trash.js
// Cestino Mobile: visualizza tutti gli elementi eliminati (soft-deleted) raggruppabili per tipo,
// con ripristino 1-tap + toast "Annulla", eliminazione definitiva singola e "Svuota cestino".

import { store } from '../../services/store.js';
import { showToast, showToastWithAction } from '../../utils/toast.js';
import { hapticLight, hapticSuccess, hapticWarning } from '../haptics.js';
import { header, mi, esc, relativeDay, dayOf, clientName, confirmSheet } from '../ui.js';

const COLLECTION_META = {
  todos: { label: 'To-do', icon: 'tasks', tone: '' },
  appointments: { label: 'Eventi', icon: 'calendar', tone: 'amber' },
  finance_transactions: { label: 'Movimenti', icon: 'wallet', tone: 'green' },
  trading_items: { label: 'Compravendita', icon: 'arrowUpRight', tone: 'purple' },
  projects: { label: 'Progetti', icon: 'folder', tone: '' },
  clients: { label: 'Clienti', icon: 'user', tone: 'amber' },
  quotes: { label: 'Preventivi', icon: 'doc', tone: '' },
  payments: { label: 'Pagamenti', icon: 'wallet', tone: 'green' },
  services_catalog: { label: 'Servizi', icon: 'package', tone: '' },
  services: { label: 'Servizi', icon: 'package', tone: '' },
  subscriptions: { label: 'Abbonamenti', icon: 'refresh', tone: 'purple' },
  recurring_costs: { label: 'Costi fissi', icon: 'wallet', tone: 'red' },
  brain_memories: { label: 'Note', icon: 'note', tone: 'purple' },
  brain_facts: { label: 'Fatti', icon: 'note', tone: 'purple' },
  food_diary_entries: { label: 'Nutrizione', icon: 'flame', tone: 'green' },
};

const state = { filter: 'all' };

function itemTitle(collection, item) {
  if (!item) return 'Elemento';
  if (collection === 'clients') return clientName(item);
  return item.title
    || item.name
    || item.description
    || item.quote_number
    || item.fact_key
    || item.company_name
    || (item.content ? String(item.content).slice(0, 60) : '')
    || 'Elemento senza titolo';
}

function itemSubtitle(collection, item) {
  const meta = COLLECTION_META[collection]?.label || collection;
  const deletedDay = item.deleted_at ? relativeDay(dayOf(item.deleted_at)) : '';
  return [meta, deletedDay ? `Eliminato: ${deletedDay}` : ''].filter(Boolean).join(' · ');
}

export function render(container, ctx) {
  const allTrash = store.getAllTrash();
  const collections = [...new Set(allTrash.map(x => x.collection))];
  if (state.filter !== 'all' && !collections.includes(state.filter)) {
    state.filter = 'all';
  }

  const visible = state.filter === 'all'
    ? allTrash
    : allTrash.filter(x => x.collection === state.filter);

  container.innerHTML = `
    ${header({
      title: 'Cestino',
      subtitle: allTrash.length
        ? `${allTrash.length} ${allTrash.length === 1 ? 'elemento eliminato' : 'elementi eliminati'}`
        : 'Nessun elemento nel cestino',
      back: true,
      profile: false,
      right: allTrash.length
        ? `<button type="button" class="m-link m-tone-red" id="tr-empty">Svuota</button>`
        : '',
    })}
    <div class="m-page">
      ${collections.length > 1 ? `
        <div class="m-pills" data-no-swipe role="group" aria-label="Filtra per categoria">
          <button type="button" class="m-pill" data-tr-filter="all" aria-pressed="${state.filter === 'all'}">Tutti (${allTrash.length})</button>
          ${collections.map(col => {
            const count = allTrash.filter(x => x.collection === col).length;
            const label = COLLECTION_META[col]?.label || col;
            return `<button type="button" class="m-pill" data-tr-filter="${esc(col)}" aria-pressed="${state.filter === col}">${esc(label)} (${count})</button>`;
          }).join('')}
        </div>` : ''}

      <div class="m-list">
        ${visible.length ? visible.map(({ collection, item }) => {
          const meta = COLLECTION_META[collection] || { label: collection, icon: 'trash', tone: '' };
          return `
            <div class="m-row">
              <span class="m-icon-badge ${meta.tone}">${mi(meta.icon, 18)}</span>
              <span class="m-row-main">
                <span class="m-row-title">${esc(itemTitle(collection, item))}</span>
                <span class="m-row-sub">${esc(itemSubtitle(collection, item))}</span>
              </span>
              <span class="m-row-end">
                <button type="button" class="m-icon-btn m-icon-btn-sm" data-tr-restore="${esc(item.id)}" data-tr-col="${esc(collection)}" aria-label="Ripristina">${mi('restore', 17)}</button>
                <button type="button" class="m-icon-btn m-icon-btn-sm m-icon-btn-danger" data-tr-purge="${esc(item.id)}" data-tr-col="${esc(collection)}" aria-label="Elimina definitivamente">${mi('trash', 17)}</button>
              </span>
            </div>`;
        }).join('') : `
          <div class="m-empty">
            Il cestino è vuoto. Gli elementi eliminati restano qui finché non li ripristini o svuoti il cestino.
          </div>`}
      </div>
    </div>`;

  container.querySelectorAll('[data-tr-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      hapticLight();
      state.filter = btn.dataset.trFilter;
      ctx.refresh();
    });
  });

  container.querySelectorAll('[data-tr-restore]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.trRestore;
      const col = btn.dataset.trCol;
      if (!store.restoreFromTrash(col, id)) return;
      hapticSuccess();
      ctx.refresh();
      showToastWithAction('Elemento ripristinato.', 'Annulla', () => {
        store.moveToTrash(col, id);
        hapticLight();
        ctx.refresh();
      }, { durationMs: 5000 });
    });
  });

  container.querySelectorAll('[data-tr-purge]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.trPurge;
      const col = btn.dataset.trCol;
      confirmSheet({
        title: 'Elimina definitivamente',
        message: 'Questa operazione rimuove l\'elemento in modo permanente e non può essere annullata.',
        confirmLabel: 'Elimina per sempre',
        danger: true,
        onConfirm: () => {
          store.permanentDelete(col, id);
          hapticWarning();
          showToast('Elemento eliminato definitivamente.', 'info', 2600);
          ctx.refresh();
        },
      });
    });
  });

  container.querySelector('#tr-empty')?.addEventListener('click', () => {
    confirmSheet({
      title: 'Svuota cestino',
      message: `Vuoi eliminare definitivamente tutti i ${allTrash.length} elementi nel cestino? L'operazione non può essere annullata.`,
      confirmLabel: 'Svuota tutto',
      danger: true,
      onConfirm: () => {
        store.emptyTrash();
        hapticWarning();
        showToast('Cestino svuotato.', 'info', 2600);
        ctx.refresh();
      },
    });
  });
}
