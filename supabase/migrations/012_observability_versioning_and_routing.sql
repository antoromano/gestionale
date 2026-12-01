-- 012_observability_versioning_and_routing.sql
-- FASE 1 & FASE 2:
--   1. Tabella `public.ai_traces` per osservabilità IA (trace, prompt, contesto recuperato, token, costi stimati, latenze, errori e feedback 👍/👎)
--   2. Colonna `identity_context` su `public.brain_assistant_profiles`
--   3. Tabella `public.brain_assistant_profile_versions` per storico snapshot e ripristino del System Prompt
--
-- Idempotente (senza istruzioni distruttive): sicura da rieseguire senza perdita di dati.

-- ---------------------------------------------------------------------------
-- 1. OSSERVABILITÀ IA: public.ai_traces (letta/scritta on-demand, NON in SYNCED_TABLES)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_traces (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trace_id TEXT NOT NULL,
    user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (length(trim(source)) > 0),
    domain TEXT,
    router_tier TEXT CHECK (router_tier IS NULL OR router_tier IN ('fast', 'balanced', 'strong')),
    router_reason TEXT,
    provider TEXT,
    model TEXT,
    fallback_reason TEXT,
    cache_hit BOOLEAN NOT NULL DEFAULT false,
    user_input TEXT,
    system_prompt TEXT,
    prompt_hash TEXT,
    retrieved_context JSONB NOT NULL DEFAULT '{}'::jsonb,
    raw_output TEXT,
    input_tokens INT,
    output_tokens INT,
    estimated_cost_eur NUMERIC(10,6),
    latency_ms INT,
    breakdown_ms JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error')),
    error_code TEXT,
    error_message TEXT,
    user_feedback SMALLINT CHECK (user_feedback IS NULL OR user_feedback IN (-1, 1)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_traces_user_created
    ON public.ai_traces (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_traces_user_status
    ON public.ai_traces (user_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_traces_trace_id
    ON public.ai_traces (trace_id);

ALTER TABLE public.ai_traces ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_traces TO authenticated, service_role;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'ai_traces'
          AND policyname = 'Users can manage own ai_traces'
    ) THEN
        CREATE POLICY "Users can manage own ai_traces"
            ON public.ai_traces
            FOR ALL
            TO authenticated
            USING ((SELECT auth.uid()) = user_id)
            WITH CHECK ((SELECT auth.uid()) = user_id);
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. IDENTITÀ AZIENDALE E VERSIONING PROFILO ASSISTENTE
-- ---------------------------------------------------------------------------
ALTER TABLE public.brain_assistant_profiles
    ADD COLUMN IF NOT EXISTS identity_context TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS public.brain_assistant_profile_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    profile_id UUID REFERENCES public.brain_assistant_profiles(id) ON DELETE SET NULL,
    version_number INT NOT NULL DEFAULT 1,
    note TEXT NOT NULL DEFAULT '',
    snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_brain_profile_versions_user_created
    ON public.brain_assistant_profile_versions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_brain_profile_versions_profile_id
    ON public.brain_assistant_profile_versions (profile_id);

ALTER TABLE public.brain_assistant_profile_versions ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.brain_assistant_profile_versions TO authenticated, service_role;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'brain_assistant_profile_versions'
          AND policyname = 'Users can manage own brain_assistant_profile_versions'
    ) THEN
        CREATE POLICY "Users can manage own brain_assistant_profile_versions"
            ON public.brain_assistant_profile_versions
            FOR ALL
            TO authenticated
            USING ((SELECT auth.uid()) = user_id)
            WITH CHECK ((SELECT auth.uid()) = user_id);
    END IF;
END $$;
