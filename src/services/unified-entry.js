// src/services/unified-entry.js
// Ingresso Unico con Router d'Intento a 3 Livelli:
//  • Livello 1 — Regole Veloci a 0 Token (allegati, domande pure, Lookup-First raccolte)
//  • Livello 2 — Classificatore Multi-Intento AI (tier `fast`, budget ridotto) per frasi miste/ambigue
//  • Livello 3 — Rilevamento automatico dell'ambito (0 selettori manuali "Argomento")
// Flusso di conferma ibrido:
//  • Azioni sicure al 100% → salvate subito con riepilogo + [Annulla]
//  • Stime/incertezze → `pendingConfirmations` per pop-up immediato o Waiting
//  • Regole/profilo → MAI salvate in silenzio (`proposedRules` per conferma esplicita o Waiting)

import { store } from './store.js';
import { aiGenerate, isAiConfigured, GeminiError } from './ai-client.js';
import { routeAiRequest } from './ai-router.js';
import { processAiPrompt, applyAiResultToStore, undoAiResult } from './ai.js';
import { askPersonalRag, saveRuleFromChat } from './personal-rag.js';
import { generateEmbeddingDetailed, computeLocalEmbedding } from './brain.js';
import { getAssistantProfile, saveAssistantProfile } from './assistant-profile.js';
import { detectDomain, CANONICAL_DOMAINS } from './rag-core.js';
import { localTodayIso, normalizeTransaction, normalizeTradingItem } from './finances.js';
import {
  parseCollectionInputEntries,
  matchCollectionItemLocal,
} from './collections-core.js';
import {
  listCollections,
  getCollection,
  searchCollectionItems,
  createCollectionItem,
  deleteCollectionItem,
  resolveCollectionInput,
  commitResolvedCollectionDraft,
  undoCollectionLogActions,
} from './collections.js';
import {
  createWaitingItem,
  enqueueCollectionDraftToWaiting,
  enqueueBatchResultToWaiting,
} from './waiting.js';
import { discoverEmergentCollections } from './collection-discovery.js';
import {
  classifyTier1Text,
  buildTier2ClassifierPrompt,
  normalizeTier2Plan,
} from './unified-entry-core.js';

export { classifyTier1Text, classifyAttachmentKind } from './unified-entry-core.js';

function getEntityDomainContext(llmDomain = null) {
  return {
    clients: store.getAll('clients'),
    collections: listCollections(),
    exercises: store.getBodyColumns ? store.getBodyColumns() : [],
    llmDomain,
  };
}

function summarizeCapture(applied) {
  if (!applied) return '';
  const bits = [];
  if (applied.body) bits.push(applied.workouts ? `Diario corpo (${applied.workouts} esercizi)` : 'Diario corpo');
  if (applied.finance) bits.push(`${applied.finance} ${applied.finance === 1 ? 'movimento' : 'movimenti'}`);
  if (applied.trading) bits.push(`${applied.trading} ${applied.trading === 1 ? 'articolo' : 'articoli'}`);
  if (applied.todos) bits.push(`${applied.todos} ${applied.todos === 1 ? 'to-do' : 'to-do'}`);
  if (applied.appointments) bits.push(`${applied.appointments} in agenda`);
  return bits.join(' · ');
}

/**
 * Tenta un match deterministico a 0 token su una raccolta attiva con ponte/lookup.
 */
async function tryTier1CollectionLookup(text, logDate) {
  const entries = parseCollectionInputEntries(text);
  if (entries.length === 0) return null;

  const cols = listCollections().filter(c => c.lookup_enabled !== false);
  if (cols.length === 0) return null;

  // Priorità alle raccolte con ponte Corpo (`scale_and_sum_to_body`)
  const ordered = [...cols].sort((a, b) => {
    const aBody = a.bridge_config?.type === 'scale_and_sum_to_body' ? 2 : (a.bridge_config ? 1 : 0);
    const bBody = b.bridge_config?.type === 'scale_and_sum_to_body' ? 2 : (b.bridge_config ? 1 : 0);
    return bBody - aBody;
  });

  for (const col of ordered) {
    let highHits = 0;
    for (const entry of entries) {
      const candidates = await searchCollectionItems(col.id, entry.name, { limit: 6 });
      const evalRes = matchCollectionItemLocal(entry.name, candidates, { limit: 3 });
      if (evalRes.confidence === 'high') highHits++;
    }
    if (highHits === entries.length) {
      const saved = await resolveCollectionInput({
        collectionId: col.id,
        rawText: text,
        logDate,
        autoSaveWhenAllMatched: true,
      });
      return { collection: col, result: saved };
    }
  }
  return null;
}

