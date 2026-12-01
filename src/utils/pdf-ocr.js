// src/utils/pdf-ocr.js
// Fallback controllato OCR / Vision per PDF scansionati (FASE 3 — Blocco 2.3).
// Quando un PDF ha meno di `MIN_PDF_TEXT_CHARS` caratteri di testo selezionabile, le sue pagine vengono
// renderizzate come immagini PNG ridimensionate (fino a `MAX_OCR_PAGES` pagine per proteggere memoria e costi)
// e lette pagina per pagina tramite `aiGenerate` Vision (`inline_data: { mime_type: 'image/png', data }`).

import { aiGenerate, isAiConfigured, GeminiError } from '../services/ai-client.js';
import { recordTrace, createTraceTimer, estimateCostEur, hashPrompt } from '../services/ai-trace.js';
import { cloud } from '../services/cloud.js';
import { getSupabase } from '../services/supabase.js';

export const MIN_PDF_TEXT_CHARS = 20;
export const MAX_OCR_PAGES = 12;
export const MAX_OCR_SIDE_PX = 1600;

export const OCR_VISION_SYSTEM_PROMPT =
  'Sei un motore OCR ad alta precisione per documenti personali e professionali italiani. ' +
  'Trascrivi fedelmente tutto il testo visibile nell\'immagine della pagina PDF allegata, mantenendo la struttura logica ' +
  '(titoli, paragrafi, elenchi puntati, tabelle semplici e numeri/importi/date esatti). ' +
  'Non inventare testo illeggibile e non aggiungere commenti esterni. ' +
  'Restituisci SOLO un oggetto JSON: {"text": "testo trascritto della pagina"} (oppure {"text": ""} se la pagina è completamente bianca).';

async function defaultLoadPdfDocument(file) {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const data = await file.arrayBuffer();
  return pdfjs.getDocument({ data }).promise;
}

