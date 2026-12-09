// src/utils/apple-menu.js
// Helper leggero per menu a tendina compatti stile Apple ("Filtra & Ordina ▾", "Azioni ▾").
// Usa <details class="apple-menu"> nativo, chiude automaticamente cliccando fuori o premendo Esc.

let globalBound = false;

function ensureGlobalDismiss() {
  if (globalBound || typeof document === 'undefined') return;
  globalBound = true;
  document.addEventListener('click', (e) => {
    const inside = e.target.closest('details.apple-menu');
    document.querySelectorAll('details.apple-menu[open]').forEach(el => {
      if (el !== inside) el.removeAttribute('open');
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('details.apple-menu[open]').forEach(el => el.removeAttribute('open'));
  });
}

/**
 * Genera l'HTML di un menu compatto stile Apple.
 * @param {{ id?: string, label: string, badge?: string|number, align?: 'left'|'right', bodyHtml: string, btnClass?: string }} opts
 */
export function renderAppleMenu({ id = '', label, badge = '', align = 'right', bodyHtml, btnClass = 'btn btn-secondary' }) {
  ensureGlobalDismiss();
  return `
    <details class="apple-menu apple-menu-${align}" ${id ? `id="${id}"` : ''}>
      <summary class="${btnClass} apple-menu-trigger">
        <span>${label}</span>
        ${badge !== '' && badge !== null && badge !== undefined ? `<span class="badge badge-blue badge-sm">${badge}</span>` : ''}
        <span class="apple-menu-caret" aria-hidden="true">▾</span>
      </summary>
      <div class="apple-menu-panel">
        ${bodyHtml}
      </div>
    </details>`;
}

/** Chiude tutti i menu Apple aperti nella pagina (es. dopo aver cliccato una voce d'azione). */
export function closeAppleMenus() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('details.apple-menu[open]').forEach(el => el.removeAttribute('open'));
}
