# Ordini di Lavoro & Piano di Collaudo — UI Mobile Dedicata ("Second Brain Mobile")

> **Scopo del documento**: Fornire a **Claude Code** gli ordini di lavoro esecutivi, l'architettura di separazione Desktop/Mobile, il Design System estratto dalla reference Figma e la checklist di collaudo.  
> **Reference Figma ispezionata**: *Second Brain App Design* (`https://www.figma.com/community/file/1667059951247418318`) — prototipo interattivo a `390×844px`.  
> **Vincolo architetturale assoluto**: **Zero modifiche** alla logica di business, allo state management (`src/services/*`), alle utility (`src/utils/*`), al database (`supabase/*`) o ai test esistenti (`tests/*`). La UI Desktop (`src/modules/*`) deve rimanere invariata al 100%.

---

## 1. Analisi della Reference Figma & Mappatura sul Nostro Backend

La reference Figma adotta uno stile **iOS-clean light mode** pensato per l'uso con una mano (*thumb-zone*): sfondo freddo `#F8FAFC`, card bianche `#FFFFFF` con bordi sottili `1px solid #E5E7EB` e raggio `16px`, accento primario Royal Blue `#2563EB`, badge icona con tintura all'8% e una **Bottom Bar a 5 tab** (`Home`, `Calendar`, `Tasks`, `Health`, `AI`) con **FAB circolare `+` rialzato** sul lato destro.

### Mappatura Schermate Figma ➔ Dati & Servizi Reali del Gestionale

| Schermata Reference | Ruolo nella nostra Mobile UI | Dati e Servizi Backend da collegare |
| :--- | :--- | :--- |
| **Splash / Auth** | Login esistente (`auth-screen.js`) stilizzato mobile-first | `src/services/auth.js`, `src/services/cloud.js` |
| **1. Home** | **Oggi** (Hero card + Mini stats + Task di oggi + Prossimi eventi + Banner AI Insight) | `store.getAll('todos')`, `store.getAll('appointments')`, `store.getAll('body_daily_logs')`, `store.getFinancialSummary()`, `calculateBodyTrends()` |
| **2. Calendar** | **Agenda** (Selettore `Giorno / Settimana` + striscia orizzontale 7 giorni + timeline oraria con blocchi colorati) | `store.getAll('appointments')`, `store.getAll('todos')` (con `due_date`) |
| **3. Tasks** | **To-do** (Ricerca + pillole `Oggi / In arrivo / Fatti` + righe con checkbox circolare e badge priorità `H/M/L`) | `store.getAll('todos')`, `store.update('todos', ...)` |
| **4. Health** | **Corpo & Allenamento** (Recovery & Energy/Sonno hero card + griglia `3×2` biometria/macro + lista allenamenti del giorno *tap-to-log* invece della matrice a 14 colonne) | `store.getBodyColumns()`, `store.getAll('body_daily_logs')`, `store.getAll('body_workout_entries')`, `calculateBodyTrends()`, `calculateColumnRecoveryStatus()`, `parseWorkoutNotation()` |
| **5. AI (`Briefing \| Chat \| Coach`)** | **Hub AI & Second Brain**:<br>• **Briefing**: card scura `#0F172A` + riepilogo stato reale (Sonno, Task oggi, Eventi, Cash flow)<br>• **Chat**: *"Chiedi a te stesso"* (`askPersonalRag`) con fonti cliccabili<br>• **Coach / Assistente**: modale multimodale / *Avvocato del Diavolo* (`processAiPrompt`) | `askPersonalRag()`, `saveRuleFromChat()`, `processAiPrompt()`, `getAssistantProfile()` |
| **6. Add (`+` FAB)** | **Cattura Rapida & Creazione**: 5 righe azione (`Nuovo To-do`, `Nuova Spesa/Entrata`, `Allenamento Oggi`, `Nuova Nota`, `Nuovo Evento`) + box **Quick Capture** (`#` / `Invia` / `Metti in coda`) | `store.create(...)`, `store.enqueueNote()`, `processAiPrompt()` |
| **Sottoviste Secondarie** *(con barra inferiore `← Torna a Home` al posto dei 5 tab)* | **Finanze & Compravendita** (KPI mese + movimenti rapidi), **Note & Fatti Second Brain** (griglia card pastello per le note + lista fatti), **Clienti & Preventivi** (elenco consultazione rapida + stato pagamenti; per PDF/Import rimando a "Apri su Desktop"), **Impostazioni / Profilo** (stato Sync, switch *Modalità Desktop*, Verifica AI) | `store.getFinancialSummary()`, `store.getTradingStats()`, `store.getAll('clients')`, `store.getAll('quotes')`, `store.getAll('brain_memories')`, `store.getActiveFacts()`, `cloud.getState()` |

---

## 2. Architettura di Separazione Desktop / Mobile

