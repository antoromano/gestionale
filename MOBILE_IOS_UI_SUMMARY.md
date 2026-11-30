# Riepilogo Tecnico — UI/UX Mobile Dedicata iOS HIG (`Gestionale1`)

## 1. Obiettivo e Vincoli Architetturali Rispettati
Progettazione e realizzazione dell'interfaccia **Mobile dedicata** (*"Second Brain iOS Native"*), isolata dalla UI Desktop e aderente a **Apple Human Interface Guidelines per iOS**, **Impeccable** ed **Emil Kowalski Motion Engineering**:

- **Zero modifiche a logica di business, database o test**: nessuna modifica a `src/services/*`, `supabase/*` o `tests/*`.
- **Architettura Dual-UI con Code Splitting dinamico**:
  - [device.js](src/utils/device.js): `getUiMode()`, `setUiMode('auto' | 'mobile' | 'desktop')` su `localStorage` (`gestionale_ui_mode`) e `shouldUseMobileUi()` su `window.matchMedia('(max-width: 767px)').matches`.
  - [main.js](src/main.js): quando `shouldUseMobileUi()` è `true`, attiva `body.is-mobile-ui`, isola e nasconde `#app-shell` desktop (`hidden` + `aria-hidden="true"`) e importa dinamicamente `await import('./mobile/mobile-app.js')` (chunk separati `mobile-app-*.js` e `mobile-app-*.css` nella build Vite).
  - Switch bidirezionale: *"Passa a UI Mobile"* in [settings.js](src/modules/settings.js) (Desktop) e *"Passa a Vista Desktop"* in [m-profile.js](src/mobile/views/m-profile.js) (Mobile).

---

## 2. Design System Mobile & Motion Engineering (`src/mobile/mobile.css`)
- **Isolamento CSS totale**: tutte le regole in [mobile.css](src/mobile/mobile.css) sono scoppate sotto `body.is-mobile-ui` e caricate solo dal chunk mobile.
- **Ergonomia iOS HIG (`designing-for-ios.md`, `accessibility.md`, `typography.md`)**:
  - **Touch target `>= 44×44px`** verificati su tutti i controlli interattivi (bottoni, icone, avatar, tab, pillole, segmented control, link, fonti RAG e checkbox circolari). Zero dipendenza da `:hover`.
  - **Input `font-size: 16px`** su ogni `<input>`, `<textarea>`, `<select>` (inclusa la schermata di login mobile) per impedire lo zoom forzato di iOS Safari.
  - **Safe Area & Viewport**: pieno supporto a `env(safe-area-inset-top)` / `env(safe-area-inset-bottom)` e zero overflow orizzontale (`scrollWidth === innerWidth`) su `390×844` e `375×812`.
  - **Cromia & Contrasti WCAG AA/AAA**: canvas `#F2F2F7`, superfici `#FFFFFF` (`border-radius: 16px`, hairline `rgba(15, 23, 42, 0.07)`), accento `#2563EB`, card Briefing scura `#0F172A` con titolo `#FFFFFF` (`19:1`), banner *AI Insight* (`#EFF6FF → #F0FDF4`), testo primario `#0F172A` (`17.8:1`), secondario `#475569` (`7.58:1`) e muted `#5B677A` (`>= 5.08:1`).
  - **Tipografia nativa iOS**: stack `-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', 'Inter', sans-serif`, Large Title `29px` sulle viste primarie, titolo inline `23px` sulle sottoviste e `font-variant-numeric: tabular-nums` su tutti i KPI e importi.
- **Navigazione, Bottom Sheet & Gesture ([mobile-app.js](src/mobile/mobile-app.js), [ui.js](src/mobile/ui.js))**:
  - **Bottom Tab Bar frosted-glass** (`backdrop-filter: blur(20px) saturate(1.8)`): 5 tab (`Home`, `Agenda`, `To-do`, `Corpo`, `AI`) + **FAB circolare blu `+` rialzato**.
  - **Sottoviste secondarie**: nascondono i 5 tab mostrando la barra inferiore iOS **`← Torna a Home`**, oltre al supporto per *edge-swipe back* dal bordo sinistro.
  - **Bottom Sheet iOS autentici**: transizioni CSS GPU (`transform` + `opacity`, ingresso `260ms` e uscita asimmetrica `200ms` con curva `cubic-bezier(0.32, 0.72, 0, 1)`), **swipe-to-dismiss** con calcolo velocità e smorzamento *rubber-band* verso l'alto, feedback tattile `:active { transform: scale(0.97) }`, interruttori `.m-ios-switch` e supporto completo a `prefers-reduced-motion` e `prefers-reduced-transparency`.