function normalizeInlineCaptureAction(action, logDate) {
  const finance_transactions = (action.finance_transactions || [])
    .map(t => normalizeTransaction({
      ...t,
      type: t?.type === 'income' ? 'income' : 'expense',
      date: t?.date || logDate,
    }))
    .filter(t => t.amount > 0 && t.description);

  const trading_items = (action.trading_items || [])
    .map(t => normalizeTradingItem(t))
    .filter(t => t.title);

  const todos = (action.todos || [])
    .filter(t => t && String(t.title || '').trim())
    .map(t => ({
      title: String(t.title).trim(),
      notes: String(t.notes || '').trim(),
      client_id: t.client_id || null,
      due_date: t.due_date || null,
      priority: ['bassa', 'media', 'alta', 'urgente'].includes(t.priority) ? t.priority : 'media',
      compensation_amount: Number(t.compensation_amount) || 0,
    }));

  const appointments = (action.appointments || [])
    .filter(a => a && String(a.title || '').trim() && a.start_time)
    .map(a => ({
      title: String(a.title).trim(),
      description: String(a.description || '').trim(),
      location: String(a.location || '').trim(),
      client_id: a.client_id || null,
      start_time: a.start_time,
      end_time: a.end_time || null,
      is_all_day: Boolean(a.is_all_day),
      activity_type: a.activity_type || 'general',
      compensation_amount: Number(a.compensation_amount) || 0,
    }));

  let body_log = null;
  if (action.body_log && typeof action.body_log === 'object') {
    const bl = action.body_log;
    const hasBio = ['sleep_hours', 'body_weight_kg', 'calories_kcal', 'protein_g', 'carbs_g', 'fat_g']
      .some(k => bl[k] !== null && bl[k] !== undefined && bl[k] !== '');
    if (hasBio || (Array.isArray(bl.workout_entries) && bl.workout_entries.length > 0)) {
      body_log = {
        date: String(bl.date || logDate).slice(0, 10),
        sleep_hours: bl.sleep_hours != null ? Number(bl.sleep_hours) : null,
        body_weight_kg: bl.body_weight_kg != null ? Number(bl.body_weight_kg) : null,
        calories_kcal: bl.calories_kcal != null ? Number(bl.calories_kcal) : null,
        protein_g: bl.protein_g != null ? Number(bl.protein_g) : null,
        carbs_g: bl.carbs_g != null ? Number(bl.carbs_g) : null,
        fat_g: bl.fat_g != null ? Number(bl.fat_g) : null,
        workout_entries: Array.isArray(bl.workout_entries) ? bl.workout_entries : [],
      };
    }
  }

  const hasAny = Boolean(
    body_log
    || finance_transactions.length
    || trading_items.length
    || todos.length
    || appointments.length
    || (action.clients_to_create || []).length,
  );

  return hasAny ? {
    body_log,
    finance_transactions,
    trading_items,
    todos,
    appointments,
    clients_to_create: Array.isArray(action.clients_to_create) ? action.clients_to_create : [],
  } : null;
}

/**
 * Router d'Ingresso Unico a 3 Livelli:
 * accetta qualsiasi input testuale o allegato e decide automaticamente dove instradarlo
 * senza alcun selettore manuale "Argomento".
 */
