# Roadmap Tecnica Prodotto V2 — Stato Reale, Specifiche & Prompt Completi (P2A, P2B e P3 Pronti)

Documento allineato al codice reale dopo il completamento del **Blocco P1** (commit `fce9eb5`), aggiornato con tutte le correzioni tecniche dell'audit sul codebase e con la divisione di **P2** in **P2A** e **P2B**.

> [!NOTE]
> **Principi UX & architetturali confermati:**
> - **Interfaccia a scomparsa (zero sovraccarico header):** le sotto-tab **non** stanno fisse in header; si aprono a scomparsa toccando (o tenendo premuta / trascinando su) la tab principale in basso (`Grown into a menu`). Selezionata una sotto-tab, il sottomenu si chiude e si entra nella sua scheda dedicata e pulita.
> - **Quick Add personalizzabili in `Home`:** configurabili dalle Impostazioni (fino a 4 scorciatoie rapide) + pulsante `+` discreto nella singola sotto-tab.
> - **Regola pragmatica `⚙ Impostazioni <X>`:** tutte le funzioni *una tantum* o di configurazione (import CSV, target ON/OFF, chiave API Vision, colonne esercizi, opzioni periodo) vivono in un foglio `⚙ Impostazioni <X>` dedicato, mostrato **solo** sulle sotto-tab che hanno reali impostazioni/azioni (nessun ingranaggio vuoto).

---

## 1. Stato dei Blocchi

| Blocco | Stato | Contenuto |
| :--- | :--- | :--- |
| **P1** | **Completato (`fce9eb5`)** | Multi-Utente Supabase (`017_multiuser_unlock.sql`), IndexedDB per `user_id`, stop popup sync, Auth/Recovery iOS, `user_profiles`, `delete-account`. |
| **P2A** | **Prompt pronto** | Fix sync `user_profiles.extra`, Navigazione Mobile a **4 Tab** con **sottomenu a scomparsa** dalla floating pill, Search bar accanto all'avatar, Push-over drawer + **Cestino Mobile**, Quick Add personalizzabili in `Home`, fix tastiera iOS (`visualViewport` senza doppio calcolo), Haptics e Picker reattivo. |
| **P2B** | **Prompt pronto** | **Motore Temporale Unificato (`Giorno \| Settimana \| Mese`)**, **Agenda stile Google Calendar** (collisioni orarie, fallback 60 min, tap su ora vuota, fascia `Tutto il giorno` separata To-do vs Spese con limite 3 righe) + **nuove viste Mobile mancanti** (`Servizi`, `Preventivi`, `Abbonamenti` con ricorrenze in `openTransactionSheet`). |
| **P3** | **Prompt pronto** *(1 conferma)* | Diario **Nutrizione** (`Corpo → Nutrizione`), vista giornaliera senza pasti/orario + medie settimanali/mensili, **Catalogo Comunitario** (tutti aggiungono, solo admin modifica/elimina), **Ricette componibili & modificabili**, **Open Food Facts/CREA + Barcode + Foto IA Vision (BYOK)**, Target ad anello ON/OFF e Import CSV MFP in `⚙ Impostazioni Nutrizione`. |
| **P4** | **In attesa tue risposte** | **Apple Watch / HealthKit** completo + **Data Science Deterministico** (`Home` essenziali + `Corpo → Stato Salute`). |
| **P5** | **In attesa tue risposte** | **Personalizzazione Completa Gerarchia Menu** + Temi/Colori/Font/Size + **Prontezza App Store** (Privacy Policy, Export dati). |

---

## 2. BLOCCO P2A — Core Navigazione 4 Tab a Scomparsa, Sync `ui_preferences`, Tastiera iOS, Haptics & Cestino Mobile

