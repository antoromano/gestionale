# Roadmap Tecnica Prodotto V2 — Specifiche Confermate, Architettura & Domande Aperte

Questo documento riflette esclusivamente le tue decisioni progettuali e le diagnosi tecniche reali sul codice. Dove c'è anche una minima ambiguità, **non viene presa alcuna decisione arbitraria**: ogni punto aperto è marcato come **`[DOMANDA APERTA]`** in fondo al blocco relativo.

> [!NOTE]
> **Scelte confermate e vincoli fissi:**
> - **Rifiutati e rimossi:** ~~Onboarding guidato~~, ~~Modalità Freelance/Personale~~, ~~Divisione del diario nutrizione in 4 pasti fissi~~.
> - **Confermato:** Blocco **P1** (tecnico: Multi-Utente + IndexedDB scoped + stop popup sync).
> - **Aggiunti:** **Apple Watch / Apple Health (HealthKit)** · **Navigazione a 4 Tab** (`Home`, `Lavoro`, `Corpo`, `Agenda`) con **10 pattern iOS anti-AI-slop**, sottomenu e Quick Add dedicati per ogni tab · **Personalizzazione avanzata** da Profilo/Impostazioni (menu, temi, colori, font, dimensioni).

---

## 1. Diagnosi Tecnica Confermata (Cause Reali nel Codice)