export async function processUnifiedEntry({
  text = '',
  attachments = [],
  history = [],
  source = 'app',
  activeModule = null,
  tierOverride = null,
  bypassCache = false,
  logDate = localTodayIso(),
  aiGenerateFn = null,
  askRagFn = null,
  processAiPromptFn = null,
  runDiscovery = true,
} = {}) {
  const cleanText = String(text || '').trim();
  const tier1 = classifyTier1Text(cleanText, { attachments });
  const domain = detectDomain(cleanText, getEntityDomainContext());

  // ── LIVELLO 1: Allegati (0 token) ────────────────────────────────────────
  if (tier1.intent === 'collection_import' || tier1.intent === 'archive_import' || tier1.intent === 'image_capture') {
    return {
      tier: 1,
      intent: tier1.intent,
      domain,
      aiCalls: 0,
      attachments,
      summary: tier1.reason,
      answer: '',
      sources: [],
      appliedSummaries: [],
      undoSteps: [],
      collectionUndoTokens: [],
      createdCollectionItems: [],
      pendingConfirmations: [],
      proposedRules: [],
      emergentProposals: [],
    };
  }

  if (tier1.intent === 'empty') {
    throw new Error('Scrivi una domanda, una nota o un elemento da registrare.');
  }

  const runRag = askRagFn || askPersonalRag;

  // ── LIVELLO 1: Domanda pura evidente (0 token routing) ───────────────────
  if (tier1.intent === 'rag_question') {
    const ragResult = await runRag({
      question: cleanText,
      history,
      domain,
      tierOverride: tierOverride === 'auto' ? null : tierOverride,
      bypassCache,
    });
    return {
      tier: 1,
      intent: 'rag_question',
      domain: ragResult.domain || domain,
      aiCalls: ragResult.cacheHit ? 0 : 1,
      ragResult,
      answer: ragResult.answer,
      sources: ragResult.sources || [],
      suggestedRule: ragResult.suggestedRule || null,
      summary: '',
      appliedSummaries: [],
      undoSteps: [],
      collectionUndoTokens: [],
      createdCollectionItems: [],
      pendingConfirmations: [],
      proposedRules: ragResult.suggestedRule ? [ragResult.suggestedRule] : [],
      emergentProposals: [],
    };
  }

  // ── LIVELLO 1: Lookup-First deterministico verso raccolte (0 token) ──────
  if (tier1.intent === 'collection_lookup_candidate') {
    const lookupHit = await tryTier1CollectionLookup(cleanText, logDate);
    if (lookupHit) {
      return {
        tier: 1,
        intent: 'collection_log',
        domain: lookupHit.collection.domain || domain,
        aiCalls: 0,
        ragResult: null,
        answer: '',
        sources: [],
        suggestedRule: null,
        summary: `Salvato in ${lookupHit.collection.name} (0€): ${lookupHit.result.summary}`,
        appliedSummaries: [`${lookupHit.collection.name}: ${lookupHit.result.summary}`],
        undoSteps: [],
        collectionUndoTokens: lookupHit.result.undoTokens || [],
        createdCollectionItems: [],
        pendingConfirmations: [],
        proposedRules: [],
        emergentProposals: [],
      };
    }
  }

  // ── LIVELLO 2: Classificatore Multi-Intento AI (`tier: fast`) ────────────
  const callAi = aiGenerateFn || aiGenerate;
  if (!aiGenerateFn && !isAiConfigured()) {
    throw new GeminiError('not_configured', 'L\'IA non è configurata: apri Impostazioni → Verifica IA.');
  }

  const collections = listCollections();
  const { system, userText } = buildTier2ClassifierPrompt({
    text: cleanText,
    collections,
    today: logDate,
  });
  const routingConfig = store.getSettings()?.ai_routing || null;
  const route = routeAiRequest({
    task: 'classify',
    question: cleanText,
    manualTier: 'fast',
    routingConfig,
  });

  const clsRes = await callAi({
    system,
    parts: [{ text: userText }],
    temperature: 0.05,
    maxTokens: 900,
    json: true,
    tier: route.tier,
    providerOrder: route.providerOrder,
    modelOverrides: route.modelOverrides,
    skipEdgeTrace: true,
  });

  const plan = normalizeTier2Plan(clsRes?.data, cleanText);
  const resolvedDomain = detectDomain(cleanText, getEntityDomainContext(plan.detected_domain));

  // Se il classificatore non ha restituito azioni esplicite, ripiega in sicurezza su domanda RAG
  const actions = plan.actions.length > 0
    ? plan.actions
    : [{ type: 'rag_question', question: cleanText, domain: resolvedDomain }];

  let totalAiCalls = 1;
  const appliedSummaries = [];
  const undoSteps = [];
  const collectionUndoTokens = [];
  const createdCollectionItems = [];
  const pendingConfirmations = [];
  const proposedRules = [];
  const emergentProposals = [];
  let ragResult = null;
  let savedKnowledgeNote = false;

  for (const action of actions) {
    if (action.type === 'structured_capture') {
      let extracted = normalizeInlineCaptureAction(action, logDate);
      if (!extracted) {
        const runExtract = processAiPromptFn || processAiPrompt;
        extracted = await runExtract({
          prompt: action.text || cleanText,
          activeModule,
          domain: resolvedDomain,
        });
        totalAiCalls += extracted.aiCalls || 1;
      }
      const applied = applyAiResultToStore(extracted);
      const desc = summarizeCapture(applied);
      if (desc) appliedSummaries.push(desc);
      if (Array.isArray(applied.undo)) undoSteps.push(...applied.undo);
      for (const client of extracted.clients_to_create || []) {
        pendingConfirmations.push({
          kind: 'new_client',
          title: `Nuovo cliente: ${client.company_name || 'Cliente'}`,
          data: client,
        });
      }
      continue;
    }

    if (action.type === 'collection_log') {
      const colNameHint = String(action.collection_name || '').trim().toLowerCase();
      const targetCol = (action.collection_id && getCollection(action.collection_id))
        || (colNameHint && collections.find(c => String(c.name || '').toLowerCase() === colNameHint || String(c.slug || '').toLowerCase() === colNameHint))
        || collections.find(c => cleanText.toLowerCase().includes(String(c.name || '').toLowerCase()))
        || null;

      if (!targetCol) {
        // Nessuna raccolta trovata → salva come nota libera nell'Archivio così è subito ricercabile
        const mem = await saveLooseKnowledgeNote({
          title: cleanText.slice(0, 60),
          content: cleanText,
          domain: resolvedDomain,
          tags: [resolvedDomain],
          source,
        });
        undoSteps.push({ collection: 'brain_memories', id: mem.id, before: null });
        appliedSummaries.push(`Appunto salvato in Archivio: "${mem.title}"`);
        savedKnowledgeNote = true;
        continue;
      }

      if (action.mode === 'add_item' && action.item?.title) {
        const created = await createCollectionItem(targetCol.id, {
          title: action.item.title,
          data: action.item.data || {},
          tags: action.item.tags || [],
        });
        createdCollectionItems.push({ collectionId: targetCol.id, itemId: created.id });
        appliedSummaries.push(`Aggiunto in ${targetCol.name}: "${created.title}"`);
      } else {
        const res = await resolveCollectionInput({
          collectionId: targetCol.id,
          rawText: action.raw_text || cleanText,
          logDate,
          aiGenerateFn,
        });
        totalAiCalls += res.aiCalls || 0;
        if (res.status === 'saved') {
          appliedSummaries.push(`${targetCol.name}: ${res.summary}`);
          collectionUndoTokens.push(...(res.undoTokens || []));
        } else {
          pendingConfirmations.push({
            kind: 'collection_log',
            title: `${targetCol.name}: conferma stima IA`,
            draft: res,
          });
        }
      }
      continue;
    }

    if (action.type === 'knowledge_note') {
      const noteDomain = CANONICAL_DOMAINS[action.domain] ? action.domain : resolvedDomain;
      const mem = await saveLooseKnowledgeNote({
        title: action.title,
        content: action.content,
        domain: noteDomain,
        tags: action.tags,
        source,
      });
      undoSteps.push({ collection: 'brain_memories', id: mem.id, before: null });
      appliedSummaries.push(`Salvato in Archivio: "${mem.title}"`);
      savedKnowledgeNote = true;
      continue;
    }

    if (action.type === 'profile_or_rule_update') {
      // MAI salvata in silenzio: sempre proposta esplicita per conferma 1-click o Waiting
      if (action.fact_value) {
        proposedRules.push({
          target: action.target || 'rule',
          subject: action.subject || 'Io',
          fact_key: action.fact_key || (action.target === 'identity' ? 'identita_profilo' : 'regola_personale'),
          fact_value: action.fact_value,
          category: action.category || 'rule',
        });
      }
      continue;
    }

    if (action.type === 'rag_question') {
      const qDom = action.domain && CANONICAL_DOMAINS[action.domain] ? action.domain : resolvedDomain;
      ragResult = await runRag({
        question: action.question || cleanText,
        history,
        domain: qDom,
        tierOverride: tierOverride === 'auto' ? null : tierOverride,
        bypassCache,
      });
      totalAiCalls += ragResult.cacheHit ? 0 : 1;
      if (ragResult.suggestedRule) {
        proposedRules.push({ target: 'rule', ...ragResult.suggestedRule });
      }
    }
  }

  // Controllo leggero delle Raccolte Emergenti dopo un nuovo salvataggio in Archivio
  if (savedKnowledgeNote && runDiscovery) {
    try {
      const disc = await discoverEmergentCollections({
        aiGenerateFn,
        fallbackToHeuristic: true,
        source,
      });
      if (disc.waitingItems.length > 0) {
        emergentProposals.push(...disc.waitingItems);
      }
    } catch {
      /* discovery non bloccante */
    }
  }

  const intent = actions.length > 1 ? 'multi_intent' : actions[0].type;

  return {
    tier: 2,
    intent,
    actions,
    domain: ragResult?.domain || resolvedDomain,
    aiCalls: totalAiCalls,
    ragResult,
    answer: ragResult?.answer || '',
    sources: ragResult?.sources || [],
    suggestedRule: proposedRules[0] || null,
    summary: appliedSummaries.join(' · '),
    appliedSummaries,
    undoSteps,
    collectionUndoTokens,
    createdCollectionItems,
    pendingConfirmations,
    proposedRules,
    emergentProposals,
  };
}