Per evitare regressioni sulla UI Desktop e non far scaricare codice inutile:

1. **Rilevamento dispositivo + Override Manuale** (`src/utils/device.js`):
   - Chiave `localStorage`: `gestionale_ui_mode` (`'auto' | 'mobile' | 'desktop'`, default `'auto'`).
   - Funzione `shouldUseMobileUi()`:
     - Se `localStorage` è `'mobile'` ➔ `true`.
     - Se `localStorage` è `'desktop'` ➔ `false`.
     - Se `'auto'` ➔ `window.matchMedia('(max-width: 767px)').matches`.
   - Funzione `setUiMode(mode)` che salva la preferenza ed esegue `location.reload()`.
2. **Code Splitting in `src/main.js`**:
   - In `startApp(session)`, dopo `cloud.start(...)`, controllare `shouldUseMobileUi()`:
     - **Se `false` (Desktop)**: esegue il flusso attuale identico (`buildShell()`, `new Router()`, `wireInbox()`, `mountSyncStatus()`).
     - **Se `true` (Mobile)**: imposta `document.body.classList.add('is-mobile-ui')` ed esegue `const { startMobileApp } = await import('./mobile/mobile-app.js'); startMobileApp();`.
3. **Isolamento Totale degli Stili (`src/mobile/mobile.css`)**:
   - Caricato dinamicamente solo da `src/mobile/mobile-app.js` (oppure scoppato sotto `body.is-mobile-ui ...`).
   - Quando `body.is-mobile-ui` è attivo, `.app-container` desktop è nascosto o sostituito da `#mobile-app-root`, garantendo zero conflitti CSS tra `main.css`/`ui.css` e `mobile.css`.

---

## 3. Design System Mobile ("Second Brain Mobile")

Token CSS da definire in `src/mobile/mobile.css` sotto `body.is-mobile-ui`:

```css
body.is-mobile-ui {
  --m-bg:           #F8FAFC;
  --m-surface:      #FFFFFF;
  --m-surface-sub:  #F9FAFB;
  --m-border:       #E5E7EB;
  --m-accent:       #2563EB;
  --m-accent-soft:  rgba(37, 99, 235, 0.08);
  --m-dark:         #0F172A;
  --m-text:         #111827;
  --m-text-sec:     #6B7280;
  --m-text-muted:   #9CA3AF;
  --m-green:        #22C55E;
  --m-green-soft:   rgba(34, 197, 94, 0.10);
  --m-amber:        #F59E0B;
  --m-amber-soft:   rgba(245, 158, 11, 0.10);
  --m-purple:       #7C3AED;
  --m-purple-soft:  rgba(124, 58, 237, 0.10);
  --m-red:          #EF4444;
  --m-red-soft:     rgba(239, 68, 68, 0.10);
  --m-radius-card:  16px;
  --m-radius-icon:  12px;
  --m-font:         'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
}
```

- **Regole visive chiave**:
  - Padding orizzontale pagina: `18px–20px`; padding inferiore `96px` (`calc(84px + env(safe-area-inset-bottom))`) per non coprire gli ultimi elementi con la bottom bar.
  - Card: `background: var(--m-surface); border: 1px solid var(--m-border); border-radius: 16px; padding: 14px 16px;` (niente ombre pesanti).
  - Bottom Tab Bar fissa (`height: 64px + safe-area`): 5 tab (`Home`, `Agenda`, `To-do`, `Corpo`, `AI`) + **FAB circolare blu `+`** (`48×48px`, `background: #2563EB`, `margin-top: -18px`, `box-shadow: 0 8px 20px rgba(37,99,235,0.32)`).
  - Sottoviste (`Finanze`, `Note/Fatti`, `Clienti`, `Preventivi`, `Profilo/Impostazioni`, `Cerca`, `Add`): nascondono i 5 tab e mostrano in basso il bottone pillola full-width **`🏠 Torna a Home`**.

---

## 4. Ordini di Lavoro Sequenziali per Claude Code

> **Istruzione per Claude Code**: Esegui un Work Package alla volta. Dopo ogni WP verifica che `npm test` (132/132) e `npm run build` passino senza errori. Non modificare `src/services/*`, `src/utils/*` (eccetto la creazione di `src/utils/device.js`), `supabase/*`, o `tests/*`.

### WP-1 — Bootstrap Dual-UI & Shell Mobile
- **Creare**:
  - `src/utils/device.js` (`shouldUseMobileUi()`, `setUiMode(mode)`, `getUiMode()`).
  - `src/mobile/mobile.css` (token Design System, layout `.m-shell`, `.m-header`, `.m-bottom-nav`, `.m-fab`, `.m-return-home-bar`, `.m-card`, `.m-kpi-hero`, `.m-pill`, `.m-sheet` bottom-sheet modale).
  - `src/mobile/mobile-app.js` (router mobile con stack di navigazione per supporto `Torna a Home` / `Indietro`, binding bottom bar, FAB `+`, gestione eventi sync `cloud`).
