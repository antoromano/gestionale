# Riepilogo Tecnico — Riscrittura UI/UX Desktop macOS (`Gestionale1`)

## 1. Obiettivo e Vincoli Rispettati
Riscrittura completa del livello di presentazione **Desktop** secondo **Apple Human Interface Guidelines per macOS**, **Impeccable** ed **Emil Kowalski Motion Engineering**, mantenendo intatta al 100% la logica applicativa:

- **Zero modifiche a logica di business, database o test**: nessuna modifica a `src/services/*`, `src/utils/*`, `supabase/*` o `tests/*`.
- **Zero attributi `style=` inline** in `index.html` e in tutti i 20 moduli `src/modules/*.js`.
- **Zero `transition: all`** nei fogli di stile `src/styles/*.css`.
- **132/132 test automatici superati** (`npm test`) e build di produzione Vite pulita (`npm run build`).

---

## 2. Architettura Design System & Shell macOS
- **[index.html](index.html)**, **[main.css](src/styles/main.css)**, **[ui.css](src/styles/ui.css)**, **[main.js](src/main.js)**, **[shell.js](src/modules/shell.js)**:
  - **Cromia macOS riposante**: canvas `#F5F5F7`, superfici elevate `#FFFFFF`, divisori sottili `1px` (`rgba(0, 0, 0, 0.08)`), blu di sistema accessibile `#0066CC` (`5.57:1` su bianco) e gerarchia tipografica WCAG AAA/AA (`#1D1D1F` / `#48484A` / `#636366`).
  - **Sidebar traslucida con vibranza**: `232px` con `backdrop-filter: blur(20px) saturate(1.4)` (con fallback automatico solido per `@media (prefers-reduced-transparency: reduce)`), sezioni ordinate, stati attivi stile Finder/Linear senza barre verticali colorate laterali e collasso persistente (`⌘\`).
  - **Toolbar superiore unificata (`54px`)**: toggle sidebar, navigazione `< Indietro` contestuale per sottoviste e cronologia, titolo vista conciso, **Quick Inbox** centrale stile Spotlight (`⌘K` / `Ctrl+K`), chip coda note, indicatore discreto **Cloud Sync** con popover origin-aware e pulsante **Inspector AI** (`⌘J` / `Ctrl+J`).
  - **Tipografia e numeri tabulari**: stack nativo macOS (`-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', sans-serif`) e `font-variant-numeric: tabular-nums` con `'SF Mono', 'JetBrains Mono', monospace` su tutte le valute, KPI, orari, pesi e celle della matrice allenamenti.

---

## 3. Ergonomia Keyboard-First, AI Inspector & Performance 60fps
- **[ai-assistant.js](src/modules/ai-assistant.js)**:
  - Riscritto come vero **macOS Inspector Panel** laterale destro non bloccante (`pointer-events: none` sull'overlay, `460px` espandibile a `720px` con preferenza persistita), animato via GPU (`translate3d` + `opacity` in `210ms` con curva `cubic-bezier(0.22, 1, 0.36, 1)`), scorciatoia `⌘Enter` per elaborare e rilascio garantito dello stream microfono in chiusura.
- **Scorciatoie globali ([shell.js](src/modules/shell.js))**:
  - `⌘K` / `Ctrl+K`: focus/selezione istantanea (`0ms`) sulla Quick Inbox.
  - `⌘J` / `Ctrl+J`: apertura/chiusura rapida dell'Inspector AI.
  - `⌘\` / `Ctrl+\`: mostra/nascondi sidebar su Desktop.
  - `Esc`: chiusura gerarchica (popover Cloud/Coda → modale attiva → Inspector AI → blur Quick Inbox).
- **Eliminazione layout thrashing e memory leak WebGL**:
  - Rimosso `attachSpringTiltCards` da tutti i moduli lista/card (eliminando `getBoundingClientRect()` su `mousemove` e `will-change` permanente).
  - Corretto il ciclo di vita WebGL (`.dispose()` anziché `.destroy()`) in `body.js`, `brain.js` e `ai-assistant.js`, rimuovendo loop 3D decorativi superflui e rispettando `@media (prefers-reduced-motion: reduce)`.
  - Preservato il focus e la posizione del cursore durante la digitazione live nei campi di ricerca (`Clienti`, `Preventivi`, `To-do`, `Catalogo`, `Second Brain`) e nei prezzi unitari dell'editor preventivi.

---

## 4. Moduli Desktop Riscritti (`src/modules/*`)
1. **[dashboard.js](src/modules/dashboard.js)** — Vista *Oggi*: barra rapida nuova attività, striscia 4 KPI tabulari, split operativo Da fare / Prossimi appuntamenti e griglia Lavori in corso.
2. **[clients.js](src/modules/clients.js)** — Anagrafica a schede pulite e scheda cliente master-detail con 4 KPI economici, `segmented-tabs`, widget live GitHub commits/PR, canoni SLA/MRR, to-do mensili, preventivi e rilasci.
3. **[quotes.js](src/modules/quotes.js)** & **[quote-manager.js](src/modules/quote-manager.js)** — Tabella preventivi ad alta densità leggibile, editor modale `modal-xl` con ricalcolo in-place senza perdita di focus, autosalvataggio bozza IndexedDB e pannello gestione pagamenti/extra/avanzamento.
4. **[finances.js](src/modules/finances.js)** & **[import-panel.js](src/modules/import-panel.js)** — Cash flow mensile, breakdown categorie, compravendita con ROI/margine orario, ricorrenze idempotenti e wizard CSV/Excel locale.
5. **[todos.js](src/modules/todos.js)** & **[calendar.js](src/modules/calendar.js)** — Attività raggruppate per mese e griglia calendario stile macOS Calendar (corretto anche lo shift di fuso orario UTC sulle date locali) + vista Agenda.
6. **[catalog.js](src/modules/catalog.js)** & **[reports.js](src/modules/reports.js)** — Listino servizi con creazione rapida preventivo e report finanziari MRR/ARR e margini.
7. **[body.js](src/modules/body.js)** — Matrice diario stile foglio di calcolo con angolo e colonna data `sticky`, celle allenamento con badge a parole complete, vista progressioni e modali con header chiaro macOS.
8. **[brain.js](src/modules/brain.js)**, **[brain-chat.js](src/modules/brain-chat.js)**, **[brain-sources.js](src/modules/brain-sources.js)**, **[brain-profile.js](src/modules/brain-profile.js)** — Chat RAG con fonti ispezionabili, importazione fonti con barra progresso, note semantiche, fatti atomici con storico versioni e grafo 3D relazionale.
9. **[settings.js](src/modules/settings.js)**, **[backup.js](src/modules/backup.js)**, **[trash.js](src/modules/trash.js)**, **[help.js](src/modules/help.js)**, **[auth-screen.js](src/modules/auth-screen.js)**, **[sync-status.js](src/modules/sync-status.js)**, **[note-queue-ui.js](src/modules/note-queue-ui.js)** — Layout stile Impostazioni di Sistema macOS, guida con mappa scorciatoie tastiera, cestino tabulare e schermata di accesso nativa.

---

## 5. Risultati Audit & Collaudo
- **Test unitari e integrazione**: `6/6` suite, `132/132` test verdi (`vitest run`).
- **Build produzione**: `vite build` completata senza errori.
- **Verifica Playwright (`1440×900` e `1280×800`)**:
  - Altezza `.top-bar`: `54px`.
  - Inspector AI: `460px` standard / `720px` espanso, `pointer-events: none` sull'overlay (non bloccante), chiusura immediata con `Esc`.
  - Overflow orizzontale (`scrollWidth > innerWidth`): `false` su tutte le 13 rotte sia a `1440×900` che a `1280×800`.
  - Errori JS runtime (`pageerror`): `0`.
