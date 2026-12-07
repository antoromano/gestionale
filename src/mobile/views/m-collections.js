// src/mobile/views/m-collections.js
// Vista Mobile iOS-native per "Raccolte Tipizzate ad Albero" + "Waiting":
//  • Navigazione albero cartelle/raccolte
//  • 1-tap Lookup-First sui "Più usati" e input rapido pasti/voci (0€ se matchati)
//  • Gestione approvazioni coda persistente Waiting

import { header, mi, esc, todayIso, openSheet } from '../ui.js';
import { showToast, showToastWithAction } from '../../utils/toast.js';
import { BRIDGE_TYPES, resolveItemBaseServing } from '../../services/collections-core.js';
import {
  getCollectionTree,
  getCollection,
  listCollectionItems,
  getCollectionSummary,
  logCollectionUsage,
  undoCollectionLogActions,
  resolveCollectionInput,
  commitResolvedCollectionDraft,
} from '../../services/collections.js';
import {
  WAITING_KINDS,
  listWaitingItems,
  getPendingWaitingCount,
  approveWaitingItem,
  rejectWaitingItem,
  enqueueCollectionDraftToWaiting,
} from '../../services/waiting.js';

let activeSection = 'collections'; // 'collections' | 'waiting'
let selectedCollectionId = null;
let mobileSearch = '';

function renderFolderList(node, depth = 0) {
  const pad = depth * 12;
  return `
    <div style="padding-left:${pad}px;">
      <div class="m-small" style="padding:8px 4px 4px;font-weight:600;">${esc(node.icon || '📁')} ${esc(node.name)}</div>
      ${node.collections.map(c => renderColRow(c)).join('')}
      ${node.children.map(ch => renderFolderList(ch, depth + 1)).join('')}
    </div>`;
}

function renderColRow(c) {
  const bridge = c.bridge_config?.type ? BRIDGE_TYPES[c.bridge_config.type] : null;
  return `
    <button type="button" class="m-row" data-open-col="${esc(c.id)}">
      <span class="m-icon-badge">${esc(c.icon || '🗂️')}</span>
      <span class="m-row-main">
        <span class="m-row-title">${esc(c.name)}</span>
        <span class="m-row-sub">${esc(c.description || `${(c.schema_fields || []).length} campi`)}</span>
      </span>
      <span class="m-row-end">
        ${bridge ? `<span class="m-tag green">${esc(bridge.shortBadge)}</span>` : ''}
        ${mi('chevron', 18)}
      </span>
    </button>`;
}