### Correzioni tecniche critiche integrate nel prompt
1. **Persistenza `user_profiles.extra.ui_preferences`:** aggiornamento di `normalizeUserProfile()` in `src/services/store.js` e di `profileToRow()` / `profileFromRow()` in `src/services/cloud.js` (oggi azzerano `extra: {}` al sync!).
2. **Tastiera iOS senza doppio calcolo:** `capacitor.config.json` usa già `Keyboard.resize: "body"`. Quindi si misura `window.visualViewport.height` (`--m-vv-h` in px su `:root`) per `max-height` degli sheet **senza** sommare/sottrarre `--ios-kb-h` a `100dvh`; il `blur()` su tap esterno si attiva solo su backdrop, drag handle o elementi non interattivi (`!e.target.closest('button, a, input, textarea, select, label')`) così non si perde mai il tap su "Salva".
3. **Zero conflitti tra gesti:** `Swipe back` attivo solo in sottoviste di dettaglio (`stack.length > 1`, con priorità); `Swipe between tabs` (tra le 4 tab principali) attivo solo a livello radice (`stack.length === 1`) ignorando aree con scroll orizzontale (`[data-no-tab-swipe]`) e sheet/drawer aperti.
4. **Picker reattivo in `formSheet`:** API `setFieldOptions(id, options)` così `openTransactionSheet` aggiorna dinamicamente le categorie Entrata/Uscita senza rompersi; `inputmode="decimal"` esteso anche agli input fuori `formSheet` (`m-profile.js`, `m-body.js`, `forms.js`).
5. **Moduli mancanti coperti:** creazione di `src/mobile/views/m-trash.js` (**Cestino Mobile**) e export di `openMobileMealSheet` in `src/mobile/forms.js` con fallback log rapido kcal/macro se manca la raccolta alimenti.

### Prompt completo per l'agente — Blocco P2A

