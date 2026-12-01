-- 013_rag_cache_and_hybrid_upgrade.sql
-- FASE 3:
--   1. Tabella `public.ai_response_cache` (L1 esatta + L2 semantica pgvector, NON in SYNCED_TABLES)
--   2. RPC `public.match_ai_response_cache` (ricerca semantica >= 0.94 con isolamento per utente, dominio, profilo e kb_version)
--   3. RPC `public.get_brain_kb_version` (fingerprint deterministica dell'archivio per invalidazione automatica cache)
--   4. Upgrade `public.brain_facts` con `embedding vector(768)`, `embedding_source`, `fts tsvector` + RPC `public.match_brain_facts_hybrid`
--
-- Idempotente (senza istruzioni distruttive): sicura da rieseguire senza perdita di dati.

-- ---------------------------------------------------------------------------
-- 1. CACHE RISPOSTE IA (L1 ESATTA + L2 SEMANTICA)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_response_cache (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    cache_key TEXT NOT NULL,
    normalized_question TEXT NOT NULL,
    question_embedding vector(768),
    embedding_source TEXT,
    domain TEXT NOT NULL,
    profile_hash TEXT NOT NULL,
    kb_version TEXT NOT NULL,
    router_tier TEXT,
    answer TEXT NOT NULL,
    sources JSONB NOT NULL DEFAULT '[]'::jsonb,
    suggested_rule JSONB,
    hit_count INT NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    last_hit_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_response_cache_user_key
    ON public.ai_response_cache (user_id, cache_key);

CREATE INDEX IF NOT EXISTS idx_ai_response_cache_embedding
    ON public.ai_response_cache USING hnsw (question_embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_ai_response_cache_user_expires
    ON public.ai_response_cache (user_id, expires_at);

ALTER TABLE public.ai_response_cache ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_response_cache TO authenticated, service_role;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'ai_response_cache'
          AND policyname = 'Users can manage own ai_response_cache'
    ) THEN
        CREATE POLICY "Users can manage own ai_response_cache"
            ON public.ai_response_cache
            FOR ALL
            TO authenticated
            USING ((SELECT auth.uid()) = user_id)
            WITH CHECK ((SELECT auth.uid()) = user_id);
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. RPC: MATCH SEMANTICO L2 SULLA CACHE RISPOSTE (>= 0.94)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.match_ai_response_cache(
    query_embedding vector(768),
    filter_source text,
    filter_domain text,
    filter_profile_hash text,
    filter_kb_version text,
    similarity_threshold float DEFAULT 0.94,
    filter_user uuid DEFAULT NULL
)
RETURNS TABLE (
    id uuid,
    cache_key text,
    normalized_question text,
    domain text,
    profile_hash text,
    kb_version text,
    router_tier text,
    answer text,
    sources jsonb,
    suggested_rule jsonb,
    hit_count int,
    expires_at timestamptz,
    similarity float
)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'extensions'
AS $$
    SELECT c.id, c.cache_key, c.normalized_question, c.domain, c.profile_hash, c.kb_version,
           c.router_tier, c.answer, c.sources, c.suggested_rule, c.hit_count, c.expires_at,
           (1 - (c.question_embedding <=> query_embedding))::float AS similarity
      FROM public.ai_response_cache c
     WHERE query_embedding IS NOT NULL
       AND c.question_embedding IS NOT NULL
       AND c.expires_at > NOW()
       AND c.embedding_source = filter_source
       AND c.domain = filter_domain
       AND c.profile_hash = filter_profile_hash
       AND c.kb_version = filter_kb_version
       AND (filter_user IS NULL OR c.user_id = filter_user)
       AND (1 - (c.question_embedding <=> query_embedding)) >= similarity_threshold
     ORDER BY c.question_embedding <=> query_embedding ASC
     LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.match_ai_response_cache(vector, text, text, text, text, float, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_ai_response_cache(vector, text, text, text, text, float, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. RPC: FINGERPRINT DETERMINISTICA DELL'ARCHIVIO (`kb_version`)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_brain_kb_version(filter_user uuid DEFAULT NULL)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public', 'extensions'
AS $$
    SELECT 'kb_' || substr(md5(
        coalesce((
            SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '')
              FROM public.brain_documents
             WHERE NOT is_deleted
               AND (filter_user IS NULL OR user_id = filter_user)
        ), '0:') || '|' ||
        coalesce((
            SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '')
              FROM public.brain_memories
             WHERE NOT is_deleted
               AND (filter_user IS NULL OR user_id = filter_user)
        ), '0:') || '|' ||
        coalesce((
            SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '')
              FROM public.brain_facts
             WHERE is_active = true
               AND coalesce((extra->>'is_deleted')::boolean, false) = false
               AND (filter_user IS NULL OR user_id = filter_user)
        ), '0:') || '|' ||
        coalesce((
            SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '')
              FROM public.brain_assistant_profiles
             WHERE (filter_user IS NULL OR user_id = filter_user)
        ), '0:')
    ), 1, 16);