- **Modificare (solo punto di diramazione)**:
  - `src/main.js`: in `startApp(session)`, se `shouldUseMobileUi()` è `true`, caricare dinamicamente `./mobile/mobile-app.js` ed evitare di montare la shell desktop.
  - `src/modules/settings.js` (opzionale ma consigliato): aggiungere un piccolo bottone nel footer/impostazioni desktop *"Passa a UI Mobile"* per test/preview rapida.

### WP-2 — Schermata `Home` (Oggi) & `Add` (Quick Capture + Azioni)
- **Creare `src/mobile/views/m-home.js`**:
  - Header con saluto dinamico (`Buongiorno / Buon pomeriggio`), data odierna, icone `🔍` (Cerca), stato Sync (pallino colorato) e avatar profilo.
  - Banner **AI INSIGHT** (`linear-gradient(135deg, #EFF6FF 0%, #F0FDF4 100%)`) con suggerimento sintetico basato sui dati di oggi (es. ore di sonno / task aperti / gruppi muscolari pronti).
  - Griglia 2 colonne Hero KPI: card blu `#2563EB` (**Task / Focus Oggi**, es. completati su totali o saldo mese) + card bianca (**Recovery / Corpo**, ultimo peso o sonno).
  - Striscia 4 mini-card (`Sonno`, `Kcal`, `Da fare`, `Saldo mese`).
  - Sezione **To-do di oggi** (checkbox circolare interattivo con `store.update('todos', ...)` + badge priorità `H/M/L` + link `Vedi tutti >`).
  - Sezione **Prossimi eventi** + scorciatoie rapide a **Finanze**, **Note/Brain** e **Clienti/Preventivi**.
- **Creare `src/mobile/views/m-add.js`** (aperta dal FAB blu `+`):
  - Lista delle 5 azioni rapide con icona colorata `rounded-xl` e freccia `>`:
    1. *Nuovo To-do* (apre bottom-sheet form rapido)
    2. *Nuova Spesa / Entrata* (apre bottom-sheet transazione rapida su `finance_transactions`)
    3. *Registra Allenamento / Biometria* (apre bottom-sheet Corpo di oggi)
    4. *Nuova Nota Second Brain* (apre bottom-sheet memoria/fatto)
    5. *Nuovo Evento in Agenda* (apre bottom-sheet `appointments`)
  - Box **QUICK CAPTURE** in basso (*"Cosa hai in mente?"*) con pulsanti *Elabora con IA* (`processAiPrompt`) e *Metti in coda* (`store.enqueueNote`), più barra `Torna a Home`.

### WP-3 — Schermate `Calendar` (Agenda) & `Tasks` (To-do)
- **Creare `src/mobile/views/m-calendar.js`**:
  - Segmented switcher `Giorno | Settimana`, striscia orizzontale scorrevole dei 7 giorni con pallino evento e pillola attiva `#2563EB`.
  - Timeline verticale delle ore / lista cronologica con card aventi bordo sinistro colorato per tipo (`Deploy/Shooting` blu, `Incontro` ambra, `Scadenza To-do` rosso). Tap per modificare/completare in bottom-sheet.
- **Creare `src/mobile/views/m-tasks.js`**:
  - Barra di ricerca istantanea + pillole filtro `Oggi | In arrivo | Fatti`.
  - Lista righe task touch-friendly (min `48px` altezza tap target), checkbox circolare con feedback immediato e toast con *Annulla*.

### WP-4 — Schermata `Health` (Corpo & Workout Mobile-First)
- **Creare `src/mobile/views/m-body.js`**:
  - **Niente matrice gigante a 14 colonne** su telefono: sostituita da una vista verticale per giorno!
  - Banner AI Insight recupero + 2 Hero KPI (`Media Sonno / Recovery` in blu + `Peso 7gg` in bianco con delta).
  - Griglia `3×2` compatta (`Sonno`, `Peso`, `Kcal`, `Proteine`, `Carbo`, `Grassi`) con tap su qualsiasi cella per aggiornare la biometria di oggi (`store.upsertBodyDailyLog`).
  - Sezione **Allenamento di Oggi**: lista delle colonne esercizi (`store.getBodyColumns()`) ordinate con il semaforo di recupero (`calculateColumnRecoveryStatus()`). Tap su un esercizio apre un **bottom-sheet rapido** per inserire serie/carico (`parseWorkoutNotation` + `store.upsertBodyWorkoutEntry`) senza dover scorrere una tabella.

