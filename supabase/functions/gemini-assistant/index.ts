// supabase/functions/gemini-assistant/index.ts
// Proxy autenticato verso l'IA: le chiavi restano sul server (secret OPENAI_API_KEY, GEMINI_API_KEY, ANTHROPIC_API_KEY)
// e solo un utente autenticato su Supabase può usarle (verify_jwt + verifica esplicita `auth.getUser()`).
// Legge la configurazione `ai_routing` salvata dall'utente in `public.settings` (con RLS) e registra i trace in `public.ai_traces`.
//
// Azioni (POST JSON):
//   { action: "generate", system?, parts, temperature?, json?, tier?, providerOrder?, modelOverrides?, skipEdgeTrace? }
//   { action: "embed", text | texts: [...] }
//   { action: "diagnose" }

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { embed, diagnose } from "./gemini-core.js";
import {
  generateStructured,
  resolveAnthropicModel,
  listAnthropicAvailableModels,
  anthropicGenerate,
  resolveOpenAIModel,
  listOpenAIAvailableModels,
  openaiGenerate,
  openaiEmbed,
  OPENAI_EMBED_MODEL,
  verifyEdgeBearerAuth,
} from "./ai-providers.js";
import { routeAiRequest, normalizeRoutingConfig } from "./ai-router.js";
import { recordTrace, estimateCostEur, hashPrompt } from "./ai-trace.js";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function loadUserRouting(authClient: any): Promise<any> {
  try {
    const { data, error } = await authClient.from("settings").select("*").order("updated_at", { ascending: false }).limit(1);
    if (error || !data?.[0]) return normalizeRoutingConfig(null);
    const row = data[0];
    const extra = row.extra && typeof row.extra === "object" ? row.extra : {};
    return normalizeRoutingConfig(row.ai_routing || extra.ai_routing || null);
  } catch {
    return normalizeRoutingConfig(null);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const authorization = req.headers.get("Authorization") || "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";

  // Verifica esplicita dell'header Authorization e dell'utente autenticato tramite Supabase Auth
  const authCheck = await verifyEdgeBearerAuth({
    authorization,
    supabaseUrl,
    supabaseAnonKey,
    createClientFn: createClient,
  });
  if (!authCheck.ok) {
    return json({ ok: false, error: authCheck.error });
  }

  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const openaiKey = Deno.env.get("OPENAI_API_KEY") || "";
  const geminiKey = Deno.env.get("GEMINI_API_KEY") || "";
  const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY") || "";
  if (!openaiKey && !geminiKey && !anthropicKey) {
    return json({ ok: false, error: { code: "no_api_key", message: "Nessuna chiave IA configurata sul server (servono OPENAI_API_KEY, GEMINI_API_KEY o ANTHROPIC_API_KEY)." } });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: { code: "bad_request", message: "Richiesta non valida." } });
  }

  const env = {
    GEMINI_MODEL: Deno.env.get("GEMINI_MODEL") || "",
    GEMINI_EMBEDDING_MODEL: Deno.env.get("GEMINI_EMBEDDING_MODEL") || "",
    ANTHROPIC_MODEL: Deno.env.get("ANTHROPIC_MODEL") || "",
    OPENAI_MODEL: Deno.env.get("OPENAI_MODEL") || "",
    OPENAI_TRANSCRIBE_MODEL: Deno.env.get("OPENAI_TRANSCRIBE_MODEL") || "",
    OPENAI_EMBED_MODEL: Deno.env.get("OPENAI_EMBED_MODEL") || "",
  };

  try {
    if (body.action === "generate") {
      const startedAt = Date.now();
      const parts = Array.isArray(body.parts) ? body.parts : [{ text: String(body.prompt || "") }];
      const system = String(body.system || "").slice(0, 120000);
      const userText = parts.map((p: any) => p?.text || "").filter(Boolean).join("\n").slice(0, 4000);
      const userRouting = await loadUserRouting(authClient);
      const route = routeAiRequest({
        task: typeof body.task === "string" ? body.task : "inspector",
        question: userText,
        manualTier: typeof body.tier === "string" ? body.tier : null,
        routingConfig: userRouting,
      });

      const effectiveProviderOrder = Array.isArray(body.providerOrder) && body.providerOrder.length > 0
        ? body.providerOrder
        : route.providerOrder;
      const effectiveModelOverrides = body.modelOverrides && typeof body.modelOverrides === "object"
        ? { ...route.modelOverrides, ...body.modelOverrides }
        : route.modelOverrides;

      try {
        const res = await generateStructured({
          openaiKey,
          geminiKey,
          anthropicKey,
          env,
          fetchFn: fetch,
          system,
          parts,
          maxTokens: Math.min(Math.max(Number(body.maxTokens) || 2048, 256), 8000),
          budgetMs: Number(body.budgetMs) > 0 ? Math.min(Number(body.budgetMs), 60000) : null,
          temperature: typeof body.temperature === "number" ? body.temperature : 0.1,
          json: body.json !== false,
          tier: route.tier,
          providerOrder: effectiveProviderOrder,
          modelOverrides: effectiveModelOverrides,
        });

        let traceId: string | null = null;
        if (!body.skipEdgeTrace) {
          const traced = await recordTrace({
            source: typeof body.traceSource === "string" ? body.traceSource : "inspector",
            router_tier: route.tier,
            router_reason: route.reason,
            provider: res.provider,
            model: res.model,
            fallback_reason: res.fallbackReason,
            user_input: userText,
            system_prompt: system,
            prompt_hash: hashPrompt(system),
            raw_output: res.data,
            usage: res.usage ?? null,
            estimated_cost_eur: estimateCostEur({
              provider: res.provider,
              model: res.model,
              inputTokens: res.usage?.inputTokens ?? null,
              outputTokens: res.usage?.outputTokens ?? null,
            }),
            latency_ms: res.ms,
            breakdown_ms: { llm: res.ms },
            status: "ok",
          }, { client: authClient, userId: authCheck.user.id });
          traceId = traced.traceId;
        }

        return json({
          ok: true,
          data: res.data,
          model: res.model,
          provider: res.provider,
          usage: res.usage ?? null,
          ms: res.ms,
          fallbackReason: res.fallbackReason,
          routerTier: route.tier,
          routerReason: route.reason,
          traceId,
        });
      } catch (genErr: any) {
        if (!body.skipEdgeTrace) {
          await recordTrace({
            source: typeof body.traceSource === "string" ? body.traceSource : "inspector",
            router_tier: route.tier,
            router_reason: route.reason,
            user_input: userText,
            system_prompt: system,
            prompt_hash: hashPrompt(system),
            latency_ms: Date.now() - startedAt,
            status: "error",
            error_code: genErr?.code || "unavailable",
            error_message: genErr?.message || String(genErr),
          }, { client: authClient, userId: authCheck.user.id });
        }
        throw genErr;
      }
    }

    if (body.action === "embed") {
      const texts: string[] = Array.isArray(body.texts) ? body.texts.slice(0, 96).map((t: unknown) => String(t || "")) : [String(body.text || "")];
      if (openaiKey) {
        const { vectors, model, tokens } = await openaiEmbed({ apiKey: openaiKey, env, fetchFn: fetch, texts });
        return json({ ok: true, values: vectors[0], vectors, model, source: "openai", tokens });
      }
      if (!geminiKey) return json({ ok: false, error: { code: "no_api_key", message: "I vettori di ricerca richiedono OPENAI_API_KEY (o, in mancanza, GEMINI_API_KEY)." } });
      const vectors: number[][] = [];
      let model = "";
      for (const t of texts) {
        const r = await embed({ apiKey: geminiKey, env, fetchFn: fetch, text: t.slice(0, 20000) });
        vectors.push(r.values);
        model = r.model;
      }
      return json({ ok: true, values: vectors[0], vectors, model, source: "gemini", tokens: null });
    }

    if (body.action === "diagnose") {
      const diagStart = Date.now();
      const out: Record<string, any> = {};
      if (openaiKey) {
        try {
          const t0 = Date.now();
          const availableModels = await listOpenAIAvailableModels(openaiKey, { fetchFn: fetch, force: true });
          const model = await resolveOpenAIModel(openaiKey, { fetchFn: fetch, env });
          const strongModel = await resolveOpenAIModel(openaiKey, { fetchFn: fetch, env, tier: "strong" });
          const probe = await openaiGenerate({ apiKey: openaiKey, env, fetchFn: fetch, parts: [{ text: 'Rispondi con questo JSON: {"ok":true}' }], timeoutMs: 20000 });
          out.openai = {
            ok: true,
            model,
            strongModel,
            embedModel: env.OPENAI_EMBED_MODEL || OPENAI_EMBED_MODEL,
            probeOk: probe.data?.ok === true,
            usage: probe.usage ?? null,
            availableModels,
            ms: Date.now() - t0,
          };
        } catch (err: any) {
          out.openai = { ok: false, code: err?.code || "unavailable", message: err?.message };
        }
      } else {
        out.openai = { ok: false, code: "no_api_key", message: "OPENAI_API_KEY non configurata." };
      }
      if (geminiKey) {
        try {
          out.gemini = { ok: true, ...(await diagnose({ apiKey: geminiKey, env, fetchFn: fetch })) };
        } catch (err: any) {
          out.gemini = { ok: false, code: err?.code || "unavailable", message: err?.message };
        }
      } else {
        out.gemini = { ok: false, code: "no_api_key", message: "GEMINI_API_KEY non configurata." };
      }
      if (anthropicKey) {
        try {
          const t0 = Date.now();
          const availableModels = await listAnthropicAvailableModels(anthropicKey, { fetchFn: fetch, force: true });
          const model = await resolveAnthropicModel(anthropicKey, { fetchFn: fetch, env });
          const strongModel = await resolveAnthropicModel(anthropicKey, { fetchFn: fetch, env, tier: "strong" });
          const probe = await anthropicGenerate({ apiKey: anthropicKey, env, fetchFn: fetch, parts: [{ text: 'Rispondi con {"ok":true}' }], temperature: 0 });
          out.anthropic = {
            ok: true,
            model,
            strongModel,
            probeOk: probe.data?.ok === true,
            usage: probe.usage ?? null,
            availableModels,
            ms: Date.now() - t0,
          };
        } catch (err: any) {
          out.anthropic = { ok: false, code: err?.code || "unavailable", message: err?.message };
        }
      } else {
        out.anthropic = { ok: false, code: "no_api_key", message: "ANTHROPIC_API_KEY non configurata (riserva assente)." };
      }

      out.embeddingActive = openaiKey && out.openai?.ok
        ? { provider: "openai", model: out.openai.embedModel || OPENAI_EMBED_MODEL }
        : (geminiKey && out.gemini?.ok && out.gemini.embedModel
          ? { provider: "gemini", model: out.gemini.embedModel }
          : null);

      const primaryOk = out.openai?.ok ? "openai" : out.gemini?.ok ? "gemini" : out.anthropic?.ok ? "anthropic" : null;
      await recordTrace({
        source: "diagnose",
        provider: primaryOk,
        model: primaryOk ? (out[primaryOk]?.model || out[primaryOk]?.generateModel || null) : null,
        user_input: "Verifica IA (diagnose)",
        raw_output: { openai: Boolean(out.openai?.ok), gemini: Boolean(out.gemini?.ok), anthropic: Boolean(out.anthropic?.ok) },
        latency_ms: Date.now() - diagStart,
        status: primaryOk ? "ok" : "error",
        error_code: primaryOk ? null : "unavailable",
        error_message: primaryOk ? null : "Nessun provider attivo durante diagnose.",
      }, { client: authClient, userId: authCheck.user.id });

      return json({ ok: true, ...out });
    }

    return json({ ok: false, error: { code: "bad_request", message: "Azione sconosciuta." } });
  } catch (err: any) {
    return json({ ok: false, error: { code: err?.code || "unavailable", message: err?.message || "Errore sconosciuto", details: err?.details || null } });
  }
});