/** Salva subito un appunto libero in `brain_memories` (Archivio) rendendolo immediatamente ricercabile dal RAG. */
async function saveLooseKnowledgeNote({ title, content, domain = 'personal', tags = [], source = 'app' }) {
  const cleanTitle = String(title || '').trim() || String(content || '').slice(0, 60).trim() || 'Appunto';
  const cleanContent = String(content || '').trim();
  let embedding = computeLocalEmbedding(`${cleanTitle}\n${cleanContent}`);
  let embedding_source = 'local';

  if (isAiConfigured()) {
    try {
      const emb = await generateEmbeddingDetailed(`${cleanTitle}\n${cleanContent}`);
      if (Array.isArray(emb?.values)) {
        embedding = emb.values;
        embedding_source = emb.source || 'openai';
      }
    } catch {
      /* fallback al vettore locale deterministico */
    }
  }

  return store.create('brain_memories', {
    title: cleanTitle.slice(0, 180),
    content: cleanContent,
    summary: cleanContent.slice(0, 200),
    domain: CANONICAL_DOMAINS[domain] ? domain : 'personal',
    source_type: source === 'telegram' ? 'telegram' : 'manual',
    tags: Array.isArray(tags) ? [...new Set(tags.filter(Boolean))] : [],
    embedding,
    embedding_source,
  });
}