$$;

REVOKE ALL ON FUNCTION public.get_brain_kb_version(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_brain_kb_version(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. RICERCA IBRIDA SU `public.brain_facts` (VETTORI + FULL-TEXT ITALIANO)
-- ---------------------------------------------------------------------------
ALTER TABLE public.brain_facts
    ADD COLUMN IF NOT EXISTS embedding vector(768),
    ADD COLUMN IF NOT EXISTS embedding_source TEXT;

ALTER TABLE public.brain_facts
    ADD COLUMN IF NOT EXISTS fts tsvector
    GENERATED ALWAYS AS (
        to_tsvector(
            'italian',
            coalesce(subject, '') || ' ' ||
            replace(coalesce(fact_key, ''), '_', ' ') || ' ' ||
            coalesce(fact_value, '')
        )
    ) STORED;

CREATE INDEX IF NOT EXISTS idx_brain_facts_embedding
    ON public.brain_facts USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_brain_facts_fts
    ON public.brain_facts USING gin (fts);

CREATE OR REPLACE FUNCTION public.match_brain_facts_hybrid(
    query_embedding vector(768),
    query_text text,
    match_threshold float DEFAULT 0.35,
    match_count int DEFAULT 20,
    filter_source text DEFAULT 'openai',
    filter_user uuid DEFAULT NULL
)
RETURNS TABLE (
    id uuid,
    subject text,
    fact_key text,
    fact_value text,
    category text,
    confidence numeric,
    is_active boolean,
    valid_from timestamptz,
    created_at timestamptz,
    source_memory_id uuid,
    extra jsonb,
    similarity float,
    lexical_rank float,
    score float
)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'extensions'
AS $$
    WITH q AS (
        SELECT CASE WHEN coalesce(trim(query_text), '') = '' THEN NULL ELSE (
            SELECT to_tsquery('simple', string_agg('''' || replace(lexeme, '''', '''''') || '''', ' | '))
              FROM unnest(to_tsvector('italian', query_text))
        ) END AS tsq
    ),
    vec AS (
        SELECT bf.id, (1 - (bf.embedding <=> query_embedding))::float AS sim
          FROM public.brain_facts bf
         WHERE query_embedding IS NOT NULL
           AND bf.is_active = true
           AND coalesce((bf.extra->>'is_deleted')::boolean, false) = false
           AND bf.embedding IS NOT NULL
           AND bf.embedding_source = filter_source
           AND (filter_user IS NULL OR bf.user_id = filter_user)
         ORDER BY bf.embedding <=> query_embedding ASC
         LIMIT greatest(match_count * 3, 24)
    ),
    lex AS (
        SELECT bf.id, ts_rank_cd(bf.fts, q.tsq)::float AS rank
          FROM public.brain_facts bf, q
         WHERE q.tsq IS NOT NULL
           AND bf.is_active = true
           AND coalesce((bf.extra->>'is_deleted')::boolean, false) = false
           AND bf.fts @@ q.tsq
           AND (filter_user IS NULL OR bf.user_id = filter_user)
         ORDER BY rank DESC
         LIMIT greatest(match_count * 3, 24)
    ),
    merged AS (
        SELECT coalesce(vec.id, lex.id) AS id,
               coalesce(vec.sim, 0)::float AS sim,
               coalesce(lex.rank, 0)::float AS lex_rank
          FROM vec FULL OUTER JOIN lex ON vec.id = lex.id
    )
    SELECT bf.id, bf.subject, bf.fact_key, bf.fact_value, bf.category, bf.confidence,
           bf.is_active, bf.valid_from, bf.created_at, bf.source_memory_id, bf.extra,
           m.sim AS similarity,
           m.lex_rank AS lexical_rank,
           (m.sim * 0.7 + (m.lex_rank / (m.lex_rank + 0.1)) * 0.3)::float AS score
      FROM merged m
      JOIN public.brain_facts bf ON bf.id = m.id
     WHERE (m.sim > match_threshold OR m.lex_rank > 0)
     ORDER BY score DESC
     LIMIT match_count;
$$;

REVOKE ALL ON FUNCTION public.match_brain_facts_hybrid(vector, text, float, int, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_brain_facts_hybrid(vector, text, float, int, text, uuid) TO authenticated, service_role;