export function render(container, ctx) {
  if (!ctx?._internalRerender) {
    if (ctx?.params?.tab === 'waiting') {
      activeSection = 'waiting';
      selectedCollectionId = null;
    } else if (ctx?.params?.collectionId) {
      activeSection = 'collections';
      selectedCollectionId = ctx.params.collectionId;
    } else {
      activeSection = 'collections';
      selectedCollectionId = null;
      mobileSearch = '';
    }
  }

  const pendingCount = getPendingWaitingCount();
  const activeCol = selectedCollectionId ? getCollection(selectedCollectionId) : null;

  if (activeSection === 'collections' && activeCol) {
    renderCollectionDetail(container, ctx, activeCol);
    return;
  }

  const tree = getCollectionTree();
  const waitingItems = listWaitingItems({ status: 'pending' });

  container.innerHTML = `
    ${header({
      title: activeSection === 'waiting' ? 'Waiting' : 'Raccolte',
      subtitle: activeSection === 'waiting'
        ? `${pendingCount} in attesa di approvazione`
        : 'Albero tipizzato & Lookup-First',
      back: true,
      initial: ctx.initial,
    })}
    <div class="m-page">
      <div class="m-choice-row m-mb-3" role="tablist">
        <button type="button" class="m-pill" data-sec="collections" aria-pressed="${activeSection === 'collections'}">Raccolte</button>
        <button type="button" class="m-pill" data-sec="waiting" aria-pressed="${activeSection === 'waiting'}">
          Waiting ${pendingCount > 0 ? `(${pendingCount})` : ''}
        </button>
      </div>

      ${activeSection === 'collections' ? `
        <div class="m-list">
          ${tree.roots.length === 0 && tree.unassigned.length === 0
            ? '<div class="m-empty">Nessuna raccolta ancora. Crea o importa CSV/JSON dalla Vista Desktop.</div>'
            : `
              ${tree.roots.map(r => renderFolderList(r, 0)).join('')}
              ${tree.unassigned.map(c => renderColRow(c)).join('')}
            `}
        </div>
      ` : `
        <div class="m-list">
          ${waitingItems.length === 0
            ? '<div class="m-empty">Nessuna voce in attesa di approvazione.</div>'
            : waitingItems.map(w => {
                const meta = WAITING_KINDS[w.kind] || { label: w.kind, icon: '⏳' };
                return `
                  <div class="m-row" style="flex-direction:column;align-items:stretch;gap:8px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                      <span class="m-tag amber">${esc(meta.icon)} ${esc(meta.label)}</span>
                      <span class="m-small">${esc(String(w.created_at || '').slice(0, 10))}</span>
                    </div>
                    <div>
                      <div class="m-row-title">${esc(w.title)}</div>
                      ${w.summary ? `<div class="m-row-sub">${esc(w.summary)}</div>` : ''}
                    </div>
                    <div style="display:flex;gap:8px;">
                      <button type="button" class="m-btn m-btn-primary" data-w-approve="${esc(w.id)}">Approva</button>
                      <button type="button" class="m-btn" data-w-reject="${esc(w.id)}">Rifiuta</button>
                    </div>
                  </div>`;
              }).join('')}
        </div>
      `}
    </div>`;

  container.querySelectorAll('[data-sec]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeSection = btn.dataset.sec;
      render(container, { ...ctx, _internalRerender: true });
    });
  });

  container.querySelectorAll('[data-open-col]').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedCollectionId = btn.dataset.openCol;
      mobileSearch = '';
      render(container, { ...ctx, _internalRerender: true });
    });
  });

  container.querySelectorAll('[data-w-approve]').forEach(btn => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await approveWaitingItem(btn.dataset.wApprove, { saveNewItems: true });
        showToast('Voce approvata e applicata.', 'success');
        render(container, { ...ctx, _internalRerender: true });
      } catch (err) {
        btn.disabled = false;
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-w-reject]').forEach(btn => {
    btn.addEventListener('click', () => {
      rejectWaitingItem(btn.dataset.wReject);
      showToast('Voce rifiutata.', 'info');
      render(container, { ...ctx, _internalRerender: true });
    });
  });
}