| Bug / Limite segnalato | Causa esatta nel codice attuale | Blocco |
| :--- | :--- | :--- |
| Popup ripetuto *"Ho trovato N dati salvati nel browser"* | In [cloud.js](file:///Users/antonio/Gestionale1/src/services/cloud.js#L188-L193) `localStorage` satura i ~5 MB su iOS WKWebView (`store` + `snapshot` di 2.056+ righe); `writeJson(SNAPSHOT_KEY)` fallisce in silenzio, lo snapshot resta `{}` e al riavvio riscatta `confirmUploadLocal`. | **P1** |
| Blocco mono-utente | In [007_cloud_first.sql](file:///Users/antonio/Gestionale1/supabase/migrations/007_cloud_first.sql#L102-L149) i trigger `single_user_lock` e `adopt_orphan_rows` su `auth.users` impediscono nuove registrazioni; cache locale non isolata per `user_id`. | **P1** |
| Tastiera iOS copre i pulsanti e blocca l'uscita | [native-ios.js](file:///Users/antonio/Gestionale1/src/mobile/native-ios.js#L25-L29) imposta `body.ios-kb-open` ma [mobile.css](file:///Users/antonio/Gestionale1/src/mobile/mobile.css) non ha regole per quella classe né usa `--ios-kb-h` o accessory bar `Fine`. | **P2** |
| Navigazione rigida senza animazioni né micro-interazioni | [mobile-app.js](file:///Users/antonio/Gestionale1/src/mobile/mobile-app.js#L214-L250) sostituisce `innerHTML` senza transizioni; `@capacitor/haptics` è installato ma inutilizzato; `<select>` HTML grezzi. | **P2** |
| Nessuna lettura dati da Apple Watch / Apple Salute | Nessun bridge HealthKit nativo in `ios/App/`. | **P1.5 / HealthKit** |

---

## 2. Mappa dei Blocchi di Lavoro

| Blocco | Stato | Contenuto |
| :--- | :--- | :--- |
| **P1** | **Confermato (pronto)** | Sblocco Multi-Utente Supabase, IndexedDB isolato per `user_id`, fix definitivo popup sync, Auth multi-utente. |
| **P1.5 (HealthKit)** | **In definizione** | Sincronizzazione e importazione automatica dati da **Apple Watch / Apple Salute (HealthKit)** stile Bevel. |
| **P2** | **In definizione** | Nuova navigazione a **4 Tab** (`Home`, `Lavoro`, `Corpo`, `Agenda`), 10 pattern iOS anti-AI-slop, sottomenu & Quick Add per tab, fix tastiera iOS, picker/tendine ottimizzati. |
| **P3** | **Quasi definito** | Diario **Nutrizione** giornaliero (sotto `Corpo → Nutrizione`), vista voci del giorno + modifica/cancellazione immediata + catalogo alimenti multi-utente. |
| **P4** | **In attesa** | Motore **Data Science Deterministico** (`data-insights.js`: EWMA peso, TDEE empirico, ACWR, Z-score 28gg, correlazioni `t → t+1`). |
| **P5** | **In definizione** | **Personalizzazione Avanzata** (menu configurabili, temi, colori, font, size) + **Prontezza App Store** (Elimina Account, Privacy Policy, Export dati). |

---

## 3. Dettaglio Blocchi & Domande Aperte

### BLOCCO P1 — Multi-Utente, Storage IndexedDB Scoped & Fix Definitivo Sync *(CONFERMATO — Prompt pronto)*

```text
Obiettivo: eseguire il BLOCCO P1 — Sbloccare l'app in modalità Multi-Utente su Supabase, migrare la cache locale da `localStorage` a `IndexedDB` isolato per `user_id` ed eliminare definitivamente il bug del popup ripetuto "Ho trovato N dati salvati solo in questo browser".

Prima di iniziare:
1. Leggi `supabase/migrations/007_cloud_first.sql`, `supabase/migrations/008_auth_and_realtime.sql`, `src/services/store.js`, `src/services/cloud.js`, `src/services/auth.js`, `src/modules/auth-screen.js`, `src/main.js`, `tests/cloud.test.js`, `tests/helpers/fake-supabase.js`.
2. Esegui `npm run check` per confermare la baseline verde.

Esegui i seguenti interventi in ordine:

1. SBLOCCO MULTI-UTENTE SU SUPABASE (`supabase/migrations/017_multiuser_unlock.sql`)
- Rimuovi i trigger mono-utente su `auth.users`:
  - `DROP TRIGGER IF EXISTS single_user_lock ON auth.users;`
  - `DROP FUNCTION IF EXISTS public.single_user_lock();`
  - `DROP TRIGGER IF EXISTS adopt_orphan_rows ON auth.users;`
  - `DROP FUNCTION IF EXISTS public.adopt_orphan_rows();`
- Verifica che TUTTE le tabelle sincronizzate abbiano `ENABLE ROW LEVEL SECURITY` e policy basate strettamente su `(SELECT auth.uid()) = user_id` (nessuna riga leggibile/scrivibile da altri utenti).
- Aggiungi una RPC sicura `public.delete_my_account()` (`SECURITY DEFINER`) che elimina tutte le righe dell'utente `auth.uid()` e cancella il record da `auth.users` (requisito Apple App Store Guideline 5.1.1(v)).
- Crea la tabella `public.user_profiles` (`user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE`, `display_name text`, `nutrition_targets jsonb NOT NULL DEFAULT '{"calories":2200,"protein":150,"carbs":220,"fat":70}'::jsonb`, `ui_preferences jsonb NOT NULL DEFAULT '{}'::jsonb`, `created_at`, `updated_at`) con RLS owner-only.

2. ARCHITETTURA STORAGE LOCALE: INDEXEDDB SCOPED PER `user_id` (`src/services/local-cache.js` + `store.js` + `cloud.js`)
- Crea `src/services/local-cache.js` basato su `IndexedDB` (con fallback trasparente in memoria per l'ambiente test Vitest), usando chiavi prefissate per `userId` (`cache_<userId>`, `snapshot_<userId>`, `lastPull_<userId>`).
- Rimuovi il salvataggio dello store completo e dello snapshot da `localStorage` (che su iOS WKWebView saturava i 5 MB causando `QuotaExceededError` silenzioso e il loop infinito `neverSynced === true`).
- Rendi gli hash dello snapshot in `cloud.js` compatti (hash leggero al posto della serializzazione JSON completa) così lo snapshot pesa pochi KB anche con migliaia di record.
- Elimina il popup `confirmUploadLocal` (`window.confirm`) da `src/main.js` e `cloud.js`:
  - Supabase è sempre la fonte unica di verità. Al login si carica la cache IndexedDB del singolo `userId` (se presente) e si sincronizza col cloud senza alcun popup.
  - Al logout (`signOut`), pulisci lo stato in memoria dello `store` così un secondo utente sullo stesso dispositivo non vede né eredita mai i dati del primo.
- Per `body_daily_logs`, aggiungi caricamento efficiente al boot (finestra recente in hydrate immediato + caricamento storico completo on-demand).

3. FLUSSO AUTH MULTI-UTENTE PULITO (`src/services/auth.js` + `src/modules/auth-screen.js`)
- Rimuovi ogni messaggio "questa app ha un solo utente".
- Supporta **Accedi**, **Crea account** (gestendo eventuale conferma email Supabase) e **Password dimenticata** (`resetPasswordForEmail`).

4. TEST & VERIFICA
- Aggiorna `tests/helpers/fake-supabase.js` e `tests/cloud.test.js` per testare isolamento tra Utente A e Utente B, assenza di `confirmUploadLocal` e persistenza snapshot senza limiti di quota.
- Esegui `npm run check` e applica/verifica la migrazione su Supabase.
```

---

### BLOCCO P1.5 — Sincronizzazione Apple Watch / Apple Salute (HealthKit) *(stile Bevel)*

**Come funziona tecnicamente su iPhone (Capacitor iOS):**
- Apple Watch scrive automaticamente tutti i dati in **Apple Salute (HealthKit)**.
- Un'app iOS con la capability **HealthKit** attiva chiede il permesso all'utente una sola volta tramite il foglio nativo Apple (*"Consenti a Gestionale di leggere Sonno, Passi, Peso..."*), legge lo storico già presente su iPhone (es. ultimi 30–365 giorni) e sincronizza i nuovi dati a ogni apertura dell'app — esattamente come fa Bevel.
- **Cosa serve lato tecnico:**
  1. Bridge nativo HealthKit in `ios/App/` (plugin Swift dedicato o pacchetto Capacitor HealthKit compatibile con SPM).
  2. Attivazione capability **HealthKit** su Apple Developer Portal (`it.antoromano.gestionale`) + in Xcode (`Signing & Capabilities → + Capability → HealthKit`) + stringa `NSHealthShareUsageDescription` in [Info.plist](file:///Users/antonio/Gestionale1/ios/App/App/Info.plist).
  3. Mappatura deterministica verso `body_daily_logs` (e opzionalmente nuove colonne se servono metriche extra come HRV / FC a riposo).

> [!WARNING]
> **`[DOMANDE APERTE — P1.5 HealthKit]`** *(rispondi prima di scrivere il prompt)*
> 1. **Quali metriche Apple Health vuoi importare nella prima versione?** Esempio: `Sonno (ore + fasi/qualità)`, `Passi`, `Peso corporeo`, `Calorie attive bruciate`, `FC a riposo`, `HRV`, `Sessioni di allenamento Apple Watch`?
> 2. **Regola di precedenza (conflitto manuale vs Apple Watch):** se per un giorno hai già inserito a mano un dato (es. `Peso` o `Sonno`), preferisci che **vinca sempre il tuo dato manuale**, oppure che **Apple Health sovrascriva** automaticamente?
> 3. **Quanti giorni di storico importare al primo collegamento?** (es. ultimi 30 giorni, 90 giorni, 1 anno o tutto lo storico disponibile?)
> 4. **Ordine:** vuoi eseguire HealthKit subito dopo P1 (prima di P2), oppure dopo P2/P3?

---

### BLOCCO P2 — Nuova Navigazione a 4 Tab (stile Instagram) & UX iOS Anti-AI-Slop

**Architettura definita da te:**
- **4 Tab principali nella barra inferiore:**
  1. **`Home`** — riepilogo della giornata e finestre/card collegate alle varie tab per quel giorno.
  2. **`Lavoro`** — sotto-tab: **`Progetti`**, **`Clienti`**, **`Preventivi`**, **`Listino`**, **`Soldi`**, **`Compravendita`**.
  3. **`Corpo`** — sotto-tab: **`Allenamento`**, **`Biometrie`**, **`Nutrizione`**.
  4. **`Agenda`** — calendario con sotto-tab selezionabili: **`Giornaliera`**, **`Settimanale`**, **`Mensile`**.
- **Comportamento tab & Quick Add:**
  - Ogni tab apre/mostra un proprio sottomenu con le sue sotto-tab e il **suo Quick Add personale** (niente più un unico `+` globale per tutto).
  - Ogni sotto-tab ha un proprio **menu dedicato e personalizzato**.
- **Avatar Profilo in alto a destra:**
  - Apre il cassetto/schermata **Account & Archivi** (`Note & Inbox`, `Raccolte`, `Cestino`, `Impostazioni`, `Elimina Account`) + le **impostazioni avanzate** (personalizzazione menu, temi, colori, font, dimensioni, ecc.).
- **I 10 pattern di navigazione iOS richiesti ("App Navigation That Don't Feel AI Slop") + fix tastiera:**
  - `Shrinks on scroll` · `Floating pill` · `Grown into a menu` · `Swipe between tabs` · `Animated icons` · `Search at the bottom` · `Push over drawer` · `Hold for shortcuts` · `Collapsing title` · `Swipe back anywhere`.
  - Fix tastiera iOS (`--ios-kb-h`, barra `Fine`, sheet sempre visibili sopra la tastiera, chiusura tastiera su tap/scroll), Haptics nativi, e picker/tendine ottimizzate.

> [!WARNING]
> **`[DOMANDE APERTE — P2 Navigazione & UX iOS]`** *(rispondi prima di congelare il prompt di P2)*
> 1. **Dove collochiamo `To-do` e `Abbonamenti / Uscite fisse`?**
>    - `To-do` lo vuoi come sotto-tab dentro **`Lavoro`**, dentro **`Agenda`**, oppure visibile sia in `Home` che in una delle due?
>    - `Abbonamenti / Uscite fisse` sta dentro **`Lavoro → Soldi`** come vista/filtro interno o come sotto-tab separata?
> 2. **Come immagini il sottomenu di ogni tab (`Grown into a menu` + `Floating pill`)?**
>    - Quando tocchi una tab (es. `Lavoro`), preferisci:
>      - **(A)** la pillola flottante in basso si espande (`grown into a menu`) mostrando le sotto-tab + il Quick Add della tab, oppure
>      - **(B)** le sotto-tab compaiono come barra/chip dedicata (in basso sopra la pillola o in alto sotto il Collapsing Title) e la pillola si espande sul Quick Add / menu contestuale?
> 3. **`Search at the bottom`:** vuoi un pulsante/pillola di ricerca separata accanto alla floating pill in basso (stile iOS 18/26 Safari/Foto/App Store), oppure integrata dentro la barra flottante?
> 4. **Desktop (Web App):** per ora in P2 ci concentriamo solo su **Mobile iOS** (lasciando il Desktop stabile) oppure vuoi riallineare subito anche la sidebar Desktop alle stesse 4 macro-aree (`Home`, `Lavoro`, `Corpo`, `Agenda`)?

---

### BLOCCO P3 — Diario Nutrizione Giornaliero (`Corpo → Nutrizione`)

**Specifiche confermate da te:**
- Vive dentro **`Corpo → Nutrizione`** (sotto-tab dedicata, accessibile anche dalla card del giorno in `Home`).
- **Nessuna divisione forzata in pasti** (niente Colazione/Pranzo/Cena/Spuntini obbligatori): mostra in modo chiaro e immediato **l'elenco degli alimenti aggiunti nella giornata** e i **totali della giornata** (kcal, Proteine, Carboidrati, Grassi) subito in cima.
- **Modifica facilissima:** tocchi qualsiasi voce aggiunta per cambiare quantità/grammi, duplicare o eliminare (con `Annulla`), con ricalcolo automatico su `body_daily_logs`.
- **Database multi-utente (`018_nutrition_diary.sql`):**
  - `public.food_catalog` (alimenti globali `is_global = true` + alimenti personali di ogni utente, con migrazione automatica dei tuoi 1.359 alimenti già importati).
  - `public.food_diary_entries` (voci giornaliere per utente e data, sincronizzate automaticamente con i totali di `body_daily_logs`).

> [!WARNING]
> **`[DOMANDE APERTE — P3 Nutrizione]`** *(rispondi quando vuoi chiudere P3)*
> 1. **Catalogo iniziale per i tuoi amici tester:** vuoi che pre-popoliamo `food_catalog` con ~150 alimenti comuni italiani (`is_global = true`) così possono loggare subito, e/o vuoi rendere condivisi (`is_global = true`) alcuni/tutti i tuoi 1.359 alimenti di MyFitnessPal?
> 2. **Target giornalieri (kcal / P / C / G):** vuoi che nella testa di `Nutrizione` si vedano solo i totali assunti, oppure totali + barre/anello rispetto a un target giornaliero modificabile?
> 3. **Orario / etichetta opzionale:** anche senza dividere la pagina in 4 sezioni pasto, vuoi mostrare l'orario di inserimento (es. `13:15`) o una nota opzionale su ogni voce, oppure tenere la riga super minimale (`Nome alimento · grammi · kcal / P / C / G`)?

---

### BLOCCO P4 — Motore Data Science Deterministico (`Stato Attuale` stile Bevel / MacroFactor)

**Specifiche recuperate dalle vecchie progettazioni (0 token IA, 0 costi server):**
- `src/services/data-insights.js`: calcola in codice puro Baseline 28gg + Z-score, Peso depurato **EWMA + TDEE empirico reale** (`min_samples >= 14`), **ACWR muscolare** (carico 7gg / 28gg), correlazioni `t → t+1` (sonno → energia, carbo → performance, passi → peso) e metriche business (MRR vs costi fissi, €/h reale).

> [!WARNING]
> **`[DOMANDE APERTE — P4 Data Science]`**
> 1. Dove vuoi collocare questi grafici/metriche dentro **`Corpo`**: come sezione in cima a **`Biometrie`**, come 4ª sotto-tab **`Stato Attuale`**, oppure distribuiti tra `Home` e `Corpo → Biometrie`?

---

### BLOCCO P5 — Personalizzazione Avanzata (Menu, Temi, Colori, Font, Size) & Prontezza App Store

**Specifiche confermate da te (sostituisce Onboarding e Modalità Freelance/Personale):**
- **Personalizzazione da Profilo → Impostazioni (`ui_preferences` sincronizzate su Supabase per utente):**
  - **Personalizzazione dei menu:** attivare/disattivare e riordinare tab/sotto-tab visibili (così ogni utente o amico tester si cuce l'app addosso senza preset rigidi).
  - **Temi & Aspetto:** Chiaro / Scuro / Automatico di sistema, colore accento personalizzabile, scelta famiglia font, dimensione testo (`Compatto / Normale / Grande`).
- **Requisiti obbligatori Apple App Store:**
  - Pulsante **Elimina Account** in-app (con doppia conferma → chiama `delete_my_account()`).
  - Pagina pubblica **Privacy Policy** (`/privacy.html`) e link in Login e Profilo.
  - Export dati personali (JSON/CSV).

> [!WARNING]
> **`[DOMANDE APERTE — P5 Personalizzazione & App Store]`**
> 1. La personalizzazione del menu deve riguardare **solo le sotto-tab** (es. nascondere `Preventivi` o `Compravendita` dentro `Lavoro`), oppure permettere anche di **nascondere/riordinare una delle 4 tab principali**?
> 2. Hai già un nome definitivo per l'App Store (es. `Niobase`, `Gestionale`, altro) e un'email di supporto pubblica da inserire nella Privacy Policy?
