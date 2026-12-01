# Gestionale — Web App Completa per Professionisti, Freelance e Piccole Attività

Software gestionale web moderno, reattivo, installabile come **PWA (Progressive Web App)** su desktop, tablet e smartphone, e **completamente riutilizzabile e personalizzabile** per qualsiasi nuova attività o professionista attraverso la sezione **Impostazioni**, senza dover modificare il codice sorgente.

> 📋 **Documentazione & Storico Versioni**:
> - **[CHANGELOG.md](./CHANGELOG.md)** — Storico cronologico completo di tutte le versioni (`v1.0.0` ➔ `v2.2.0`), funzionalità aggiunte e bug risolti.
> - **[UX_AUDIT_AND_SPEC.md](./UX_AUDIT_AND_SPEC.md)** — Audit UX, specifica del Design System *"Warm Daylight Studio"* e architettura ergonomica dell'Assistente AI.

---

## 🕒 Riepilogo Storico Versioni

| Versione | Data | Cosa è stato aggiunto e sistemato |
| :--- | :--- | :--- |
| **[v2.3.0](./CHANGELOG.md#v230--2026-11-25--interfaccia-dedicata-per-telefono-second-brain-mobile)** | `2026-11-25` | **Interfaccia per telefono ("Second Brain Mobile")**: UI separata sotto i 768 px (forzabile da Impostazioni / Profilo), barra a 5 schede + pulsante **+**, Home, Agenda, To-do, Corpo senza matrice, AI (Briefing · Chat · Coach), Entrate e uscite, Second Brain, Clienti, Cerca, Profilo. Caricata solo sul telefono, zero impatto sulla vista per computer. |
| **[v2.2.0](./CHANGELOG.md#v220--2026-11-17--design-system-warm-daylight-studio--ux-redesign)** | `2026-11-17` | **Design System "Warm Daylight Studio" & UX Redesign**: unificazione fogli di stile (`main.css` + `ui.css`), palette riposante ad alto contrasto WCAG AAA, **Side-Drawer laterale non bloccante** per l'Assistente AI su desktop (espandibile `480px` ↔ `740px` senza coprire i dati del gestionale), compattazione bottoni tabella Preventivi, KPI card e barre filtro uniformate, skeleton shimmer loader. |
| **[v2.1.0](./CHANGELOG.md#v210--2026-11-17--personal-rag-chiedi-a-te-stesso-importatore-storico--ask-telegram)** | `2026-11-17` | **Personal RAG ("Chiedi a te stesso") & Importatore Fonti**: migrazione `010_personal_rag.sql`, Edge Function `personal-rag-chat`, ricerca ibrida (`pgvector` OpenAI 768d + Full-Text italiano), importatore conversazioni ChatGPT / Claude / Gemini Takeout / PDF / Markdown con stima costi e pausa/ripresa, estrazione fatti solo dai messaggi dell'utente con data originale, interruttori privacy (**Finanze escluse di default**), comando Telegram `/ask`. |
| **[v2.0.0](./CHANGELOG.md#v200--2026-11-16--architettura-cloud-first-catena-multi-provider-ai--dedup-telegram)** | `2026-11-16` | **Cloud-First, Catena Multi-Provider AI & Dedup Telegram**: migrazioni `007`–`009`, sincronizzazione Realtime tra Web App e Telegram con blocco a singolo proprietario, catena AI con failover automatico (**OpenAI** ➔ **Gemini Lite** ➔ **Claude**), elaborazione Telegram in background anti-doppioni, tasto *Annulla* (5s), navigazione *Indietro* e CRUD completi. |
| **[v1.5.0](./CHANGELOG.md#v150--2026-11-12--finanze--cash-flow-compravendita-importatore-csvxlsx--coda-appunti)** | `2026-11-12` | **Finanze & Cash Flow, Compravendita, Importatore CSV/XLSX & Coda Appunti**: ledger Entrate/Uscite, ricorrenze idempotenti, modulo Flipping con Margine Netto e ROI %, importatore deterministico zero-token, coda note (`/queue` e `/digest`) e modalità *Avvocato del Diavolo*. |
| **[v1.0.0](./CHANGELOG.md#v100--rilascio-iniziale--gestionale-operativo-second-brain-tri-layer--matrice-body)** | `Iniziale` | **Rilascio Iniziale**: Dashboard *Oggi*, *Clienti* (con GitHub live e MRR), *Preventivi* (con foto per voce, autosave IndexedDB e doppio motore PDF), *Body* (Matrice Diario + 3D), *Second Brain Tri-Layer* (Memorie, Fatti Mem0, Knowledge Graph 3D). |

---

## 🌟 Caratteristiche Chiave

- **Architettura Modulare & Nessun Brand Predefinito**: Ogni nuova installazione diventa il gestionale autonomo di un'attività diversa semplicemente configurando nome, logo, colori, intestazione, dati fiscali e oneri.
- **Frontend Moderno & Standalone**: Costruito con JavaScript ES Modules moderno, CSS reattivo (da schermi compatti da 320px fino a 1440px+ senza overflow orizzontale) e bundling rapido tramite Vite.
- **Database & Storage Supabase con Row Level Security (RLS)**: Schema PostgreSQL con isolamento completo tra utenti/workspace (`auth.uid() = user_id`) e bucket Storage protetti con policy cartella per utente.
- **Autonomia Locale & Offline-First (IndexedDB)**: Il software funziona immediatamente anche in locale e offline, salvando automaticamente le bozze dei preventivi con relative immagini su IndexedDB con ripristino sicuro.
- **Centro Operativo Focalizzato sul Cliente**: Scheda cliente omnicomprensiva con to-do raggruppati per mese (suddivisi tra "Da fare" e "Fatti"), appuntamenti/shooting, preventivi, servizi extra concordati e situazione pagamenti/residui.
- **Preventivi con Galleria Immagini Affiancata per Singola Voce**: Supporto per JPG, PNG e WebP fino a 5 MB per immagine e fino a 20 immagini per preventivo, duplicazione voci, sconti per voce e globali, totale concordato modificabile e opzione "Mostra totale nel PDF" (attiva di default).
- **Duplice Generazione PDF Integrata**: Versione **Stampa** (sfondo bianco, inchiostro risparmiato) e Versione **Digitale** (fondo colore aziendale, alto contrasto), con layout multipagina protetto da sovrapposizioni e denominazione file standardizzata: `Preventivo - Numero - Nome Cognome - Azienda.pdf`.
- **Pannello "Gestisci" Economico Preventivo**: Tracciamento di acconti, saldi, extra e rimborsi (che diminuiscono l'incassato), pagamenti previsti (che non aumentano l'incassato fittiziamente) e servizi extra (proposti vs approvati).
- **Nessun Doppio Conteggio nei Report**: Separazione rigorosa tra ricavi pattuiti, to-do inclusi nei preventivi, to-do autonomi, incassi reali e uscite.
- **Finanze & Cash Flow**: Ledger unico di Entrate e Uscite con KPI mensili (Entrate, Uscite, Cash Flow Netto, Costi Fissi Ricorrenti), ricorrenze settimanali/mensili/annuali idempotenti (con corretta gestione dei fine mese 28/30/31) e sezione **Compravendita / Flipping** con Margine Netto e ROI % calcolati automaticamente. La vecchia rotta/collezione `expenses` resta compatibile.
- **Importatore Universale CSV / Excel (zero token)**: riconosce automaticamente i file MyFitnessPal/Apple Health, i fogli di compravendita e gli estratti conto; se gli header sono sconosciuti apre un wizard di mapping colonne. Tutto client-side e deterministico, reimportare lo stesso file non crea duplicati.
- **Coda Appunti & Ingestion Batching**: accumuli note durante il giorno (box flottante 📝, `/queue` su Telegram) e le elabori con **una sola chiamata IA** (`/digest` su Telegram).
- **Personal RAG — "Chiedi a te stesso" & Importatore Storico Chat/Documenti**: la sezione **Second Brain** è organizzata in 5 schede (`Chiedi`, `Fonti`, `Note`, `Fatti`, `Mappa`). Importi conversazioni da **ChatGPT, Claude, Gemini (Takeout), PDF, Markdown e testo** con stima costi, pausa/ripresa, pulizia dei convenevoli, spezzettamento in blocchi (*chunks*) con vettori OpenAI (`text-embedding-3-small` a 768 dimensioni), ricerca ibrida (significato + parole esatte in italiano) ed estrazione fatti **solo dai tuoi messaggi** rispettando la data reale della conversazione.
- **Chat Personale con Fonti Citate, Istruzioni a Strati & Privacy**: interroghi il tuo archivio (dall'app o con `/ask <domanda>` su Telegram) ricevendo risposte con citazioni cliccabili, regole generali e per argomento personalizzabili, interruttori di privacy per i dati vivi del gestionale (**Finanze e Clienti spenti di default**) e pulsante *"+ Salva regola in memoria"*.
- **Avvocato del Diavolo & Profili Specializzati**: toggle nell'assistente che stress-testa preventivi, margini di compravendita e carichi di allenamento con evidenze numeriche dai tuoi dati; il profilo di prompt (Ingestion Batch, Nutrizione/Fitness, Finance Coach, Second Brain) è scelto in automatico dal modulo attivo.
- **Assistente IA Multimodale con Side-Drawer Non-Bloccante**: Accetta testo, foto o note vocali registrate direttamente dal microfono del dispositivo. Su desktop (`>= 1024px`) si apre come **pannello laterale destro non bloccante** (espandibile con `⇄`) che permette di leggere e scorrere i dati del gestionale sottostanti mentre si interagisce con l'IA; su mobile si adatta a tutto schermo. Estrae to-do, appuntamenti, clienti, spese e log Body con anteprima modificabile prima del salvataggio.
- **Sincronizzazione Bidirezionale Calendario (Google Calendar) & Notion**: Predisposta via Edge Functions con gestione token server-side protetta e risoluzione conflitti documentata.
- **Backup & Ripristino Completo**: Esportazione ed importazione di tutti i dati, impostazioni e immagini in formato JSON autonomo, ripristinabile in qualsiasi nuova installazione.
- **Cestino con Soft-Delete**: Protezione contro le eliminazioni accidentali con ripristino o eliminazione definitiva.

---

## 🚀 Avvio Rapido Locale

### Prerequisiti
- **Node.js** v18+ (testato su v24.22.1)
- **npm** v9+

### 1. Installazione Dipendenze
```bash
npm install
```

### 2. Avvio Server di Sviluppo
```bash
npm run dev
```
L'applicazione si aprirà su `http://localhost:5173`.

### 3. Esecuzione Test Automatizzati e Controlli Pre-Push
```bash
npm test
npm run check
```
`npm run check` verifica nell'ordine: zero deriva dei moduli condivisi con le Edge Functions (`node scripts/sync-edge-shared.mjs --check`), l'intera suite **Vitest** (`npm test`) e la compilazione di produzione (`npm run build`).

Per attivare il git hook locale `pre-push` (configurato anche automaticamente da `npm install` tramite `prepare`):
```bash
git config core.hooksPath .githooks
```

### 4. Build per Produzione
```bash
npm run build
```
I file compilati e ottimizzati vengono generati nella cartella `dist/`.

---

## 📁 Struttura del Progetto

```
Gestionale1/
├── index.html                   # Entry point con layout reattivo desktop e mobile
├── package.json                 # Dipendenze e script
├── vite.config.js               # Configurazione Vite e test runner
├── .env.example                 # Modello variabili d'ambiente
├── public/                      # Asset pubblici e PWA
│   ├── manifest.webmanifest     # Manifest Progressive Web App
│   ├── sw.js                    # Service Worker (sicuro: non memorizza dati privati)
│   ├── sample-data.json         # Dataset dimostrativo facoltativo
│   └── icons/                   # Icone neutre per PWA (192px e 512px)
├── src/
│   ├── main.js                  # Bootstrap applicazione, router e theme loader
│   ├── styles/
│   │   └── main.css             # Design neutro, accessibile, breakpoints 320px-1440px
│   ├── utils/
│   │   ├── calculations.js      # Logica economica, sconti, oneri, IVA e anti-duplicati
│   │   ├── csv-importer.js      # Parser CSV, auto-detection template, wizard, commit idempotente
│   │   ├── xlsx-reader.js       # Lettore .xlsx senza dipendenze (ZIP + XML)
│   │   ├── formatters.js        # Formattazione valuta (€), date (it-IT) e file
│   │   ├── id.js                # Generatore UUID
│   │   └── indexed-db.js        # Gestione bozze preventivi e allegati locali
│   ├── services/
│   │   ├── store.js             # Store dati centralizzato, CRUD, Soft-delete e backup
│   │   ├── supabase.js          # Wrapper client Supabase con Storage upload
│   │   ├── ai.js                # Gemini + AI_PROFILES, payload di sistema, batch coda (solo IA, nessun parser locale)
│   │   ├── devils-advocate.js   # Evidenze deterministiche dai tuoi dati per l'Avvocato del Diavolo
│   │   ├── finances.js          # Logica pura: cash flow, ricorrenze, margine netto e ROI %
│   │   ├── note-queue-sync.js   # Sync best-effort della coda con Supabase (ai_note_queue)
│   │   └── pdf.js               # Motore PDF duplice (Digitale e Stampa)
│   └── modules/
│       ├── dashboard.js         # Dashboard operativa (solo urgenze, scadenze, quick to-do)
│       ├── todos.js             # Sezione To-do (scadenze rapide, raggruppamento mensile)
│       ├── clients.js           # Anagrafica e Scheda Cliente operativa
│       ├── calendar.js          # Calendario mensile, agenda mobile e shooting
│       ├── quotes.js            # Elenco e Editor Preventivi con foto voce
│       ├── quote-manager.js     # Pannello Gestisci (acconti, saldi, extra, consegna)
│       ├── finances.js          # Finanze & Cash Flow: panoramica, compravendita, ricorrenze, import (ex expenses.js)
│       ├── import-panel.js      # Drag & drop, auto-detection template e wizard di mapping
│       ├── note-queue-ui.js     # Coda Appunti del Giorno (cassetto + box flottante)
│       ├── catalog.js           # Catalogo prodotti e servizi
│       ├── reports.js           # Analisi finanziaria, incassi e margini
│       ├── settings.js          # Personalizzazione grafica, fisco e integrazioni
│       ├── trash.js             # Cestino di ripristino
│       ├── backup.js            # Esportazione e importazione JSON
│       └── ai-assistant.js      # Modal IA multimodale (audio, foto, testo)
├── supabase/
│   ├── migrations/
│   │   ├── 001_initial_schema.sql    # Schema PostgreSQL con RLS su tutte le tabelle
│   │   ├── 002_storage_buckets.sql   # Bucket e policy sicurezza storage
│   │   └── 006_finances_and_queue.sql # finance_transactions, trading_items, ai_note_queue (+ copia idempotente di expenses)
│   └── functions/
│       ├── gemini-assistant/index.ts      # Edge Function IA (generate/embed/diagnose)
│       ├── personal-rag-chat/index.ts     # Edge Function chat personale "Chiedi a te stesso"
│       ├── google-calendar-sync/index.ts  # Edge Function 2-Way Google Calendar
│       └── notion-sync/index.ts           # Edge Function Notion To-do
└── tests/
    └── gestionale.test.js       # Suite di test automatizzati per calcoli e regole
```

---

## 💶 Finanze, Compravendita, Importatore e Coda Appunti

### Finanze & Cash Flow (`Finanze & Spese`)
- **Panoramica**: KPI del mese (Entrate, Uscite, Cash Flow Netto, Costi Fissi Ricorrenti), ripartizione per categoria e tabella unificata con filtri per tipo, categoria e testo.
- **Compravendita**: `Margine Netto = vendita − acquisto − spese extra − commissioni`, `ROI % = netto / (acquisto + extra)`. Il client replica esattamente le colonne `GENERATED` di `trading_items`. Il campo opzionale *Ore impiegate* alimenta il profitto orario reale.
- **Ricorrenze**: mensili, settimanali e annuali. La generazione è idempotente e non rigenera le occorrenze cestinate. In `finance_transactions` la frequenza annuale è `yearly` (alias legacy `annual` accettato).
- **Retrocompatibilità**: `store.getAll('expenses')` / `create` / `update` operano su `finance_transactions` con `type = 'expense'`; vecchi dati locali e vecchi backup vengono migrati automaticamente. Tabella SQL `expenses` non modificata: la migration 006 ne copia le righe in modo idempotente.

### Importatore CSV / Excel (zero token)
| Header riconosciuti | Template | Destinazione |
|---|---|---|
| `date`, `calories`, `protein`… / `data`, `calorie`… | MyFitnessPal / Apple Health | `body_daily_logs` (aggregato per giorno, upsert) |
| `oggetto`, `acquisto`, `vendita`, `piattaforma`… | Compravendita / Flipping | `trading_items` |
| `data`, `descrizione`, `entrata`, `uscita` (o `importo` con segno) | Estratto Conto / Finanze | `finance_transactions` |

Supporta `.csv/.tsv` (separatori `; , tab |`, UTF-8 e Windows-1252, formati numerici italiani e inglesi) e `.xlsx` (lettore interno, date seriali incluse). Il vecchio formato `.xls` va salvato come `.xlsx` o CSV.

### Coda Appunti & Telegram
- **Web**: bottone flottante 📝 (o cassetto nell'Assistente IA) → scrivi e premi Invio, nessuna chiamata. *Elabora Coda con IA* invia **tutte** le note in un'unica richiesta con il profilo `ingestion_batch`, mostra l'anteprima e svuota la coda solo dopo la tua conferma.
- **Telegram**: `/queue <testo>` accoda, `/digest` elabora tutto in blocco (body, finanze, compravendita; to-do ed eventi vengono elencati). Opzionale: `supabase secrets set GESTIONALE_OWNER_USER_ID="<uuid utente Supabase Auth>"` perché le note inserite dal webhook (service role) siano visibili all'app via RLS.

### Avvocato del Diavolo & Profili
Toggle `🤝 Assistente Costruttivo | 😈 Avvocato del Diavolo` nell'header dell'assistente. Con il toggle attivo il payload di sistema include la persona critica e le evidenze calcolate sui dati reali (buffer +25-35% sui preventivi, ore implicite vs ore produttive, profitto orario reale vs tariffa dev, sonno e recupero). Senza modello IA risponde comunque con la critica deterministica. La tariffa oraria si imposta in *Impostazioni*. Profili disponibili in `AI_PROFILES`: `ingestion_batch`, `devils_advocate`, `nutrition_fitness`, `finance_coach`, `general_brain`.

---

## ☁️ Come funziona oggi (cloud-first, utente unico)

- **Una sola fonte di verità: Supabase.** Il browser tiene solo una copia veloce (cache) e sincronizza da solo (`src/services/cloud.js`): invia le modifiche, riceve quelle fatte altrove (es. da Telegram) in tempo reale, e mostra sempre lo stato in alto ("Sincronizzato", "Offline", "Errore").
- **Accesso con email e password** (Supabase Auth). Il database accetta **un solo utente**: il primo che si registra; ogni altro tentativo viene rifiutato (migrazione `007`/`008`). I dati senza proprietario vengono adottati dal primo utente.
- **Telegram** (`supabase/functions/telegram-webhook`): risponde "✅" solo se il database ha confermato la scrittura; ogni salvataggio ha il tasto *Annulla*. Risponde solo al proprietario (`TELEGRAM_ALLOWED_USER_ID`). Supporta `/queue <testo>`, `/digest` e **`/ask <domanda>`** (stesso motore RAG personale dell'app).
- **Personal RAG ("Chiedi a te stesso")** (`supabase/functions/personal-rag-chat` + `src/services/rag-core.js`):
  - **5 schede nel Second Brain**: `Chiedi` (chat multi-turno con fonti cliccabili), `Fonti` (importazione ChatGPT, Claude, Gemini Takeout, PDF, Markdown/testo, anteprima, ricalcolo e cancellazione a cascata), `Note` (appunti manuali), `Fatti` (fatti attivi + storico versioni), `Mappa` (Knowledge Graph 3D).
  - **Regole di integrità**: (1) si tolgono solo i convenevoli dell'assistente preservando ricette, codice e spiegazioni; (2) i fatti su di te vengono estratti **solo dai tuoi messaggi** (verificati con citazione letterale); (3) ogni fatto conserva la data originale della chat (una chat del 2023 finisce nello storico senza sovrascrivere un obiettivo del 2026).
  - **Istruzioni e Privacy**: finestra dedicata per impostare chi sei/come vuoi le risposte, regole specifiche per argomento (`Cucina`, `Lavoro`, `Allenamento`, `Tecnica`, `Personale`) e interruttori per i dati vivi del gestionale (**Corpo** e **Agenda** accesi di default; **Clienti** e **Finanze** spenti di default).
  - **Ricalcolo vettori**: in *Impostazioni → Avanzate → "Ricalcola tutto"* puoi rigenerare con OpenAI (`text-embedding-3-small`, 768 dim) i vettori delle vecchie note.
- **Fornitori IA in fila (niente attese infinite)**: si usano quelli con la chiave sul server, in quest'ordine: **OpenAI** (modello "mini", scelto in automatico; trascrive anche i vocali), poi **Gemini** (modello "lite", ragionamento spento), poi **Claude**. Se uno non risponde entro il suo tetto di tempo o dà errore, subentra il successivo. Chi ha risposto è sempre dichiarato. Nelle Impostazioni, *Verifica IA* controlla tutti i fornitori.
- **Telegram senza doppioni e senza attesa**: il bot conferma subito a Telegram e lavora in sottofondo; ogni messaggio viene elaborato una volta sola (registro `telegram_processed_updates`, migrazione `009`).
- **Nell'app si salva subito, con "Annulla" per 5 secondi**: niente finestra di conferma nell'uso quotidiano.
- **Solo IA, niente regole di ripiego**: assistente, Second Brain e Telegram usano esclusivamente Gemini. Se non risponde compare l'errore con il motivo (e su Telegram il messaggio viene messo in coda) — nessun dato viene indovinato da espressioni regolari.
- **IA**: la chiave sta solo sul server (secret `GEMINI_API_KEY`). Il modello viene scoperto dinamicamente (niente nomi di modello scritti nel codice). Se l'IA non risponde l'app lo dice chiaramente, non finge. *Impostazioni → Verifica IA* controlla tutto.
- **Second Brain**: prima mostra "Cosa ho capito" e salva solo dopo la tua conferma.
- **Inbox unico** in alto: scrivi qualsiasi cosa e Invio; "Da parte" mette la nota in coda per elaborarla in blocco con una sola richiesta IA.

### Chiedi a te stesso (archivio personale)
Nel **Second Brain** la scheda **Chiedi** è una chat che risponde usando solo quello che sa di te, e sotto ogni risposta mostra le **fonti** (clic per leggere il testo d'origine). Tre fonti insieme: i pezzi di documenti e vecchie chat (ricerca per significato + parole esatte), i fatti salvati e i dati di oggi del gestionale.
- **Fonti**: importa `conversations.json` di ChatGPT o Claude, l'attività Gemini di Google Takeout, PDF, `.md`, `.txt` o testo incollato. Scegli tu cosa importare, vedi il costo stimato, un elemento alla volta con pausa/ripresa. Il testo originale ripulito si conserva; i fatti si ricavano **solo dai tuoi messaggi** (ogni fatto deve citare una tua frase) e hanno la **data della chat**: un'informazione vecchia non scavalca una più recente, va nello storico.
- **Istruzioni e privacy**: regole generali + regole per argomento (cucina, lavoro, corpo, tecnica, personale) e interruttori sui dati vivi del gestionale. **Entrate e uscite e Clienti sono spenti di default.**
- **Telegram**: `/ask domanda` usa lo stesso motore (stesse istruzioni, fonti e interruttori).
- Pezzi e testo originale stanno solo nel database (cercati sul server); nel browser resta la scheda del documento. Vettori di ricerca: OpenAI `text-embedding-3-small` a 768 numeri. Dopo il cambio di fornitore: Impostazioni → Avanzate → *Ricalcola la ricerca per significato*.
- Funzione server: `personal-rag-chat` (richiede login, legge con i permessi dell'utente). Migrazione `010_personal_rag.sql`.

### Segreti da impostare su Supabase (Edge Functions → Secrets)
`OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` (ne basta una, meglio due: la seconda fa da riserva), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USER_ID`. Opzionali: `OPENAI_MODEL`, `OPENAI_EMBED_MODEL`, `GEMINI_MODEL`, `ANTHROPIC_MODEL` (per forzare un modello). Mai nel codice o in chat.

### Edge Functions: codice condiviso
`src/services/gemini-core.js` è la copia canonica; `node scripts/sync-edge-shared.mjs` la copia nelle funzioni. Un test verifica che non ci siano differenze.

### Hosting gratuito
Supabase Free + Vercel Hobby bastano (uso personale). Attenzione: Supabase Free mette in pausa il progetto dopo ~1 settimana di inattività; Vercel Hobby è per uso non commerciale.

---

## 🗄️ Guida alla Configurazione di Supabase

### 1. Creazione Progetto
1. Accedi a [supabase.com](https://supabase.com) e crea un nuovo progetto indipendente.
2. Vai nella sezione **SQL Editor**.

### 2. Esecuzione Migrazioni
1. Copia ed esegui il file `supabase/migrations/001_initial_schema.sql` per creare:
   - Tabelle: `settings`, `clients`, `services_catalog`, `quotes`, `quote_items`, `quote_item_images`, `quote_extra_services`, `payments`, `todos`, `appointments`, `expenses`, `integrations_log`.
   - Abilitazione **Row Level Security (RLS)** su tutte le tabelle per isolare i dati per `user_id`.
   - Indici di performance per ricerche rapide.
2. Copia ed esegui il file `supabase/migrations/002_storage_buckets.sql` per configurare i bucket:
   - `quote-attachments`: Privato, max 5 MB, supporta JPEG, PNG, WebP. Accesso concesso solo all'utente proprietario.
   - `business-assets`: Per loghi aziendali.
3. Esegui in ordine le migration successive (`003`…`010`; `007` e `008` introducono sincronizzazione, blocco a utente unico e realtime; `009` il registro anti-doppioni Telegram; `010_personal_rag.sql` le tabelle `brain_documents`, `brain_assistant_profiles` e la funzione `match_brain_memories_hybrid`). La `006_finances_and_queue.sql` crea `finance_transactions`, `trading_items` (con `net_profit` e `roi_percent` come colonne generate) e `ai_note_queue`, tutte con RLS.

### 3. Distribuzione Edge Functions
Assicurati di avere la CLI di Supabase installata (`supabase login`):
```bash
supabase functions deploy gemini-assistant --project-ref TUO_PROJECT_REF
supabase functions deploy personal-rag-chat --project-ref TUO_PROJECT_REF
supabase functions deploy telegram-webhook --no-verify-jwt --project-ref TUO_PROJECT_REF
supabase functions deploy google-calendar-sync --project-ref TUO_PROJECT_REF
supabase functions deploy notion-sync --project-ref TUO_PROJECT_REF
```
Imposta i segreti su Supabase:
```bash
supabase secrets set GEMINI_API_KEY="tua_chiave_gemini"
supabase secrets set GOOGLE_CLIENT_ID="tuo_client_id"
supabase secrets set GOOGLE_CLIENT_SECRET="tuo_client_secret"
supabase secrets set GOOGLE_REFRESH_TOKEN="tuo_refresh_token"
supabase secrets set NOTION_API_KEY="tua_notion_key"
supabase secrets set NOTION_DATABASE_ID="tuo_notion_db_id"
```

---

## 🤖 Integrazione Google Gemini (Edge Function o Diretta)

L'assistente si apre dalla casella **Inbox** in alto (Invio), dal tasto **+** sul telefono e dalla Scheda Cliente (con il cliente già impostato). Con **Avvocato del Diavolo** attivo non crea nulla: critica con i tuoi numeri.

### Funzionalità supportate:
- **Testo Libero**: Riconosce richieste multiple complesse (es. *"Devo attivare un abbonamento per lavorare, fare le foto prodotti per Cliente A e preparare i contenuti per Cliente B"*).
- **Registratore Vocale Diretto**: Utilizza l'API `MediaRecorder` del browser con timer in tempo reale.
- **Foto o Appunti Cartacei**: Caricamento immagini fino a 5 MB.
- **Anteprima e Disambiguazione**: Mostra le proposte strutturate con menu a tendina per confermare o correggere l'associazione del cliente prima del salvataggio definitivo. **Nessun record viene creato senza il consenso dell'utente**.

---

## 📅 Integrazione Google Calendar (Regole di Sincronizzazione)

- **Direzione Gestionale ➔ Google**: Ogni appuntamento o shooting creato o aggiornato nel gestionale viene inviato a Google Calendar tramite l'Edge Function.
- **Direzione Google ➔ Gestionale**: Gli eventi aggiornati su Google vengono importati salvando l'identificativo esterno `google_event_id` per evitare duplicati.
- **Regola di Risoluzione Conflitti**: Se un evento viene modificato contemporaneamente su entrambi i sistemi, ha precedenza la modifica con timestamp `updated_at` più recente. Tutte le operazioni e i potenziali conflitti vengono tracciati nella tabella `integrations_log`.

---

## 📄 Preventivi e Generazione PDF

### Foto di Voce Affiancate
Ogni singola voce di preventivo supporta fino a 20 immagini totali con didascalia (JPG, PNG, WebP fino a 5 MB). Nel PDF generato, le immagini appaiono **affiancate direttamente accanto alla riga della voce**, garantendo una lettura professionale.

### Denominazione File Standard
Il nome del file generato rispetta scrupolosamente il formato:
```
Preventivo - [Numero] - [Nome Cognome] - [Azienda].pdf
```
Caratteri speciali e spazi anomali vengono automaticamente sanificati (`sanitizeFileName`).

### Totale Modificabile & Opzione Mostra Totale
- È possibile specificare un **Totale Concordato** manuale che sovrascrive il calcolo matematico.
- L'opzione **"Mostra totale nel PDF"** (attiva di default) permette di nascondere il blocco finale del totale nel PDF, mostrando solo le singole voci e i loro prezzi (utile per listini o proposte modulari).

---

## 💾 Salvataggio Automatico su IndexedDB

Durante la compilazione del preventivo:
- Viene effettuato l'autosave locale ogni volta che si modifica un campo, includendo immagini in base64.
- In caso di ricaricamento o chiusura accidentale del browser, l'editor ripristina la bozza locale con un avviso chiaro.
- È possibile scartare volontariamente la bozza per tornare ai dati originari.
- **Protezione click accidentali sullo sfondo**: La finestra modale non si chiude se una selezione di testo iniziata all'interno termina sullo sfondo.

---

## 📦 Backup & Ripristino per Nuove Installazioni

Dal menu laterale (*Copia di sicurezza* / *Ripristina*):
1. **Esporta Backup**: Genera un file `.json` contenente impostazioni, clienti, preventivi, voci, immagini base64, to-do, appuntamenti e spese.
2. **Ripristina Backup**: Consente di caricare il file su una nuova installazione completamente vuota, ricostruendo l'intero database senza dipendere da vecchi URL o bucket remoti.

---

## 🚢 Distribuzione su Vercel o Netlify

L'applicazione è interamente compatibile con hosting statici:
- **Directory di Build**: `dist`
- **Comando di Build**: `npm run build`
- **Comando di Sviluppo**: `npm run dev`

Non richiede server Node.js attivo in produzione, in quanto interagisce direttamente con Supabase e le Edge Functions lato cloud.