```text
Obiettivo: eseguire il BLOCCO P2A — Persistenza `user_profiles.extra.ui_preferences`, Nuova Shell Mobile iOS a 4 Tab con sottomenu a scomparsa dalla floating pill (zero sovraccarico header), Search bar compatta accanto all'avatar profilo, Push-over drawer Account & Archivi + Cestino Mobile, Quick Add personalizzabili in Home, fix tastiera iOS senza doppio calcolo, Haptics nativi e Picker reattivo in `formSheet`. (Il Desktop resta invariato in questo blocco; le nuove viste Agenda Google Calendar, Servizi, Preventivi e Abbonamenti arriveranno in P2B).

Prima di iniziare:
1. Leggi `src/services/store.js` (`normalizeUserProfile`), `src/services/cloud.js` (`profileToRow`, `profileFromRow`), `src/mobile/mobile-app.js`, `src/mobile/mobile.css`, `src/mobile/ui.js`, `src/mobile/forms.js`, `src/mobile/native-ios.js`, `src/mobile/views/m-home.js`, `src/mobile/views/m-profile.js`, `src/mobile/views/m-body.js`, `capacitor.config.json`.
2. Esegui `npm run check` per confermare la baseline verde.

Esegui i seguenti interventi in ordine:

1. PERSISTENZA E SYNC DI `user_profiles.extra.ui_preferences` (`store.js` + `cloud.js`)
- In `src/services/store.js`: aggiorna `normalizeUserProfile()` per preservare e normalizzare `extra` (oggetto JSONB, es. `extra.ui_preferences` con `{ homeQuickAdds: ['meal','todo','expense','workout'], ... }`) senza mai scartarlo.
- In `src/services/cloud.js`: aggiorna `profileToRow()` e `profileFromRow()` affinché `extra` venga inviato e riletto fedelmente da Supabase invece di inviare `extra: {}` hardcodato.
- Aggiungi un test in `tests/cloud.test.js` che verifica il roundtrip locale → Supabase → reload di `user_profiles.extra.ui_preferences`.

2. REGISTRO MODULI & NAVIGAZIONE A 4 TAB CON SOTTOMENU A SCOMPARSA (`src/mobile/nav-config.js` + `src/mobile/mobile-app.js`)
- Crea `src/mobile/nav-config.js` (predisposto per la personalizzazione gerarchica di P5) con le 4 tab principali:
  1. **`Home` (`home`):** riepilogo del giorno, card di accesso rapido al giorno e barra/griglia compatta **Quick Add personalizzabili** (fino a 4 azioni scelte da `Impostazioni → Scorciatoie Home`, salvate in `user_profiles.extra.ui_preferences.homeQuickAdds`).
  2. **`Lavoro` (`work`):** sotto-tab **`Progetti`**, **`Clienti`**, **`Preventivi`**, **`Servizi`**, **`Soldi`**, **`Compravendita`**, **`Abbonamenti`** (in P2A collega subito le viste già esistenti e segnaposto puliti/routing pronto per `Servizi`, `Preventivi`, `Abbonamenti` che verranno completati in P2B).
  3. **`Corpo` (`body`):** sotto-tab **`Allenamento`**, **`Biometrie`**, **`Nutrizione`**.
  4. **`Agenda` (`agenda`):** **`Calendario`** + **`To-do`** (in P2A instrada su calendario/to-do esistenti, poi unificati in stile Google Calendar in P2B).
  *(Nota: `m-ai.js` resta archiviato e non importato in `mobile-app.js`.)*
- **Comportamento UX a scomparsa (ZERO affollamento header):**
  - **Niente barra fissa con 7 chip in header!** L'header resta leggerissimo: riga superiore (subito sotto `env(safe-area-inset-top)`) con **Search bar compatta a pillola** (espandibile al tap per ricerca globale) + **Avatar Profilo** a destra; sotto, il **Collapsing Title** della scheda corrente + eventuale tasto `+` / `⚙` solo dove serve.
  - **Floating Pill in basso** con le 4 tab + **Animated icons** (micro-animazione icona attiva) + **Shrinks on scroll** (si compatta allo scroll verso il basso).
  - **Grown into a menu / Hold for shortcuts:** toccando una tab principale con sotto-tab (o tenendo premuto / trascinando verso l'alto dalla pillola), si apre **a scomparsa** un pannello compatto sopra la pillola con le sue sotto-tab; toccando una sotto-tab, il pannello si chiude e si entra direttamente nella sua scheda dedicata!
  - **Rimuovi `.m-return-home-bar` ("← Torna a Home"):** usa `< Indietro` nell'header delle sottoviste di dettaglio.
  - **Gestione pulita dei gesti (zero conflitti):**
    - Se `stack.length > 1` (vista dettaglio): **Swipe back** orizzontale (attivo anche fuori dal bordo 24px, ignorando elementi dentro `[data-no-swipe]`).
    - Se `stack.length === 1` (livello tab radice): **Swipe between tabs** orizzontale tra le 4 tab principali (ignorando aree con scroll orizzontale `[data-no-tab-swipe]`, sheet e drawer aperti).
- **Push over drawer (`Account & Archivi`):** toccando l'avatar Profilo si apre un drawer fluido da destra con `Note & Inbox`, `Raccolte`, `Cestino` (nuova vista `src/mobile/views/m-trash.js` con ripristino, svuota cestino e toast `Annulla`), `Impostazioni` (inclusa configurazione **Scorciatoie Quick Add Home**) ed `Elimina Account`.

3. FIX TASTIERA iOS SENZA DOPPIO CALCOLO, HAPTICS & PICKER REATTIVO (`native-ios.js`, `haptics.js`, `mobile.css`, `ui.js`, `forms.js`)
- Crea `src/mobile/haptics.js` (wrapper sicuro di `@capacitor/haptics`: `hapticLight`, `hapticSuccess`, `hapticWarning`) e collegalo a cambio tab, aperture menu, spunta to-do, salvataggi ed eliminazioni.
- In `src/mobile/native-ios.js`:
  - Abilita `Keyboard.setAccessoryBarVisible({ isVisible: true })`.
  - Mantieni `Keyboard.resize: "body"` in `capacitor.config.json` e calcola l'altezza reale visibile tramite `window.visualViewport.height` impostando `--m-vv-h: ${Math.round(vv.height)}px` su `:root` (sia su Capacitor iOS che su Safari/PWA), più `body.ios-kb-open` quando la tastiera è aperta. **Non sottrarre `--ios-kb-h` da `100dvh`** per evitare il doppio calcolo.
- In `src/mobile/mobile.css` e `src/mobile/ui.js`:
  - Con `body.ios-kb-open`: nascondi la floating pill inferiore e limita `.m-sheet` a `max-height: calc(var(--m-vv-h, 100dvh) - var(--m-safe-t) - 16px)` così `.m-sheet-foot` (Salva/Annulla) resta sempre visibile sopra la tastiera.
  - Auto-scroll dell'input focalizzato dentro `.m-sheet-body`.
  - Chiusura tastiera (`blur()`) su tap fuori dall'input **ESCLUSIVAMENTE** su backdrop, drag handle o elementi non interattivi (`!e.target.closest('button, a, input, textarea, select, label')`) per non far mai perdere il click su "Salva".
- In `src/mobile/ui.js` e `src/mobile/forms.js`:
  - Migliora `formSheet` aggiungendo un **iOS Action Sheet / Picker ricercabile** per i campi `select` con un'API reattiva sul controller del foglio (`sheet.setFieldOptions(fieldId, newOptions, newValue)`), e aggiorna `openTransactionSheet` in `forms.js` affinché usi `setFieldOptions('category', ...)` al cambio Entrata/Uscita invece di manipolare `<select>.innerHTML`.
  - Estendi `inputmode="decimal"` a tutti gli input numerici anche fuori `formSheet` (`m-profile.js`, `m-body.js`, `forms.js`).
  - Estrai ed esporta `openMobileMealSheet` da `m-body.js` dentro `src/mobile/forms.js` con fallback a log rapido calorie/macro se l'utente non ha ancora una raccolta alimenti, così è usabile direttamente dal Quick Add di `Home`.

4. TEST & VERIFICA
- Scrivi test per `nav-config.js` e per il roundtrip di `user_profiles.extra.ui_preferences`.
- Esegui `npm run check && npx cap sync ios` e verifica la UI a `390×844`.
```