/** Annulla tutte le scritture dirette eseguite da `processUnifiedEntry`. */
export async function undoUnifiedEntry(result) {
  if (!result) return 0;
  let undone = 0;
  if (Array.isArray(result.undoSteps) && result.undoSteps.length > 0) {
    undone += undoAiResult(result.undoSteps);
  }
  if (Array.isArray(result.collectionUndoTokens) && result.collectionUndoTokens.length > 0) {
    undone += await undoCollectionLogActions(result.collectionUndoTokens);
  }
  for (const ref of result.createdCollectionItems || []) {
    await deleteCollectionItem(ref.collectionId, ref.itemId);
    undone++;
  }
  return undone;
}

/** Conferma esplicita di una proposta regola o aggiornamento identità (MAI automatica). */
export function commitProposedRule(proposal) {
  if (!proposal || !proposal.fact_value) {
    throw new Error('Proposta regola non valida.');
  }
  if (proposal.target === 'identity') {
    const profile = getAssistantProfile();
    const cur = String(profile.identity_context || '').trim();
    const nextIdentity = cur ? `${cur}\n${proposal.fact_value}` : proposal.fact_value;
    saveAssistantProfile({ ...profile, identity_context: nextIdentity }, { note: 'Aggiornamento identità confermato da chat' });
    return { kind: 'identity', identity_context: nextIdentity };
  }
  return saveRuleFromChat({
    subject: proposal.subject || 'Io',
    fact_key: proposal.fact_key || 'regola_personale',
    fact_value: proposal.fact_value,
    category: proposal.category || 'rule',
  });
}

