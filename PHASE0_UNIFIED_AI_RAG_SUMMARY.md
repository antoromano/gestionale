# FASE 0 — Riparazione, Unificazione AI/RAG & Preparazione Tecnica

Riepilogo tecnico delle modifiche applicate a `Gestionale1` nella **FASE 0** per unificare le due pipeline AI/RAG, estendere l'indicizzazione semantica ai record operativi del gestionale e predisporre i ganci di osservabilità (`usage` token) e sicurezza Edge.

---

## 1. Unificazione Domini e Contratti Condivisi
- **Fonte unica dei domini (`CANONICAL_DOMAINS`)** definita in `src/services/rag-core.js` ed esportata con gli alias retrocompatibili `RAG_DOMAINS` e `BRAIN_DOMAINS` (riesportati anche da `src/services/brain.js`), coprendo i 10 ambiti canonici: `work`, `client`, `tech`, `body`, `cucina`, `finance`, `personal`, `idea`, `auto`, `hobby` con metadati completi (`{ label, icon, badge }`).
- Aggiornati `DEFAULT_DOMAIN_RULES`, `normalizeProfile()` (preservando eventuali domini aperti custom salvati nel DB) e `detectDomain()` per riconoscere anche `finance`, `client`, `idea`, `auto` e `hobby` senza alterare i comportamenti attesi dalla suite esistente.

---

## 2. Unificazione delle Due Pipeline AI / RAG
- **Knowledge Graph in Personal RAG (`askRag` / `rag-server.js` / `personal-rag.js`)**:
  - Introdotta la funzione pura `traverseKnowledgeGraph(graph, queryText, { maxHops: 2, limit: 15 })` in `src/services/rag-core.js` (compatibile sia con lo store locale sia con le righe grezze `brain_nodes` + `brain_edges` su Supabase).
  - Iniettata `getGraph()` in `src/services/personal-rag.js` e `src/services/rag-server.js`.
  - Aggiunta la sezione citabile `### Relazioni dal Knowledge Graph (1-2 hop)` in `buildRagPrompt` con codici `[G1]`, `[G2]`, ... verificabili nelle fonti della UI Desktop (`src/modules/brain-chat.js`) e Mobile (`src/mobile/views/m-ai.js`), oltre all'espansione dei termini in `selectRelevantFacts` verso i nodi raggiunti.
- **Unificazione `querySecondBrain` (`src/services/brain.js`), `processAiPrompt` (`src/services/ai.js`) e `telegram-webhook`**:
  - Rimossi gli algoritmi duplicati di cosine similarity, stopword e ranking lessicale in `src/services/brain.js`, riusando `cosine`, `tokenize`, `searchMemoriesLocal`, `selectRelevantFacts`, `traverseKnowledgeGraph`, `filterMemoriesByPrivacy` e `filterFactsByPrivacy` da `src/services/rag-core.js`.
  - In modalità cloud (`cloud.started`), `querySecondBrain` interroga ora anche i chunk indicizzati su Supabase tramite `searchChunks` (`match_brain_memories_hybrid`), rendendo visibili PDF e chat importate anche a **Inspector AI** e **Avvocato del Diavolo**.
  - `processAiPrompt` (`src/services/ai.js`), `buildDevilsAdvocateEvidence` (`src/services/devils-advocate.js`) e `extractWithAi` (`supabase/functions/telegram-webhook/handler.js`) applicano `brain_assistant_profiles` (`global_instructions`, `domain_rules` dell'ambito rilevato e permessi granulari `live_data_permissions`).

---

## 3. Estensione dell'Indicizzazione Semantica ai Dati del Gestionale
- Creato il modulo dedicato `src/services/brain-entity-indexer.js` collegato agli hook `store.onEntityChange` (estesi in `src/services/store.js` a `quotes`, `appointments`, `permanentDelete`, `emptyTrash`, `saveFullQuote` e `clearAll`):
  - **Clienti**: `source_type = 'client'`, `source_id = client.id`, `domain = 'client'`
  - **Preventivi e lavori**: `source_type = 'quote'`, `source_id = quote.id`, `domain = 'work'` (con cliente, stato offerta/lavoro, importo concordato e voci principali)
  - **Appuntamenti**: `source_type = 'appointment'`, `source_id = appointment.id`, `domain = 'work'`
  - **Sessioni Body**: `source_type = 'body_log'`, `source_id = 'body_day_<YYYY-MM-DD>'`, `domain = 'body'` (compattazione giornaliera biometria + allenamenti con debounce anti-rumore)
- **Idempotenza e ciclo di vita**: nessun ricalcolo embedding se il testo è invariato; rimozione immediata della riga in `brain_memories` su `moveToTrash` (`is_deleted: true`), `permanentDelete` o svuotamento della giornata Body.
- **Privacy finanziaria**: `finance_transactions` e `trading_items` non vengono mai auto-indicizzati in `brain_memories`, e `filterMemoriesByPrivacy` filtra rigorosamente lato retrieval ogni memoria in base a `live_data_permissions`.
- **Azione UI in Impostazioni**: aggiunto in `src/modules/settings.js` (sezione *Avanzate • Second Brain*) il pulsante **"Indicizza dati gestionale nel Second Brain"** con contatore live di avanzamento e report dettagliato.
- **Migrazione SQL**: aggiunta `supabase/migrations/011_phase0_entity_indexing.sql` con indice parziale `idx_brain_memories_user_source` su `(user_id, source_type, source_id) WHERE source_id IS NOT NULL AND NOT is_deleted`.

---

## 4. Telemetria Token `usage` & Sicurezza Edge
- **Normalizzazione `usage` (`{ inputTokens, outputTokens, totalTokens } | null`)**:
  - `src/services/gemini-core.js`: `normalizeGeminiUsage` in `generate` / `geminiGenerate` (inclusi `thoughtsTokenCount`).
  - `src/services/ai-providers.js`: `normalizeProviderUsage` in `openaiGenerate`, `anthropicGenerate` e propagazione in `generateStructured` (oltre a `ai-client.js`, `ai.js`, `rag-core.js` e `gemini-assistant`).
- **Autenticazione esplicita in `supabase/functions/gemini-assistant/index.ts`**:
  - Aggiunta verifica esplicita dell'header `Authorization: Bearer <token>` e validazione dell'utente autenticato tramite Supabase Auth (`auth.getUser(token)` in `verifyEdgeBearerAuth`), restituendo `{ ok: false, error: { code: 'unauthorized', ... } }` se mancante, scaduto o non valido.

---

## 5. Sincronizzazione, Test & Build
- Copie condivise sincronizzate tramite `node scripts/sync-edge-shared.mjs` su `gemini-assistant`, `personal-rag-chat` e `telegram-webhook`.
- Nuova suite `tests/phase0-unified-rag.test.js` (5 test completi di integrazione con `fake-supabase.js` e `stub-openai.js`): **144/144 test verdi** su 7 file (`npm test`) e build Vite pulita (`npm run build`).