---

## 3. BLOCCO P2B — Motore Temporale Unificato, Agenda Google Calendar + To-do & Nuove Viste Mobile (`Servizi`, `Preventivi`, `Abbonamenti`)

### Correzioni tecniche critiche integrate nel prompt
1. **Nuove viste Mobile dedicate** per i moduli che oggi esistono solo su Desktop:
   - `src/mobile/views/m-services.js` (**`Servizi`**, su `services_catalog` + `openServiceSheet` in `forms.js`).
   - `src/mobile/views/m-quotes.js` (**`Preventivi`**, vista dedicata con filtri stato, totale concordato/incassato e collegamento a `openQuotePaymentSheet`).
   - `src/mobile/views/m-subscriptions.js` (**`Abbonamenti`**, su `finance_transactions` filtrati con `isRecurringParent(tx)`, aggiungendo `is_recurring` e `recurrence_frequency` in `openTransactionSheet` così si possono creare/modificare abbonamenti da iPhone!).
2. **Edge-case Agenda stile Google Calendar (`src/mobile/views/m-agenda.js`, sostituendo `m-calendar.js` e integrando `m-tasks.js`):**
   - **Collisioni orarie:** layout a colonne affiancate quando due o più eventi si sovrappongono.
   - **Eventi senza `end_time` e notturni:** durata di fallback `60 min`; fascia oraria 00:00–23:59 con auto-scroll iniziale alle `07:00` (così anche gli eventi notturni sono visibili senza tagliarli).
   - **Overflow fascia "Tutto il giorno":** 2 blocchi visivamente distinti (**To-do** vs **Spese/Entrate & Abbonamenti**), max 3 righe visibili per gruppo + toggle **`Mostra altri (N)`**.
   - **Interazione diretta:** tap su fascia oraria vuota (es. `16:00`) → apre `Nuovo evento` precompilato alle `16:00`; to-do con orario specifico mostrati nella rispettiva fascia oraria con stile distinto (quelli senza ora in "Tutto il giorno").
3. **Semantica esatta di `time-scope.js` per dominio:**
   - **Soldi:** conserva l'opzione `"Tutti i mesi"` dentro `⚙ Impostazioni Soldi` / selettore periodo (utile per date anomale).
   - **Compravendita:** KPI `In stock` atemporali; acquisti filtrati su `purchase_date`; vendite e utile netto su `sale_date`.
   - **Abbonamenti:** distingue chiaramente il **totale effettivo in scadenza nel periodo** (`getRecurrenceDates`) dal **costo normalizzato equivalente** (es. 120 €/anno = 10 €/mese).

### Prompt completo per l'agente — Blocco P2B

