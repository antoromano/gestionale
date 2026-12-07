-- 014_dynamic_collections_and_waiting.sql
-- BLOCCO B: Motore "Raccolte Tipizzate ad Albero", Log di utilizzo con Ponti Sicuri e Coda Persistente "Waiting".
--
-- Confini architetturali:
--   • Nessuna tabella SQL dinamica a runtime: tutte le raccolte vivono su tabelle Postgres fisse e indicizzate.
--   • Cartelle gerarchiche (brain_collection_folders) fino a 3 livelli (verificato anche lato applicativo).
--   • brain_collection_items e brain_collection_logs sono interrogate on-demand/paginate in cloud (10k-50k+ righe).
--   • brain_collection_folders, brain_collections e brain_waiting_items sono sincronizzate via store/cloud.
--
-- Idempotente: sicura da rieseguire senza perdita di dati.

-- ---------------------------------------------------------------------------
-- 1. CARTELLE GERARCHICHE RACCOLTE (brain_collection_folders)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brain_collection_folders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    parent_id UUID REFERENCES public.brain_collection_folders(id) ON DELETE SET NULL,
    icon TEXT NOT NULL DEFAULT '📁',
    position INT NOT NULL DEFAULT 0,
    is_deleted BOOLEAN NOT NULL DEFAULT false,
    extra JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_brain_collection_folders_user_id
    ON public.brain_collection_folders(user_id);
CREATE INDEX IF NOT EXISTS idx_brain_collection_folders_parent
    ON public.brain_collection_folders(user_id, parent_id, position);

-- ---------------------------------------------------------------------------
-- 2. RACCOLTE TIPIZZATE (brain_collections)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brain_collections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    folder_id UUID REFERENCES public.brain_collection_folders(id) ON DELETE SET NULL,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '🗂️',
    domain TEXT NOT NULL DEFAULT 'personal' CHECK (length(trim(domain)) > 0),
    schema_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
    bridge_config JSONB DEFAULT NULL,
    lookup_enabled BOOLEAN NOT NULL DEFAULT true,
    position INT NOT NULL DEFAULT 0,
    is_deleted BOOLEAN NOT NULL DEFAULT false,
    extra JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_brain_collections_user_id
    ON public.brain_collections(user_id);
CREATE INDEX IF NOT EXISTS idx_brain_collections_folder
    ON public.brain_collections(user_id, folder_id, position);
CREATE INDEX IF NOT EXISTS idx_brain_collections_slug
    ON public.brain_collections(user_id, slug);

-- ---------------------------------------------------------------------------
-- 3. ELEMENTI DELLE RACCOLTE (brain_collection_items) — scala 10k-50k+ righe
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brain_collection_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    collection_id UUID NOT NULL REFERENCES public.brain_collections(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    search_text TEXT NOT NULL DEFAULT '',
    tags TEXT[] NOT NULL DEFAULT '{}',
    usage_count INT NOT NULL DEFAULT 0,
    last_used_at TIMESTAMPTZ,
    embedding vector(768),
    embedding_source TEXT,
    fts tsvector GENERATED ALWAYS AS (
        to_tsvector('italian', coalesce(title, '') || ' ' || coalesce(search_text, ''))
    ) STORED,
    is_deleted BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_brain_collection_items_user_col_usage
    ON public.brain_collection_items(user_id, collection_id, usage_count DESC);
CREATE INDEX IF NOT EXISTS idx_brain_collection_items_collection_id
    ON public.brain_collection_items(collection_id);
CREATE INDEX IF NOT EXISTS idx_brain_collection_items_fts
    ON public.brain_collection_items USING gin(fts);
CREATE INDEX IF NOT EXISTS idx_brain_collection_items_data
    ON public.brain_collection_items USING gin(data);
CREATE INDEX IF NOT EXISTS idx_brain_collection_items_embedding
    ON public.brain_collection_items USING hnsw (embedding vector_cosine_ops);

-- ---------------------------------------------------------------------------
-- 4. LOG DI UTILIZZO E PONTI SICURI (brain_collection_logs)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brain_collection_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    collection_id UUID REFERENCES public.brain_collections(id) ON DELETE SET NULL,
    item_id UUID REFERENCES public.brain_collection_items(id) ON DELETE SET NULL,
    log_date DATE NOT NULL,
    quantity NUMERIC(10,2) NOT NULL DEFAULT 1,
    unit TEXT NOT NULL DEFAULT '',
    computed_values JSONB NOT NULL DEFAULT '{}'::jsonb,
    target_table TEXT,
    target_record_id UUID,
    raw_input TEXT,
    is_deleted BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_brain_collection_logs_user_date
    ON public.brain_collection_logs(user_id, log_date DESC);
CREATE INDEX IF NOT EXISTS idx_brain_collection_logs_collection_date
    ON public.brain_collection_logs(user_id, collection_id, log_date DESC);
CREATE INDEX IF NOT EXISTS idx_brain_collection_logs_target
    ON public.brain_collection_logs(target_table, target_record_id)
    WHERE target_record_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 5. CODA PERSISTENTE WAITING (brain_waiting_items)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brain_waiting_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (
        kind IN (
            'batch_extraction',
            'collection_import',
            'collection_log',
            'emergent_collection',
            'rule_suggestion',
            'mcp_action'
        )
    ),
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'app',
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'approved', 'rejected', 'expired')
    ),
    is_deleted BOOLEAN NOT NULL DEFAULT false,
    extra JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_brain_waiting_items_user_status
    ON public.brain_waiting_items(user_id, status, created_at DESC);