---

## 3. Schermate Mobile-First (`src/mobile/views/*` & `src/mobile/forms.js`)
1. **[m-home.js](src/mobile/views/m-home.js)** (*Home / Oggi*): saluto dinamico, data, ricerca, avatar con sync dot, banner *AI Insight*, 2 Hero KPI (*Focus di oggi* blu + *Corpo & Recovery* bianco), strip 4 mini-statistiche (`Sonno`, `Kcal`, `Da fare`, `Saldo mese`), *To-do di oggi* spuntabili con toast *Annulla* 5s, *Prossimi eventi* e accesso rapido alle sottoviste.
2. **[m-calendar.js](src/mobile/views/m-calendar.js)** (*Agenda*): segmented control `Giorno | Settimana`, date strip orizzontale a 7 giorni con pillola `#2563EB` e timeline cronologica touch-friendly.
3. **[m-tasks.js](src/mobile/views/m-tasks.js)** (*To-do*): ricerca istantanea + segmented control iOS `Oggi | In arrivo | Fatti` con contatori + checkbox circolari animate.
4. **[m-body.js](src/mobile/views/m-body.js)** (*Corpo*): sostituisce la matrice desktop a 14 colonne con selettore giorno, Hero KPI *Recovery/Sonno 7gg* e *Peso 7gg*, griglia `3×2` biometria/macro editabile con 1 tap (`store.upsertBodyDailyLog`) e lista esercizi (`store.getBodyColumns()`) ordinata per semaforo di recupero (`calculateColumnRecoveryStatus()`) con logging serie/carico in bottom-sheet (`parseWorkoutNotation` + `store.upsertBodyWorkoutEntry`).
5. **[m-ai.js](src/mobile/views/m-ai.js)** (*AI: `Briefing | Chat | Coach`*): Briefing giornaliero su card `#0F172A`; Chat *"Chiedi a te stesso"* (`askPersonalRag`) con composer fisso in basso, fonti apribili in sheet, *"+ Salva regola"* (`saveRuleFromChat`) e privacy sheet nativo; Coach con *Avvocato del Diavolo*, *Elabora Coda Appunti* (`processNoteQueueBatch`) e input multimodale voce/foto.
6. **[m-add.js](src/mobile/views/m-add.js)** (*`+` Cattura Rapida*): 5 azioni rapide in bottom-sheet + box *Quick Capture* (*Metti in coda* con `store.addQueuedNote(text, 'web')` / *Elabora con IA*).
7. **Sottoviste**: [m-finances.js](src/mobile/views/m-finances.js) (KPI, movimenti e compravendita), [m-notes.js](src/mobile/views/m-notes.js) (griglia 2 colonne card pastello, fatti con storico e fonti), [m-clients.js](src/mobile/views/m-clients.js) (scheda cliente, pagamenti preventivi in sheet nativo e rimando PDF completo su Desktop), [m-search.js](src/mobile/views/m-search.js) (ricerca globale cross-entità), [m-profile.js](src/mobile/views/m-profile.js) (Cloud Sync, Verifica IA, switch Desktop, Logout con action sheet).

---

## 4. Esito Audit, Test & Collaudo Browser
- **Unit & Integration Test**: `6/6` suite, **`139/139` test verdi** (`npm test`).
- **Build & Code Splitting**: `vite build` pulita con chunk separati `mobile-app-*.js` (`37.5 kB` gzip) e `mobile-app-*.css` (`6.7 kB` gzip), mai scaricati su Desktop.
- **Collaudo Playwright (`390×844`, `375×812` e `1280×800`)**:
  - `overflowX`: `false` (`scrollWidth === innerWidth`) su tutte le viste mobile (`390×844` e `375×812`) e Desktop (`1280×800`).
  - `undersized` (`< 44×44px`): `0` controlli fuori specifica.
  - `smallInputs` (`< 16px`): `0` campi soggetto a zoom iOS Safari.
  - `pageErrors`: `0` errori runtime JS.
  - Non-regressione Desktop (`1280×800`): `isMobileBody: false`, `hasMobileCss: false`, `.top-bar` `54px`, AI Inspector `460px`.