async function renderCollectionDetail(container, ctx, col) {
  const bridge = col.bridge_config?.type ? BRIDGE_TYPES[col.bridge_config.type] : null;
  container.innerHTML = `
    ${header({
      title: `${col.icon || '🗂️'} ${col.name}`,
      subtitle: bridge ? bridge.label : `${(col.schema_fields || []).length} campi`,
      back: false,
      right: `<button type="button" class="m-link" id="m-col-back-tree">‹ Tutte</button>`,
      initial: ctx.initial,
    })}
    <div class="m-page" id="m-col-detail-body">
      <div class="m-empty">Caricamento…</div>
    </div>`;

  container.querySelector('#m-col-back-tree')?.addEventListener('click', () => {
    selectedCollectionId = null;
    render(container, { ...ctx, _internalRerender: true });
  });

  const body = container.querySelector('#m-col-detail-body');
  const [summary, pageRes] = await Promise.all([
    getCollectionSummary(col.id, { topN: 6 }),
    listCollectionItems(col.id, { search: mobileSearch, page: 1, pageSize: 30 }),
  ]);
  if (!body.isConnected) return;

  const fields = (col.schema_fields || []).slice(0, 4);

  body.innerHTML = `
    <form id="m-col-lookup-form" class="m-section" style="display:flex;gap:8px;">
      <input type="text" id="m-col-lookup-input" class="m-input" style="flex:1;" placeholder="Es. 250g riso basmati, 200ml latte…" autocomplete="off" />
      <button type="submit" class="m-btn m-btn-primary m-btn-auto">Log</button>
    </form>

    ${summary.topUsed.length > 0 ? `
      <section class="m-section">
        <div class="m-section-head">
          <h2>Più usati (1 tap)</h2>
          <span class="m-small">${summary.totalCount} voci</span>
        </div>
        <div class="m-choice-row" style="flex-wrap:wrap;">
          ${summary.topUsed.map(it => `
            <button type="button" class="m-pill" data-tap-log="${esc(it.id)}">
              + ${esc(it.title)}
            </button>`).join('')}
        </div>
      </section>
    ` : ''}

    <section class="m-section">
      <input type="search" id="m-col-search" class="m-input m-mb-3" placeholder="Filtra elementi…" value="${esc(mobileSearch)}" />
      <div class="m-list">
        ${pageRes.items.length === 0 ? '<div class="m-empty">Nessun elemento trovato.</div>' : pageRes.items.map(it => {
          const previewVals = fields
            .map(f => {
              const v = it.data?.[f.key];
              return v !== null && v !== undefined && v !== '' ? `${f.label}: ${v}${f.unit ? f.unit : ''}` : '';
            })
            .filter(Boolean)
            .join(' · ');
          return `
            <button type="button" class="m-row" data-tap-log="${esc(it.id)}">
              <span class="m-row-main">
                <span class="m-row-title">${esc(it.title)}</span>
                <span class="m-row-sub">${esc(previewVals || 'Tocca per registrare')}</span>
              </span>
              <span class="m-row-end">
                ${it.usage_count > 0 ? `<span class="m-tag">${it.usage_count}×</span>` : '<span class="m-tag green">+ Log</span>'}
              </span>
            </button>`;
        }).join('')}
      </div>
    </section>
  `;

  const itemsMap = new Map([...summary.topUsed, ...pageRes.items].map(i => [i.id, i]));

  body.querySelectorAll('[data-tap-log]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      const item = itemsMap.get(btn.dataset.tapLog);
      if (!item) return;
      btn.disabled = true;
      try {
        const serving = col.bridge_config?.type === 'scale_and_sum_to_body'
          ? resolveItemBaseServing(item, col.bridge_config)
          : { quantity: 1, unit: '' };
        const res = await logCollectionUsage({
          collectionId: col.id,
          item,
          quantity: serving.quantity,
          unit: serving.unit,
          logDate: todayIso(),
        });
        showToastWithAction(
          `Salvato: ${item.title} (${serving.quantity}${serving.unit ? ` ${serving.unit}` : ''})`,
          'Annulla',
          async () => {
            await undoCollectionLogActions([res.undoToken]);
            renderCollectionDetail(container, ctx, col);
          },
          { durationMs: 5000 },
        );
        renderCollectionDetail(container, ctx, col);
      } catch (err) {
        btn.disabled = false;
        showToast(`Errore salvataggio: ${err.message}`, 'error');
      }
    });
  });

  let searchTimer = null;
  body.querySelector('#m-col-search')?.addEventListener('input', (e) => {
    mobileSearch = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => renderCollectionDetail(container, ctx, col), 180);
  });

  body.querySelector('#m-col-lookup-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = body.querySelector('#m-col-lookup-input');
    const rawText = inp?.value.trim() || '';
    if (!rawText) return;
    try {
      const res = await resolveCollectionInput({ collectionId: col.id, rawText, logDate: todayIso() });
      if (res.status === 'saved') {
        inp.value = '';
        showToastWithAction(`Salvato (0€): ${res.summary}`, 'Annulla', async () => {
          await undoCollectionLogActions(res.undoTokens);
          renderCollectionDetail(container, ctx, col);
        }, { durationMs: 5000 });
        renderCollectionDetail(container, ctx, col);
      } else {
        openSheet({
          title: 'Conferma stima IA',
          body: `
            <p class="m-muted m-mb-3">${esc(res.summary)}</p>
            <div class="m-list">
              ${(res.estimated || []).map(est => `
                <div class="m-row">
                  <span class="m-row-main">
                    <span class="m-row-title">${esc(est.proposedItem?.title || est.entry.name)}</span>
                    <span class="m-row-sub">${est.computedValues ? `${est.computedValues.calories_kcal} kcal · P:${est.computedValues.protein_g}g` : 'Nuovo elemento stimato'}</span>
                  </span>
                </div>`).join('')}
            </div>`,
          footer: `
            <button type="button" class="m-btn" data-m-to-waiting>Waiting</button>
            <button type="button" class="m-btn m-btn-primary" data-m-commit>Conferma</button>`,
          onMount(el, close) {
            el.querySelector('[data-m-to-waiting]').addEventListener('click', () => {
              enqueueCollectionDraftToWaiting(res, { source: 'mobile' });
              close();
              inp.value = '';
              showToast('Spostato in Waiting.', 'success');
            });
            el.querySelector('[data-m-commit]').addEventListener('click', async () => {
              await commitResolvedCollectionDraft(res, { saveNewItems: true });
              close();
              inp.value = '';
              showToast('Salvato e aggiunto in raccolta.', 'success');
              renderCollectionDetail(container, ctx, col);
            });
          },
        });
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}
