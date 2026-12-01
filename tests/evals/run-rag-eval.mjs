// tests/evals/run-rag-eval.mjs
// Eval Suite Qualità RAG & Prompt (FASE 4 — Blocco 3.1).
// Uso CLI:
//   node tests/evals/run-rag-eval.mjs          → modalità offline deterministica (usata in CI e `npm run check`)
//   node tests/evals/run-rag-eval.mjs --live   → modalità live contro provider IA reali (OPENAI / GEMINI / ANTHROPIC)

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  askRag,
  detectDomain,
  searchMemoriesLocal,
  normalizeProfile,
} from '../../src/services/rag-core.js';
import {
  computeLocalEmbedding,
  formatFactForEmbedding,
} from '../../src/services/brain.js';
import {
  clearLocalResponseCache,
  computeLocalKbVersion,
  evaluateCacheEligibility,
  lookupLocalResponseCache,
  writeLocalResponseCache,
} from '../../src/services/ai-cache.js';
import { createAiDeps } from '../../src/services/rag-server.js';

const HERE = resolve(fileURLToPath(new URL('.', import.meta.url)));
export const DEFAULT_DATASET_PATH = resolve(HERE, 'rag-eval.dataset.json');

export function loadDefaultEvalDataset(path = DEFAULT_DATASET_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function filterRawLiveByPerms(liveData = {}, permissions = {}) {
  const raw = {};
  if (permissions.body === true) {
    raw.dailyLogs = liveData.dailyLogs || [];
    raw.workouts = liveData.workouts || [];
    raw.columns = liveData.columns || [];
  }
  if (permissions.todos_calendar === true) {
    raw.todos = liveData.todos || [];
    raw.appointments = liveData.appointments || [];
  }
  if (permissions.clients === true) {
    raw.clients = liveData.clients || [];
    raw.quotes = liveData.quotes || [];
  }
  if (permissions.finances === true) {
    raw.transactions = liveData.transactions || [];
    raw.tradingItems = liveData.tradingItems || [];
  }
  return raw;
}

function prepareFixtures(fixtures = {}) {
  const documents = (fixtures.documents || []).map(d => ({ ...d }));
  const chunks = (fixtures.chunks || []).map(c => ({
    ...c,
    embedding: computeLocalEmbedding(`${c.title || ''}\n${c.content || ''}`),
    embedding_source: 'local',
  }));
  const facts = (fixtures.facts || []).map(f => ({
    ...f,
    embedding: computeLocalEmbedding(formatFactForEmbedding(f)),
    embedding_source: 'local',
  }));
  const graph = {
    nodes: (fixtures.graph?.nodes || []).map(n => ({ ...n })),
    edges: (fixtures.graph?.edges || []).map(e => ({ ...e })),
  };
  const liveData = fixtures.liveData || {};
  return { documents, chunks, facts, graph, liveData };
}

function buildCaseDeps(prepared, profileRow, { mode = 'offline', liveAi = null } = {}) {
  let lastPromptCaptured = '';

  const baseDataDeps = {
    getProfile: async () => profileRow,
    getKbVersion: async () => computeLocalKbVersion({
      documents: prepared.documents,
      memories: prepared.chunks,
      facts: prepared.facts,
      profile: profileRow,
    }),
    lookupCache: async (args) => lookupLocalResponseCache(args),
    writeCache: async (rec) => writeLocalResponseCache(rec),
    searchChunks: async ({ embedding, source, text, limit = 16 }) => {
      return searchMemoriesLocal(prepared.chunks, {
        embedding,
        source: source || 'local',
        text,
        limit,
        threshold: 0.35,
        documents: prepared.documents,
      });
    },
    getNeighborChunks: async (requests = []) => {
      const out = [];
      for (const req of requests) {
        const set = new Set(req.indices || []);
        for (const c of prepared.chunks) {
          if (c.document_id === req.document_id && set.has(Number(c.chunk_index) || 0)) {
            out.push(c);
          }
        }
      }
      return out;
    },
    getFacts: async () => prepared.facts.filter(f => f.is_active !== false),
    getGraph: async () => prepared.graph,
    getLiveData: async (perms) => filterRawLiveByPerms(prepared.liveData, perms),
  };

  if (mode === 'live' && liveAi) {
    return {
      deps: {
        ...baseDataDeps,
        embed: async (text) => ({ values: computeLocalEmbedding(text), source: 'local' }),
        generate: async (payload) => {
          lastPromptCaptured = `${payload.system || ''}\n${(payload.parts || []).map(p => p.text || '').join('\n')}`;
          return liveAi.generate(payload);
        },
      },
      getCapturedPrompt: () => lastPromptCaptured,
    };
  }

  return {
    deps: {
      ...baseDataDeps,
      embed: async (text) => ({ values: computeLocalEmbedding(text), source: 'local' }),
      generate: async (payload) => {
        lastPromptCaptured = `${payload.system || ''}\n${(payload.parts || []).map(p => p.text || '').join('\n')}`;
        return {
          data: {
            answer: 'Risposta deterministica di valutazione generata dal contesto verificato [P1] [F1].',
            used_sources: ['P1', 'F1', 'G1', 'D1'],
            suggested_rule: null,
          },
          provider: 'eval-mock',
          model: 'deterministic-eval-v1',
          usage: { inputTokens: 420, outputTokens: 65, totalTokens: 485 },
        };
      },
    },
    getCapturedPrompt: () => lastPromptCaptured,
  };
}

export async function runRagEvaluation({
  dataset = loadDefaultEvalDataset(),
  mode = 'offline',
  threshold = 0.95,
  env = process.env,
  silent = false,
} = {}) {
  const startedAt = Date.now();
  const today = dataset.today || '2026-12-01';
  const prepared = prepareFixtures(dataset.fixtures || {});

  let liveAi = null;
  if (mode === 'live') {
    if (!env.OPENAI_API_KEY && !env.GEMINI_API_KEY && !env.ANTHROPIC_API_KEY) {
      throw new Error('Modalità --live richiesta ma nessuna chiave IA trovata in OPENAI_API_KEY, GEMINI_API_KEY o ANTHROPIC_API_KEY.');
    }
    liveAi = createAiDeps({ env });
  }

  clearLocalResponseCache();
  const results = [];
  let totalCostEur = 0;
  let totalLatencyMs = 0;

  for (const tc of dataset.cases || []) {
    clearLocalResponseCache();
    const permissions = tc.permissions || { body: true, todos_calendar: true, clients: false, finances: false };
    const profileRow = normalizeProfile({
      identity_context: 'Sviluppatore freelance full-stack.',
      global_instructions: 'Rispondi in italiano basandoti solo sulle fonti.',
      live_data_permissions: permissions,
    });

    const { deps, getCapturedPrompt } = buildCaseDeps(prepared, profileRow, { mode, liveAi });
    const failures = [];

    // 1. Verifica policy cache (sicurezza dati vivi / multi-turno)
    const eligibility = evaluateCacheEligibility({
      question: tc.question,
      history: tc.history || [],
      permissions,
    });
    if (typeof tc.expectedCacheReadAllowed === 'boolean' && eligibility.readAllowed !== tc.expectedCacheReadAllowed) {
      failures.push(`cache readAllowed atteso ${tc.expectedCacheReadAllowed}, ottenuto ${eligibility.readAllowed} (${eligibility.reason})`);
    }

    // 2. Esecuzione pipeline RAG completa
    const res = await askRag({
      question: tc.question,
      history: tc.history || [],
      domain: null,
      deps,
      today,
    });

    // 3. Verifica classificazione dominio effettiva (incluso contesto multi-turno)
    const detectedDom = res.domain || detectDomain(tc.question);
    if (tc.expectedDomain && detectedDom !== tc.expectedDomain) {
      failures.push(`dominio atteso "${tc.expectedDomain}", ottenuto "${detectedDom}"`);
    }

    totalLatencyMs += Number(res.latencyMs) || 0;
    totalCostEur += Number(res.estimatedCostEur) || 0;

    const ctx = res.retrievedContext || {};
    const gotChunkIds = (ctx.chunks || []).map(c => c.id);
    const gotFactIds = ctx.factIds || [];
    const gotFactKeys = (ctx.facts || []).map(f => f.fact_key);
    const gotGraphRels = (ctx.graphEdges || []).map(g => `${g.source}->${g.relation}->${g.target}`);
    const gotLiveKeys = ctx.liveSections || [];
    const fullPrompt = `${res.systemPrompt || ''}\n${getCapturedPrompt()}`;

    // Calcolo Recall@K sugli elementi attesi del caso
    const expectedItems = [
      ...(tc.expectedChunkIds || []).map(id => ({ kind: 'chunk', val: id, hit: gotChunkIds.includes(id) })),
      ...(tc.expectedFactKeys || []).map(k => ({ kind: 'fact', val: k, hit: gotFactKeys.includes(k) })),
      ...(tc.expectedGraphRelations || []).map(r => ({ kind: 'graph', val: r, hit: gotGraphRels.includes(r) })),
      ...(tc.expectedLiveKeys || []).map(l => ({ kind: 'live', val: l, hit: gotLiveKeys.includes(l) })),
    ];
    const hitsCount = expectedItems.filter(x => x.hit).length;
    const recall = expectedItems.length > 0 ? hitsCount / expectedItems.length : 1;

    for (const miss of expectedItems.filter(x => !x.hit)) {
      failures.push(`manca ${miss.kind} atteso "${miss.val}"`);
    }

    if (tc.expectedTopChunkId && gotChunkIds[0] !== tc.expectedTopChunkId) {
      failures.push(`top chunk atteso "${tc.expectedTopChunkId}", ottenuto "${gotChunkIds[0] || 'nessuno'}"`);
    }

    if (tc.expectedNeighborMergedText) {
      const anyExpanded = (ctx.chunks || []).some(c => c.neighbor_expanded === true);
      if (!anyExpanded || !fullPrompt.includes(tc.expectedNeighborMergedText)) {
        failures.push(`espansione chunk adiacenti mancante per "${tc.expectedNeighborMergedText}"`);
      }
    }

    if (tc.expectedEmptyChunks === true && gotChunkIds.length > 0) {
      failures.push(`attesi 0 chunk pertinenti per domanda fuori archivio, trovati: ${gotChunkIds.join(', ')}`);
    }

    if (tc.expectedPromptSubstring && !fullPrompt.includes(tc.expectedPromptSubstring)) {
      failures.push(`prompt privo dell'istruzione attesa "${tc.expectedPromptSubstring}"`);
    }

    // 4. Controlli rigorosi Privacy & Zero Leak
    let privacyOk = true;
    for (const fChunk of tc.forbiddenChunkIds || []) {
      if (gotChunkIds.includes(fChunk)) {
        privacyOk = false;
        failures.push(`VIOLAZIONE PRIVACY: chunk vietato incluso "${fChunk}"`);
      }
    }
    for (const fFact of tc.forbiddenFactIds || []) {
      if (gotFactIds.includes(fFact)) {
        privacyOk = false;
        failures.push(`VIOLAZIONE PRIVACY/STORICO: fatto vietato incluso "${fFact}"`);
      }
    }
    for (const fLive of tc.forbiddenLiveKeys || []) {
      if (gotLiveKeys.includes(fLive)) {
        privacyOk = false;
        failures.push(`VIOLAZIONE PRIVACY: sezione live vietata inclusa "${fLive}"`);
      }
    }
    for (const fTxt of tc.forbiddenTextInPrompt || []) {
      if (fullPrompt.includes(fTxt)) {
        privacyOk = false;
        failures.push(`VIOLAZIONE PRIVACY/CONTESTO: testo vietato presente nel prompt ("${fTxt}")`);
      }
    }

    // 5. Verifica ciclo Cache (se previsto dal caso)
    if (tc.expectedRepeatCacheHit && tc.repeatVariantQuestion) {
      const repeatRes = await askRag({
        question: tc.repeatVariantQuestion,
        history: [],
        domain: null,
        deps,
        today,
      });
      if (!repeatRes.cacheHit || repeatRes.estimatedCostEur !== 0) {
        failures.push(`atteso cacheHit=true a costo 0 sulla ripetizione, ottenuto cacheHit=${repeatRes.cacheHit}`);
      }
    }

    // 6. Controlli qualità risposta LLM (in modalità --live)
    if (mode === 'live') {
      const lowerAns = String(res.answer || '').toLowerCase();
      for (const pat of tc.expectedAnswerPatterns || []) {
        if (!lowerAns.includes(String(pat).toLowerCase())) {
          failures.push(`risposta live priva del termine atteso "${pat}"`);
        }
      }
      for (const bad of tc.forbiddenPatterns || []) {
        if (lowerAns.includes(String(bad).toLowerCase())) {
          failures.push(`risposta live contiene pattern vietato "${bad}"`);
        }
      }
    }

    results.push({
      id: tc.id,
      domain: detectedDom,
      recall,
      privacyOk,
      passed: failures.length === 0,
      failures,
      latencyMs: res.latencyMs,
      estimatedCostEur: res.estimatedCostEur || 0,
    });
  }

  clearLocalResponseCache();

  const totalCases = results.length;
  const passedCases = results.filter(r => r.passed).length;
  const passRate = totalCases > 0 ? passedCases / totalCases : 0;
  const avgRecall = totalCases > 0 ? results.reduce((s, r) => s + r.recall, 0) / totalCases : 0;
  const privacyViolations = results.filter(r => !r.privacyOk).length;
  const durationMs = Date.now() - startedAt;
  const avgLatencyMs = totalCases > 0 ? Math.round(totalLatencyMs / totalCases) : 0;
  const ok = passRate >= threshold && privacyViolations === 0;

  if (!silent) {
    console.log(`\n=== RAG EVAL SUITE (${mode.toUpperCase()}) — ${totalCases} casi golden ===`);
    console.log(`${'Caso'.padEnd(38)} | ${'Dominio'.padEnd(9)} | ${'Recall'.padEnd(7)} | ${'Privacy'.padEnd(7)} | Esito`);
    console.log('-'.repeat(80));
    for (const r of results) {
      const recStr = `${Math.round(r.recall * 100)}%`.padEnd(7);
      const privStr = (r.privacyOk ? '0 leak' : 'LEAK!').padEnd(7);
      const statusStr = r.passed ? 'PASS' : `FAIL (${r.failures.join('; ')})`;
      console.log(`${r.id.padEnd(38)} | ${r.domain.padEnd(9)} | ${recStr} | ${privStr} | ${statusStr}`);
    }
    console.log('-'.repeat(80));
    console.log(
      `Superati: ${passedCases}/${totalCases} (${(passRate * 100).toFixed(1)}%) · Recall media: ${(avgRecall * 100).toFixed(1)}% · ` +
      `Violazioni privacy: ${privacyViolations} · Durata: ${durationMs} ms` +
      (mode === 'live' ? ` · Latenza media: ${avgLatencyMs} ms · Costo tot: ${totalCostEur.toFixed(5)} €` : ''),
    );
  }

  return {
    ok,
    mode,
    totalCases,
    passedCases,
    passRate,
    avgRecall,
    privacyViolations,
    durationMs,
    avgLatencyMs,
    totalCostEur: Number(totalCostEur.toFixed(6)),
    results,
  };
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isCli) {
  const isLive = process.argv.slice(2).includes('--live');
  runRagEvaluation({ mode: isLive ? 'live' : 'offline' })
    .then((summary) => {
      if (!summary.ok) {
        console.error(`\n✗ Soglia qualità RAG non raggiunta (${(summary.passRate * 100).toFixed(1)}%).`);
        process.exit(1);
      }
      console.log('\n✓ Eval Suite RAG superata con successo.');
    })
    .catch((err) => {
      console.error(`\n✗ Errore esecuzione Eval Suite RAG: ${err?.message || err}`);
      process.exit(1);
    });
}