function defaultCreateCanvas(width, height) {
  if (typeof document === 'undefined') {
    throw new Error('Ambiente privo di supporto Canvas per il rendering delle pagine PDF.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * Analizza un file PDF: estrae il testo selezionabile e rileva se si tratta di una scansione (`text.length < 20`).
 */
export async function inspectPdfFile(file, { loadPdfDocument = defaultLoadPdfDocument } = {}) {
  const doc = await loadPdfDocument(file);
  const numPages = Number(doc?.numPages) || 0;
  const pages = [];

  for (let n = 1; n <= numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    let text = '';
    for (const it of content?.items || []) {
      if (typeof it.str !== 'string') continue;
      text += it.str;
      text += it.hasEOL ? '\n' : (it.str.endsWith(' ') || it.str === '' ? '' : ' ');
    }
    const clean = text.replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();
    if (clean) pages.push(clean);
  }

  const fullText = pages.join('\n\n').trim();
  if (fullText.length >= MIN_PDF_TEXT_CHARS) {
    return {
      isScanned: false,
      text: fullText,
      numPages,
      ocrPages: 0,
      truncated: false,
    };
  }

  const ocrPages = Math.min(numPages, MAX_OCR_PAGES);
  return {
    isScanned: true,
    text: '',
    numPages,
    ocrPages,
    truncated: numPages > MAX_OCR_PAGES,
  };
}

/**
 * Renderizza fino a `maxPages` pagine di un documento PDF in immagini PNG Base64 ridimensionate (`<= maxSidePx`).
 */
export async function renderPdfPagesToPngBase64(
  pdfDoc,
  {
    maxPages = MAX_OCR_PAGES,
    maxSidePx = MAX_OCR_SIDE_PX,
    createCanvas = defaultCreateCanvas,
  } = {},
) {
  const total = Math.min(Number(pdfDoc?.numPages) || 0, maxPages);
  const images = [];

  for (let n = 1; n <= total; n++) {
    const page = await pdfDoc.getPage(n);
    const baseVp = page.getViewport({ scale: 1 });
    const longestSide = Math.max(baseVp.width || 1, baseVp.height || 1);
    const targetScale = Math.min(2.0, Math.max(0.75, maxSidePx / longestSide));
    const viewport = page.getViewport({ scale: targetScale });
    const width = Math.max(1, Math.round(viewport.width));
    const height = Math.max(1, Math.round(viewport.height));
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;
    const dataUrl = canvas.toDataURL('image/png');
    const base64 = String(dataUrl || '').includes(',') ? String(dataUrl).split(',')[1] : String(dataUrl || '');
    if (base64) {
      images.push({ pageNumber: n, mimeType: 'image/png', base64, width, height });
    }
  }
  return images;
}

/**
 * Estrae il testo da un elenco di pagine PNG usando `aiGenerate` Vision pagina per pagina,
 * con errori espliciti in italiano se nessun provider Vision è configurato.
 */
export async function extractTextFromPdfImages(
  pageImages = [],
  {
    title = 'PDF scansionato',
    generateFn = null,
    checkConfiguredFn = isAiConfigured,
    onProgress = null,
  } = {},
) {
  if (!Array.isArray(pageImages) || pageImages.length === 0) {
    throw new Error('Nessuna pagina immagine disponibile nel PDF scansionato.');
  }
  if (!generateFn && !checkConfiguredFn()) {
    throw new GeminiError(
      'not_configured',
      'Nessun provider IA Vision configurato per leggere il PDF scansionato: apri Impostazioni → Verifica IA.',
    );
  }

  const callVision = generateFn || aiGenerate;
  const timer = createTraceTimer();
  const extractedPages = [];
  let totalInTokens = 0;
  let totalOutTokens = 0;
  let lastProvider = null;
  let lastModel = null;

  for (let i = 0; i < pageImages.length; i++) {
    const img = pageImages[i];
    onProgress?.({ page: img.pageNumber || i + 1, index: i + 1, total: pageImages.length });
    const res = await timer.measure('llm', () => callVision({
      system: OCR_VISION_SYSTEM_PROMPT,
      parts: [
        { text: `Documento "${title}" — trascrivi il testo della pagina ${img.pageNumber || i + 1} di ${pageImages.length}.` },
        { inline_data: { mime_type: img.mimeType || 'image/png', data: img.base64 } },
      ],
      temperature: 0,
      json: true,
      maxTokens: 3500,
      tier: 'fast',
      skipEdgeTrace: true,
    }));

    lastProvider = res?.provider || lastProvider;
    lastModel = res?.model || lastModel;
    if (res?.usage?.inputTokens) totalInTokens += res.usage.inputTokens;
    if (res?.usage?.outputTokens) totalOutTokens += res.usage.outputTokens;

    const rawPageText = typeof res?.data === 'object' && res.data !== null
      ? String(res.data.text ?? res.data.content ?? '')
      : String(res?.data || '');
    const cleaned = rawPageText.trim();
    if (cleaned) {
      extractedPages.push(`[Pagina ${img.pageNumber || i + 1}]\n${cleaned}`);
    }
  }

  const finalText = extractedPages.join('\n\n').trim();
  const snap = timer.snapshot();
  const usage = (totalInTokens || totalOutTokens)
    ? { inputTokens: totalInTokens, outputTokens: totalOutTokens, totalTokens: totalInTokens + totalOutTokens }
    : null;

  await recordTrace({
    source: 'ocr_pdf',
    router_tier: 'fast',
    router_reason: `OCR Vision su PDF scansionato (${pageImages.length} pagine)`,
    provider: lastProvider,
    model: lastModel,
    user_input: `OCR PDF "${title}" (${pageImages.length} pagine)`,
    system_prompt: OCR_VISION_SYSTEM_PROMPT,
    prompt_hash: hashPrompt(OCR_VISION_SYSTEM_PROMPT),
    retrieved_context: { pages: pageImages.length, extractedChars: finalText.length },
    raw_output: { pagesExtracted: extractedPages.length, chars: finalText.length },
    usage,
    estimated_cost_eur: estimateCostEur({
      provider: lastProvider,
      model: lastModel,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
    }),
    latency_ms: snap.latencyMs,
    breakdown_ms: snap.breakdownMs,
    status: finalText.length >= MIN_PDF_TEXT_CHARS ? 'ok' : 'error',
    error_message: finalText.length >= MIN_PDF_TEXT_CHARS ? null : 'Nessun testo leggibile estratto dalle pagine scansionate.',
  }, { client: getSupabase(), userId: cloud?.userId || null });

  if (finalText.length < MIN_PDF_TEXT_CHARS) {
    throw new Error(`L'IA Vision non ha individuato testo leggibile in "${title}".`);
  }

  return {
    text: finalText,
    pagesProcessed: pageImages.length,
    provider: lastProvider,
    model: lastModel,
    usage,
  };
}

/**
 * Pipeline completa OCR per un file PDF scansionato: carica il PDF, renderizza le pagine PNG e chiama Vision.
 */
export async function ocrScannedPdfFile(
  file,
  {
    title = '',
    maxPages = MAX_OCR_PAGES,
    maxSidePx = MAX_OCR_SIDE_PX,
    loadPdfDocument = defaultLoadPdfDocument,
    createCanvas = defaultCreateCanvas,
    generateFn = null,
    checkConfiguredFn = isAiConfigured,
    onProgress = null,
  } = {},
) {
  const pdfDoc = await loadPdfDocument(file);
  const pageImages = await renderPdfPagesToPngBase64(pdfDoc, { maxPages, maxSidePx, createCanvas });
  return extractTextFromPdfImages(pageImages, {
    title: title || file?.name?.replace(/\.pdf$/i, '') || 'PDF scansionato',
    generateFn,
    checkConfiguredFn,
    onProgress,
  });
}