/** Sposta una proposta di regola/profilo in `Waiting` per approvarla più tardi. */
export function sendProposedRuleToWaiting(proposal, { source = 'app' } = {}) {
  if (!proposal?.fact_value) throw new Error('Proposta regola non valida.');
  const target = proposal.target === 'identity' ? 'identity' : 'rule';
  return createWaitingItem({
    kind: 'rule_suggestion',
    title: target === 'identity'
      ? 'Aggiornamento identità proposto'
      : `Nuova regola proposta: ${proposal.fact_key || 'preferenza'}`,
    summary: `[${proposal.subject || 'Io'}] ${proposal.fact_value}`,
    source,
    payload: {
      rule: {
        target,
        subject: proposal.subject || 'Io',
        fact_key: proposal.fact_key || (target === 'identity' ? 'identita_profilo' : 'regola_personale'),
        fact_value: proposal.fact_value,
        category: proposal.category || 'rule',
      },
    },
  });
}

/** Conferma e applica una `pendingConfirmation` emessa da `processUnifiedEntry` (`collection_log` | `new_client` | `structured_capture`). */
export async function confirmPendingConfirmation(pc, { saveNewItems = true } = {}) {
  if (!pc || typeof pc !== 'object') throw new Error('Conferma non valida.');
  if (pc.kind === 'collection_log' && pc.draft) {
    return commitResolvedCollectionDraft(pc.draft, { saveNewItems });
  }
  if (pc.kind === 'new_client' && pc.data) {
    const c = pc.data;
    const contact = c.contact_person || `${c.first_name || ''} ${c.last_name || ''}`.trim();
    return store.create('clients', {
      type: c.type || 'company',
      company_name: c.company_name || 'Nuovo Cliente',
      contact_person: contact,
      email: c.email || '',
      phone: c.phone || '',
      stack: c.stack || '',
      notes: c.notes || '',
    });
  }
  if (pc.kind === 'structured_capture' && pc.aiResult) {
    return applyAiResultToStore(pc.aiResult);
  }
  throw new Error(`Tipo di conferma non supportato: "${pc.kind || 'sconosciuto'}".`);
}

/** Sposta una `pendingConfirmation` nella coda persistente `Waiting` senza mai perderla. */
export function sendPendingConfirmationToWaiting(pc, { source = 'app' } = {}) {
  if (!pc || typeof pc !== 'object') throw new Error('Proposta non valida.');
  if (pc.kind === 'collection_log' && pc.draft) {
    return enqueueCollectionDraftToWaiting(pc.draft, { source });
  }
  if (pc.kind === 'new_client' && pc.data) {
    const companyName = pc.data.company_name || 'Nuovo Cliente';
    return createWaitingItem({
      kind: 'batch_extraction',
      title: pc.title || `Nuovo cliente: ${companyName}`,
      summary: `Creazione cliente "${companyName}" da confermare`,
      source,
      payload: {
        extraction: {
          summary: `Nuovo cliente: ${companyName}`,
          clients_to_create: [pc.data],
          todos: [],
          appointments: [],
          finance_transactions: [],
          trading_items: [],
          body_log: null,
        },
        includeClients: true,
      },
    });
  }
  if (pc.kind === 'structured_capture' && pc.aiResult) {
    return enqueueBatchResultToWaiting(pc.aiResult, { source, markNotes: false });
  }
  throw new Error(`Tipo di proposta non supportato per Waiting: "${pc.kind || 'sconosciuto'}".`);
}
