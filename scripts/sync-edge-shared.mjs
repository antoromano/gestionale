// scripts/sync-edge-shared.mjs
// Le Edge Function non possono importare da `src/`: le copie condivise si generano da qui (fonte unica = `src/`).
// Uso:
//   node scripts/sync-edge-shared.mjs          → aggiorna tutte le copie condivise nelle Edge Functions
//   node scripts/sync-edge-shared.mjs --check  → verifica zero deriva (esce con codice != 0 se un file differisce o manca)

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

export const COPIES = [
  ['src/utils/body-parser.js', 'supabase/functions/telegram-webhook/body-parser.js'],
  ['src/services/gemini-core.js', 'supabase/functions/telegram-webhook/gemini-core.js'],
  ['src/services/gemini-core.js', 'supabase/functions/gemini-assistant/gemini-core.js'],
  ['src/services/ai-providers.js', 'supabase/functions/telegram-webhook/ai-providers.js'],
  ['src/services/ai-providers.js', 'supabase/functions/gemini-assistant/ai-providers.js'],
  ['src/services/ai-router.js', 'supabase/functions/gemini-assistant/ai-router.js'],
  ['src/services/ai-trace.js', 'supabase/functions/gemini-assistant/ai-trace.js'],
  ['src/services/ai-cache.js', 'supabase/functions/gemini-assistant/ai-cache.js'],
  // Chat personale ("Chiedi a te stesso"): stesso motore per l'app e per il comando /ask di Telegram
  ['src/services/rag-core.js', 'supabase/functions/personal-rag-chat/rag-core.js'],
  ['src/services/rag-server.js', 'supabase/functions/personal-rag-chat/rag-server.js'],
  ['src/services/ai-providers.js', 'supabase/functions/personal-rag-chat/ai-providers.js'],
  ['src/services/gemini-core.js', 'supabase/functions/personal-rag-chat/gemini-core.js'],
  ['src/services/ai-router.js', 'supabase/functions/personal-rag-chat/ai-router.js'],
  ['src/services/ai-trace.js', 'supabase/functions/personal-rag-chat/ai-trace.js'],
  ['src/services/ai-cache.js', 'supabase/functions/personal-rag-chat/ai-cache.js'],
  ['src/services/rag-core.js', 'supabase/functions/telegram-webhook/rag-core.js'],
  ['src/services/rag-server.js', 'supabase/functions/telegram-webhook/rag-server.js'],
  ['src/services/ai-router.js', 'supabase/functions/telegram-webhook/ai-router.js'],
  ['src/services/ai-trace.js', 'supabase/functions/telegram-webhook/ai-trace.js'],
  ['src/services/ai-cache.js', 'supabase/functions/telegram-webhook/ai-cache.js'],
  ['src/services/unified-entry-core.js', 'supabase/functions/telegram-webhook/unified-entry-core.js'],
];

export const HEADER = (from) => `// COPIA GENERATA da ${from} con scripts/sync-edge-shared.mjs: NON modificare qui.\n`;

export function syncEdgeShared({ rootDir = DEFAULT_ROOT, log = true } = {}) {
  for (const [from, to] of COPIES) {
    const srcPath = resolve(rootDir, from);
    const dstPath = resolve(rootDir, to);
    writeFileSync(dstPath, HEADER(from) + readFileSync(srcPath, 'utf8'));
    if (log) console.log(`${from} → ${to}`);
  }
}

export function checkEdgeShared({ rootDir = DEFAULT_ROOT } = {}) {
  const drifted = [];
  for (const [from, to] of COPIES) {
    const srcPath = resolve(rootDir, from);
    const dstPath = resolve(rootDir, to);
    if (!existsSync(dstPath)) {
      drifted.push(`${to} (file mancante)`);
      continue;
    }
    const expected = HEADER(from) + readFileSync(srcPath, 'utf8');
    const actual = readFileSync(dstPath, 'utf8');
    if (actual !== expected) {
      drifted.push(`${to} (diverso da ${from})`);
    }
  }
  return { ok: drifted.length === 0, drifted };
}

const isCliEntry = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isCliEntry) {
  const isCheck = process.argv.slice(2).includes('--check');
  if (isCheck) {
    const { ok, drifted } = checkEdgeShared();
    if (!ok) {
      console.error('Deriva rilevata nelle copie condivise delle Edge Functions:');
      for (const item of drifted) console.error(`  ✗ ${item}`);
      console.error('Esegui `node scripts/sync-edge-shared.mjs` per riallineare le copie.');
      process.exit(1);
    }
    console.log(`✓ Tutte le ${COPIES.length} copie condivise delle Edge Functions sono allineate.`);
  } else {
    syncEdgeShared();
  }
}