```text
Obiettivo: eseguire il BLOCCO P2B — Implementare il Motore Temporale Unificato (`Giorno | Settimana | Mese`), la nuova Agenda stile Google Calendar + To-do (`m-agenda.js`), le 3 nuove sotto-tab Mobile mancanti di Lavoro (`Servizi`, `Preventivi`, `Abbonamenti` con ricorrenze editabili) e i fogli pragmatici `⚙ Impostazioni <X>` sulle sotto-tab che hanno reali opzioni/azioni.

Prima di iniziare:
1. Leggi `src/mobile/mobile-app.js`, `src/mobile/nav-config.js`, `src/mobile/forms.js`, `src/mobile/views/m-calendar.js`, `src/mobile/views/m-tasks.js`, `src/mobile/views/m-finances.js`, `src/mobile/views/m-clients.js`, `src/services/finances.js` (`isRecurringParent`, `getRecurrenceDates`, `normalizeFrequency`), `src/modules/catalog.js`, `src/modules/quotes.js`.
2. Esegui `npm run check` per confermare la baseline verde.

Esegui i seguenti interventi in ordine:

1. MOTORE TEMPORALE UNIFICATO (`src/mobile/time-scope.js`)
- Crea il componente riutilizzabile `src/mobile/time-scope.js` con:
  - Selettore compatto `Giorno | Settimana | Mese` + navigazione `< periodo >` + tasto rapido `Oggi`.
  - Helper puri testabili: `getPeriodRange(scope, anchorIso)` → `{ startIso, endIso, label, days[] }`, `shiftPeriod(scope, anchorIso, delta)`, `isDateInRange(iso, startIso, endIso)`.
  - Opzione extra `allTime` supportata dove serve (es. `Soldi` → "Tutti i mesi" accessibile da `⚙ Impostazioni Soldi` o pillola periodo per trovare transazioni con date anomale).

2. NUOVA AGENDA STILE GOOGLE CALENDAR + TO-DO (`src/mobile/views/m-agenda.js`)
- Crea `src/mobile/views/m-agenda.js` che unifica `Calendario` e `To-do` dentro la tab `Agenda` (collega le vecchie route `calendar` e `tasks` di `mobile-app.js` a `m-agenda.js` per retrocompatibilità; mantieni i file legacy non rotti se referenziati da test):
  - **Vista Giornaliera:**
    - **Fascia superiore "Tutto il giorno"** divisa in 2 gruppi visivamente separati (colori/icone distinti):
      1. **To-do senza orario / del giorno** (spuntabili con Haptic + `Annulla`).
      2. **Spese, Entrate & Abbonamenti in scadenza** quel giorno (badge `€` verde/rosso ben distinto dai to-do).
      - **Anti-overflow:** mostra al massimo **3 righe per gruppo** con toggle compatto `Mostra altri (N)` espandibile.
    - **Griglia oraria Google Calendar (00:00–23:59, scroll automatico iniziale alle 07:00):**
      - Appuntamenti renderizzati come **rettangoli colorati** posizionati e alti in proporzione a `start_time` / `end_time` (durata fallback **60 min** se `end_time` manca).
      - **Collisioni orarie:** algoritmo puro `layoutOverlappingEvents(events)` che affianca gli eventi sovrapposti in colonne uguali senza mai nasconderne uno sotto l'altro.
      - **To-do con orario specifico:** mostrati nella fascia oraria corrispondente con badge/bordo tratteggiato distinto dagli appuntamenti.
      - **Tap su fascia oraria vuota** (es. `16:00`) → apre `openAppointmentSheet` precompilato su quella data e ora `16:00`.
  - **Vista Settimanale:** striscia 7 giorni (`[data-no-tab-swipe]`) con indicatori eventi/to-do/spese + elenco compatto della settimana.
  - **Vista Mensile:** calendario mensile con pallini distinti (eventi, to-do, movimenti) + dettaglio del giorno selezionato.
  - **Vista/Filtro `To-do`:** selettore pulito dentro `Agenda` per gestire l'elenco completo dei to-do (Oggi / In arrivo / Fatti + selezione multipla già esistente).

3. NUOVE SOTTO-TAB MOBILE DI `LAVORO` (`m-services.js`, `m-quotes.js`, `m-subscriptions.js` + `forms.js`)
- **`Servizi` (`src/mobile/views/m-services.js` + `openServiceSheet` in `forms.js`):**
  - Elenco ricercabile dei servizi (`services_catalog`: nome, categoria, prezzo, unità, descrizione), creazione/modifica/cestino con `Annulla` e selezione multipla.
- **`Preventivi` (`src/mobile/views/m-quotes.js`):**
  - Elenco dedicato dei preventivi (`quotes`) con filtro stato (`Tutti`, `Bozza`, `Inviato`, `Accettato`, `Rifiutato`, `Scaduto`), KPI concordato/incassato, tap per aprire `openQuotePaymentSheet` (stato, pagamenti) e selezione multipla.
- **`Abbonamenti` (`src/mobile/views/m-subscriptions.js` + supporto ricorrenze in `openTransactionSheet`):**
  - Aggiorna `openTransactionSheet` in `src/mobile/forms.js` aggiungendo lo switch `Ricorrente (Abbonamento)` e il campo `Frequenza` (`Settimanale`, `Mensile`, `Annuale`) + `Sospeso`.
  - Vista dedicata `m-subscriptions.js` su `finance_transactions` filtrati con `isRecurringParent(tx)`, integrata con `time-scope.js`: mostra chiaramente sia il **Totale in scadenza nel periodo selezionato** (usando `getRecurrenceDates`) sia il **Costo equivalente normalizzato** (es. settimanale/mensile/annuale), più lista abbonamenti attivi/sospesi editabili.
- **Aggiornamento `Soldi` & `Compravendita` (`m-finances.js` / vista `Compravendita` separata):**
  - Collega `time-scope.js` (`Giorno | Settimana | Mese`) mantenendo `"Tutti i mesi"` in `⚙ Impostazioni Soldi` e l'alert date anomale.
  - In `Compravendita`: mantieni i KPI **In stock** atemporali, filtra gli **acquisti** del periodo su `purchase_date` e **vendite / utile netto** del periodo su `sale_date`.

4. FOGLI PRAGMATICI `⚙ IMPOSTAZIONI <X>`
- Aggiungi il pulsante ingranaggio `⚙` SOLO sulle sotto-tab che hanno vere impostazioni/azioni una tantum (`Agenda`, `Soldi`, `Compravendita`, `Abbonamenti`, `Allenamento`, `Biometrie`, `Servizi`), evitando sheet vuoti su `Clienti`/`Progetti`/`Preventivi`.

5. TEST & VERIFICA
- Scrivi test unitari in `tests/time-scope-and-agenda.test.js` coprendo `getPeriodRange`, `layoutOverlappingEvents` (collisioni orarie e fallback 60 min), aggregazioni Compravendita (`purchase_date` vs `sale_date`) e Abbonamenti (`getRecurrenceDates` vs equivalente normalizzato).
- Esegui `npm run check && npx cap sync ios` e verifica le nuove viste a `390×844`.
```