### WP-5 — Schermata `AI` (`Briefing | Chat | Coach`)
- **Creare `src/mobile/views/m-ai.js`**:
  - Segmented control in alto a 3 voci: `Briefing | Chat | Coach`.
  - **Tab Briefing**: card scura `#0F172A` (*"Buongiorno"*) + lista righe sintetiche con emoji e pallino stato (Sonno, Gruppi pronti, Task oggi, Appuntamenti, Cash flow netto del mese).
  - **Tab Chat**: interfaccia mobile di *"Chiedi a te stesso"* collegata a `askPersonalRag()`, con bolle user/assistant, fonti cliccabili in bottom-sheet, bottone *"+ Salva regola"* (`saveRuleFromChat()`) e accesso rapido alle impostazioni privacy (`openAssistantProfileModal` adattato o wrapper mobile).
  - **Tab Coach**: card azioni rapide (es. *Analizza con Avvocato del Diavolo*, *Elabora Coda Appunti*, *Dettatura Vocale / Foto*) che invocano `processAiPrompt` / `processNoteQueueBatch` con anteprima conferma in bottom-sheet.

### WP-6 — Sottoviste Secondarie (`Finanze`, `Note/Brain`, `Clienti/Preventivi`, `Cerca`, `Profilo/Impostazioni`)
- **Creare `src/mobile/views/m-finances.js`**: KPI mensili (Entrate, Uscite, Cash Flow Netto), ultimi movimenti in card compatte, filtro rapido Entrate/Uscite e riepilogo Compravendita (`getTradingStats()`).
- **Creare `src/mobile/views/m-notes.js`**: Barra ricerca + chip filtro (`Tutte | Note | Fatti | Fonti`) + griglia a 2 colonne in stile sticky-note pastello per le memorie e lista compatta per i fatti attivi (`store.getActiveFacts()`).
- **Creare `src/mobile/views/m-clients.js`**: Lista clienti ricercabile, scheda cliente mobile con KPI concordato/incassato/residuo e lista preventivi in sola lettura/gestione pagamenti rapida (con avviso discreto *"Generazione PDF completa disponibile su Desktop"*).
- **Creare `src/mobile/views/m-search.js` & `src/mobile/views/m-profile.js`**: Ricerca globale cross-entità (Task, Note, Clienti, Transazioni) e pagina Profilo/Impostazioni con stato sync cloud, bottone **"Passa a Vista Desktop"** (`setUiMode('desktop')`) e Logout.

---

## 5. Piano di Collaudo (QA Checklist per Claude Code)

Prima di dichiarare completato il lavoro e fare merge/deploy, Claude Code deve verificare tutti i punti seguenti:

### A. Integrità Backend & Suite Test Esistente
1. Eseguire `npm test` ➔ **132/132 test verdi** su tutte le 6 suite (nessun test modificato o saltato).
2. Eseguire `npm run build` ➔ build Vite pulita senza errori, verificando nei chunk di output che `mobile-app` sia separato come chunk dinamico.

### B. Collaudo Non-Regressione Desktop (`1280×800`)
1. Aprire l'app a `1280×800`: verificare che si carichi la **Desktop UI originale** (`Warm Daylight Studio` con sidebar sinistra e Side-Drawer AI), e che nessuno stile di `mobile.css` interferisca.

### C. Collaudo Funzionale & Visivo Mobile (`390×844`)
1. Ridimensionare il viewport a `390×844` (o forzare `localStorage.setItem('gestionale_ui_mode', 'mobile')` + reload):
   - **Zero overflow orizzontale**: `document.documentElement.scrollWidth <= window.innerWidth` su **tutte** le schermate (`Home`, `Calendar`, `Tasks`, `Health`, `AI`, `Add`, `Finanze`, `Note`, `Clienti`, `Profilo`).
   - **Bottom Bar & FAB**: i 5 tab e il FAB blu `+` sono sempre visibili, cliccabili e non coprono l'ultimo elemento scrollabile delle pagine.
   - **Sottoviste**: entrando in `Add`, `Finanze`, `Note`, `Clienti` o `Profilo`, la bottom bar si sostituisce con `Torna a Home` che riporta correttamente alla Home.
   - **Flussi CRUD reali**:
     - Spuntare un to-do su `Home` o `Tasks` aggiorna lo `store` e persiste dopo reload.
     - Inserire una spesa o nota rapida da `Add` salva su `store` / coda e compare subito in `Finanze` / `Note`.
     - Registrare peso o serie esercizio in `Health` aggiorna `body_daily_logs` / `body_workout_entries` e i trend.
     - Inviare una domanda in `AI -> Chat` chiama `askPersonalRag` e mostra fonti cliccabili.
   - **Switch Manuale**: da `Profilo -> Passa a Vista Desktop`, il reload carica l'interfaccia desktop; ripulendo `gestionale_ui_mode = 'auto'`, a `390×844` torna l'interfaccia mobile.