-- ---------------------------------------------------------------------------
-- 6. RLS, TRIGGER touch_updated_at E SUPABASE REALTIME
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'brain_collection_folders',
        'brain_collections',
        'brain_collection_items',
        'brain_collection_logs',
        'brain_waiting_items'
    ] LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated, service_role', t);
        EXECUTE format('DROP POLICY IF EXISTS "Users can manage own %s" ON public.%I', t, t);
        EXECUTE format(
            'CREATE POLICY "Users can manage own %s" ON public.%I FOR ALL TO authenticated '
            'USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id)',
            t, t
        );
        EXECUTE format('DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.%I', t);
        EXECUTE format(
            'CREATE TRIGGER trg_touch_updated_at BEFORE INSERT OR UPDATE ON public.%I '
            'FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at()',
            t
        );
        IF NOT EXISTS (
            SELECT 1 FROM pg_publication_tables
             WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
        ) THEN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
        END IF;
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 7. RPC RICERCA IBRIDA ELEMENTI RACCOLTA CON PRIORITÀ SU usage_count DESC
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.search_collection_items_hybrid(
    filter_collection_id uuid,
    query_text text,
    query_embedding vector(768) DEFAULT NULL,
    filter_source text DEFAULT 'openai',
    match_count int DEFAULT 10,
    filter_user uuid DEFAULT NULL
)
RETURNS TABLE (
    id uuid,
    collection_id uuid,
    title text,
    data jsonb,
    search_text text,
    tags text[],
    usage_count int,
    last_used_at timestamptz,
    similarity float,
    lexical_rank float,
    exact_match boolean,
    score float
)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'extensions'
AS $$
    WITH norm AS (
        SELECT lower(trim(coalesce(query_text, ''))) AS q_clean
    ),
    q AS (
        SELECT CASE WHEN (SELECT q_clean FROM norm) = '' THEN NULL ELSE (
            SELECT to_tsquery('simple', string_agg('''' || replace(lexeme, '''', '''''') || '''', ' | '))
              FROM unnest(to_tsvector('italian', query_text))
        ) END AS tsq
    ),
    exact_or_ilike AS (
        SELECT i.id,
               (lower(trim(i.title)) = n.q_clean) AS is_exact,
               CASE
                 WHEN lower(trim(i.title)) = n.q_clean THEN 1.0
                 WHEN lower(trim(i.title)) LIKE n.q_clean || '%' THEN 0.85
                 WHEN lower(i.title) LIKE '%' || n.q_clean || '%' THEN 0.65
                 ELSE 0.45
               END::float AS str_rank
          FROM public.brain_collection_items i, norm n
         WHERE n.q_clean <> ''
           AND NOT i.is_deleted
           AND (filter_collection_id IS NULL OR i.collection_id = filter_collection_id)
           AND (filter_user IS NULL OR i.user_id = filter_user)
           AND (
               lower(i.title) LIKE '%' || n.q_clean || '%'
               OR lower(i.search_text) LIKE '%' || n.q_clean || '%'
           )
         ORDER BY is_exact DESC, str_rank DESC, i.usage_count DESC
         LIMIT greatest(match_count * 4, 30)
    ),
    lex AS (
        SELECT i.id, ts_rank_cd(i.fts, q.tsq)::float AS rank
          FROM public.brain_collection_items i, q
         WHERE q.tsq IS NOT NULL
           AND NOT i.is_deleted
           AND (filter_collection_id IS NULL OR i.collection_id = filter_collection_id)
           AND (filter_user IS NULL OR i.user_id = filter_user)
           AND i.fts @@ q.tsq
         ORDER BY rank DESC, i.usage_count DESC
         LIMIT greatest(match_count * 4, 30)
    ),
    vec AS (
        SELECT i.id, (1 - (i.embedding <=> query_embedding))::float AS sim
          FROM public.brain_collection_items i
         WHERE query_embedding IS NOT NULL
           AND NOT i.is_deleted
           AND i.embedding IS NOT NULL
           AND i.embedding_source = filter_source
           AND (filter_collection_id IS NULL OR i.collection_id = filter_collection_id)
           AND (filter_user IS NULL OR i.user_id = filter_user)
         ORDER BY i.embedding <=> query_embedding ASC
         LIMIT greatest(match_count * 4, 30)
    ),
    merged AS (
        SELECT coalesce(e.id, l.id, v.id) AS id,
               coalesce(e.is_exact, false) AS is_exact,
               coalesce(e.str_rank, 0)::float AS str_rank,
               coalesce(l.rank, 0)::float AS lex_rank,
               coalesce(v.sim, 0)::float AS sim
          FROM exact_or_ilike e
          FULL OUTER JOIN lex l ON e.id = l.id
          FULL OUTER JOIN vec v ON coalesce(e.id, l.id) = v.id
    )
    SELECT i.id,
           i.collection_id,
           i.title,
           i.data,
           i.search_text,
           i.tags,
           i.usage_count,
           i.last_used_at,
           m.sim AS similarity,
           greatest(m.str_rank, m.lex_rank / (m.lex_rank + 0.1))::float AS lexical_rank,
           m.is_exact AS exact_match,
           (
               CASE WHEN m.is_exact THEN 1.0 ELSE 0.0 END
               + m.str_rank * 0.55
               + (m.lex_rank / (m.lex_rank + 0.1)) * 0.35
               + m.sim * 0.45
               + (ln(1 + greatest(i.usage_count, 0)) * 0.06)
           )::float AS score
      FROM merged m
      JOIN public.brain_collection_items i ON i.id = m.id
     WHERE (m.str_rank > 0 OR m.lex_rank > 0 OR m.sim > 0.35)
     ORDER BY m.is_exact DESC, score DESC, i.usage_count DESC
     LIMIT match_count;
$$;

REVOKE ALL ON FUNCTION public.search_collection_items_hybrid(uuid, text, vector, text, int, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_collection_items_hybrid(uuid, text, vector, text, int, uuid) TO authenticated, service_role;