---

## 4. BLOCCO P3 — Diario Nutrizione (`Corpo → Nutrizione`), Catalogo Comunitario, Ricette Componibili, Barcode & Foto IA (BYOK)

### Decisioni confermate
- **Posizione:** sotto-tab **`Corpo → Nutrizione`** (con Motore Temporale Unificato: `Giorno` mostra l'elenco piatto degli alimenti aggiunti + totali; `Settimana` e `Mese` mostrano le medie giornaliere di kcal/P/C/G).
- **Vista Giornaliera:** nessuna divisione in pasti e nessun orario di inserimento; ogni voce è modificabile/eliminabile al volo con `Annulla` e ricalcolo automatico su `body_daily_logs`.
- **Target ad anello ON/OFF** dentro **`⚙ Impostazioni Nutrizione`** (`user_profiles.nutrition_targets.enabled`): spento = 0 spazio occupato; acceso = barre ad anello per Kcal, Proteine, Carboidrati, Grassi.
- **Catalogo Alimenti Comunitario (`public.food_catalog`):** tutti aggiungono; **solo tu (admin)** puoi modificare o eliminare qualsiasi voce del catalogo globale. Include migrazione dei tuoi 1.359 alimenti + seed CREA Italia + Open Food Facts.
- **Ricette componibili & condivisibili:** creabili da zero o combinando alimenti del catalogo; quando un altro utente le usa vede tutti i sotto-alimenti e può modificarle liberamente per sé senza alterare l'originale.
- **Importazione CSV MyFitnessPal / simili** dentro **`⚙ Impostazioni Nutrizione`**.
- **Scansione Codice a Barre** (nativa iOS) + **Foto IA Vision BYOK** (chiave API personale utente in `⚙ Impostazioni Nutrizione`, salvata solo in locale).

> [!WARNING]
> **`[1 CONFERMA FINALE PRIMA DI LANCIARE P3]`**
> 1. **Provider per la chiave API personale Foto IA Vision (BYOK) in `⚙ Impostazioni Nutrizione`:** confermi di supportare sia **Google Gemini** (`gemini-2.5-flash`) sia **OpenAI** (`gpt-4o-mini`) a scelta dell'utente?

### Prompt completo per l'agente — Blocco P3

```text
Obiettivo: eseguire il BLOCCO P3 — Realizzare il sistema completo "Nutrizione" dentro `Corpo → Nutrizione` (Mobile & Desktop) con Diario Giornaliero/Settimanale/Mensile, Catalogo Alimenti Comunitario stile MyFitnessPal (tutti aggiungono, solo admin modifica/elimina), Ricette componibili ispezionabili e modificabili dagli altri utenti, Target ad anello ON/OFF e Import CSV MFP dentro `⚙ Impostazioni Nutrizione`, integrazione Open Food Facts/CREA + Scansione Barcode nativa iOS + stima Foto IA Vision BYOK (chiave API personale utente).

Prima di iniziare:
1. Leggi `supabase/migrations/017_multiuser_unlock.sql`, `src/services/collections.js`, `src/services/cloud-schema.js`, `src/services/store.js`, `src/modules/body-meal-picker.js`, `src/mobile/views/m-body.js`, `src/mobile/time-scope.js`, `ios/App/App/Info.plist`.
2. Esegui `npm run check` per confermare la baseline verde.

Esegui i seguenti interventi in ordine:

1. SCHEMA SUPABASE MULTI-UTENTE & CATALOGO COMUNITARIO (`supabase/migrations/018_nutrition_community.sql`)
- Aggiungi `is_admin boolean NOT NULL DEFAULT false` su `public.user_profiles` (imposta `true` per l'account proprietario `rmnntn01@gmail.com`).
- Crea `public.food_catalog`:
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`, `created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL`, `is_public boolean NOT NULL DEFAULT true`, `kind text NOT NULL DEFAULT 'food' CHECK (kind IN ('food', 'recipe'))`, `name text NOT NULL`, `brand text NOT NULL DEFAULT ''`, `barcode text`, `kcal_per_100 numeric(8,2) NOT NULL DEFAULT 0`, `protein_per_100 numeric(8,2) NOT NULL DEFAULT 0`, `carbs_per_100 numeric(8,2) NOT NULL DEFAULT 0`, `fat_per_100 numeric(8,2) NOT NULL DEFAULT 0`, `serving_size numeric(8,2) NOT NULL DEFAULT 100`, `serving_unit text NOT NULL DEFAULT 'g'` (`'g' | 'ml' | 'pz'`), `ingredients jsonb NOT NULL DEFAULT '[]'::jsonb`, `source text NOT NULL DEFAULT 'user'` (`'user' | 'mfp_import' | 'openfoodfacts' | 'crea'`), `usage_count int NOT NULL DEFAULT 0`, `is_deleted boolean NOT NULL DEFAULT false`, `created_at`, `updated_at`.
  - Colonna generata `fts tsvector` (italiano su `name || ' ' || brand`) + indice GIN su `fts` + indice unico parziale su `barcode WHERE barcode IS NOT NULL AND NOT is_deleted`.
  - **RLS:** `SELECT` per `authenticated` se `NOT is_deleted AND (is_public = true OR created_by = (SELECT auth.uid()))`; `INSERT` per `authenticated` con `created_by = (SELECT auth.uid())`; `UPDATE`/`DELETE` solo se `user_profiles.is_admin = true` oppure `(is_public = false AND created_by = (SELECT auth.uid()))`.
- Crea `public.food_diary_entries` (privata per utente, RLS owner-only `TO authenticated`):
  - `id`, `user_id`, `log_date date NOT NULL`, `food_id uuid REFERENCES public.food_catalog(id) ON DELETE SET NULL`, `food_name text NOT NULL`, `is_recipe boolean NOT NULL DEFAULT false`, `recipe_ingredients jsonb`, `quantity`, `unit`, `calories_kcal`, `protein_g`, `carbs_g`, `fat_g`, `is_deleted`, `deleted_at`, `created_at`, `updated_at`.
- Migra automaticamente in `public.food_catalog` (`is_public = true`, `source = 'mfp_import'`) gli alimenti già presenti in `brain_collection_items` della raccolta Alimenti esistente + seed base di ~120 alimenti freschi italiani (valori CREA/BDA).

2. MOTORE PURO NUTRIZIONE, RICETTE, OPEN FOOD FACTS & VISION BYOK (`src/services/nutrition.js`, `src/services/food-barcode.js`, `src/services/food-vision-byok.js`)
- `src/services/nutrition.js`: calcolo macro/ricette, `summarizeNutritionPeriod(entries, startIso, endIso)` (Giorno / Settimana / Mese), CRUD con ricalcolo automatico su `body_daily_logs` della stessa `log_date` + `Annulla`, e `importMfpCsvToNutrition(rows)` (diario privato + nuovi cibi al catalogo condiviso deduplicati).
- `src/services/food-barcode.js`: integrazione `@capacitor/barcode-scanner` (con fallback input manuale su Web) + `lookupBarcode(ean)` (prima `food_catalog`, poi API Open Food Facts, con salvataggio nel catalogo condiviso) + `NSCameraUsageDescription` in `ios/App/App/Info.plist`.
- `src/services/food-vision-byok.js`: chiave API personale salvata **solo localmente** sul dispositivo (`Gemini` / `OpenAI`), foto da `@capacitor/camera` / file input, anteprima editabile prima di salvare.

3. UI `CORPO → NUTRIZIONE` & `⚙ IMPOSTAZIONI NUTRIZIONE` (`src/mobile/views/m-nutrition.js` + `src/modules/nutrition.js`)
- Selettore temporale `Giorno | Settimana | Mese`.
- In `Giorno`: se `user_profiles.nutrition_targets.enabled === true` mostra **barre ad anello** (Kcal, P, C, G); se `false` solo riga compatta totali. Elenco piatto delle voci (nessun pasto, nessun orario), modifica/elimina al volo con `Annulla`. Apertura ricetta mostra tutti i sotto-alimenti modificabili liberamente per quel log (o salvabili come nuova variante).
- In `Settimana` / `Mese`: medie giornaliere kcal, P, C, G e giorni tracciati.
- In `⚙ Impostazioni Nutrizione`: Target ON/OFF + valori, `Importa CSV (MyFitnessPal / simili)`, configurazione **Chiave API Foto IA Vision (BYOK)** + test chiave.

4. TEST & VERIFICA
- Scrivi test in `tests/nutrition-community.test.js` (RLS catalogo comunitario/admin, ricette componibili e modificabili, sync `body_daily_logs`, target ON/OFF, medie settimanali/mensili, import CSV MFP, bypass Foto IA se chiave assente).
- Esegui `npm run check && npx cap sync ios`.
```

---

## 5. BLOCCO P4 — Apple Watch / HealthKit Completo & Data Science (`Home` + `Corpo → Stato Salute`) *(in attesa tue risposte)*

**Specifiche già confermate:**
- **Apple Watch / HealthKit** importazione completa di tutte le metriche e di tutto lo storico disponibile, con estensione del database (`019_healthkit_and_metrics.sql`).
- Vince il dato Apple Watch, ma resta sempre modificabile a mano in seguito.
- **Data Science Deterministico** (`data-insights.js`, 0 chiamate IA): metriche essenziali in **`Home`**, dettaglio completo e grafici in **`Corpo → Stato Salute`**.

> [!WARNING]
> **`[DOMANDE APERTE — P4]`**
> 1. **Protezione modifica manuale dopo sync Apple Watch:** se Apple Watch importa `Sonno = 7.2h` e poi tu lo modifichi a mano in `7.5h`, al riavvio successivo quel campo modificato a mano deve restare `7.5h` (tracciando `manual_overrides` sul giorno) oppure Apple Watch deve risovrascriverlo a `7.2h`?
> 2. **Quali 3–4 metriche essenziali vuoi in `Home`** (es. `Sonno / Recovery`, `Passi`, `Calorie / Macro`, `Peso trend EWMA`)?
> 3. **Allenamenti Apple Watch vs Scheda Pesi:** gli allenamenti importati da Apple Watch (corsa, camminata, durata, kcal) li mostriamo come elenco nella giornata dentro `Corpo → Allenamento` (separati dalle serie/ripetizioni `20(10,10,10)`)?

---

## 6. BLOCCO P5 — Personalizzazione Completa Gerarchia Menu, Aspetto & Prontezza App Store *(in attesa tue risposte)*

**Specifiche già confermate:**
- **Personalizzazione completa della gerarchia dei menu** (salvata in `user_profiles.extra.ui_preferences`): ogni utente può nascondere, mostrare, riordinare e spostare tab/sotto-tab senza snaturare i dati.
- **Aspetto avanzato** (temi, colori, font, dimensioni testo).
- **App Store residuo (dopo P1):** pagina pubblica **`/privacy.html`**, **Export dati personali** (JSON/CSV) e check `Info.plist`. *(`Elimina Account` già completato in P1!)*

> [!WARNING]
> **`[DOMANDE APERTE — P5]`**
> 1. Confermi che un utente possa anche **spostare una sotto-tab da una macro-tab a un'altra** (o promuoverla a tab principale, es. portare `Soldi` o `Nutrizione` nella barra principale)?
> 2. Hai già scelto il **nome pubblico per l'App Store** e l'**email di supporto** da inserire nella Privacy Policy?
