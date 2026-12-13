-- 017_multiuser_unlock.sql
-- BLOCCO P1 — Sblocco Multi-Utente, uniformazione RLS, profilo utente e cancellazione account (App Store 5.1.1(v)).
--
-- Interventi (idempotenti):
--   1. Rimozione trigger/funzioni mono-utente (`single_user_lock`, `adopt_orphan_rows`) su `auth.users`
--   2. Scoped uniqueness multi-utente su `brain_nodes` e `body_exercise_columns`
--   3. FK `user_id REFERENCES auth.users(id) ON DELETE CASCADE`, trigger `updated_at` e Realtime su `projects`
--   4. Tabella `public.user_profiles` (display_name + nutrition_targets) con trigger auto-creazione su `auth.users`
--   5. Uniformazione RLS `TO authenticated` con `(SELECT auth.uid())` su TUTTE le tabelle di `public`
--   6. RPC `public.delete_my_account()` (`SECURITY DEFINER`, `SET search_path = ''`, solo `authenticated`)

-- ---------------------------------------------------------------------------
-- 1. Sblocco Multi-Utente su auth.users
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS single_user_lock ON auth.users;
DROP FUNCTION IF EXISTS public.single_user_lock();

DROP TRIGGER IF EXISTS adopt_orphan_rows ON auth.users;
DROP FUNCTION IF EXISTS public.adopt_orphan_rows();

-- ---------------------------------------------------------------------------
-- 2. Fix vincoli globali che impedivano il multi-utente
-- ---------------------------------------------------------------------------

-- 2a. brain_nodes: unicità per (user_id, lower(label), node_type)
DROP INDEX IF EXISTS public.idx_brain_nodes_unique_label_type;
CREATE UNIQUE INDEX IF NOT EXISTS idx_brain_nodes_unique_user_label_type
    ON public.brain_nodes (user_id, lower(label), node_type);

-- 2b. body_exercise_columns: unicità logica per (user_id, slug) su slug non vuoti
--     (il client e il bot generano UUID per utente, evitando collisioni sulla PK globale `id`)
CREATE UNIQUE INDEX IF NOT EXISTS idx_body_exercise_columns_user_slug
    ON public.body_exercise_columns (user_id, slug)
    WHERE slug <> '';

-- 2c. projects: FK mancante verso auth.users(id) ON DELETE CASCADE + touch_updated_at + Realtime
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.projects'::regclass
          AND contype = 'f'
          AND confrelid = 'auth.users'::regclass
    ) THEN
        ALTER TABLE public.projects
            ADD CONSTRAINT projects_user_id_fkey
            FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
    END IF;
END $$;

DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.projects;
CREATE TRIGGER trg_touch_updated_at
    BEFORE INSERT OR UPDATE ON public.projects
    FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'projects'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.projects;
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Profilo Utente & Obiettivi Nutrizionali (`public.user_profiles`)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_profiles (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL DEFAULT '',
    nutrition_targets JSONB NOT NULL DEFAULT '{"calories":2200,"protein":150,"carbs":220,"fat":70}'::jsonb,
    extra JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.user_profiles;
CREATE TRIGGER trg_touch_updated_at
    BEFORE INSERT OR UPDATE ON public.user_profiles
    FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE OR REPLACE FUNCTION public.handle_new_user_profile()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.user_profiles (user_id, display_name)
    VALUES (
        NEW.id,
        COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'display_name'), ''), '')
    )
    ON CONFLICT (user_id) DO NOTHING;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user_profile() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_create_user_profile ON auth.users;
CREATE TRIGGER trg_create_user_profile
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user_profile();

-- Backfill per gli utenti già registrati
INSERT INTO public.user_profiles (user_id, display_name)
SELECT u.id, COALESCE(NULLIF(trim(s.owner_name), ''), '')
FROM auth.users u
LEFT JOIN public.settings s ON s.user_id = u.id
ON CONFLICT (user_id) DO NOTHING;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'user_profiles'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.user_profiles;
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Uniformazione RLS `TO authenticated` con `(SELECT auth.uid())` su TUTTE le tabelle
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    t text;
    pol record;
    owner_tables text[] := ARRAY[
        'settings',
        'user_profiles',
        'clients',
        'projects',
        'services_catalog',
        'quotes',
        'payments',
        'todos',
        'appointments',
        'expenses',
        'integrations_log',
        'brain_memories',
        'brain_facts',
        'brain_nodes',
        'brain_edges',
        'body_exercise_columns',
        'body_daily_logs',
        'body_workout_entries',
        'finance_transactions',
        'trading_items',
        'ai_note_queue',
        'brain_documents',
        'brain_assistant_profiles',
        'brain_assistant_profile_versions',
        'brain_collection_folders',
        'brain_collections',
        'brain_collection_items',
        'brain_collection_logs',
        'brain_waiting_items',
        'ai_traces',
        'ai_response_cache',
        'telegram_pending_actions',
        'telegram_bot_subscribers'
    ];
BEGIN
    FOREACH t IN ARRAY owner_tables LOOP
        IF to_regclass(format('public.%I', t)) IS NULL THEN
            CONTINUE;
        END IF;

        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated, service_role', t);

        FOR pol IN
            SELECT policyname FROM pg_policies
            WHERE schemaname = 'public' AND tablename = t
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, t);
        END LOOP;

        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR ALL TO authenticated '
            'USING ((SELECT auth.uid()) = user_id) '
            'WITH CHECK ((SELECT auth.uid()) = user_id)',
            'Users can manage own ' || t, t
        );
    END LOOP;
END $$;

-- Tabelle figlie dei preventivi (controllo owner tramite join su public.quotes)
DO $$
DECLARE
    t text;
    pol record;
BEGIN
    FOREACH t IN ARRAY ARRAY['quote_items', 'quote_item_images', 'quote_extra_services'] LOOP
        IF to_regclass(format('public.%I', t)) IS NULL THEN
            CONTINUE;
        END IF;

        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated, service_role', t);

        FOR pol IN
            SELECT policyname FROM pg_policies
            WHERE schemaname = 'public' AND tablename = t
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, t);
        END LOOP;
    END LOOP;
END $$;

CREATE POLICY "Users can manage own quote_items"
    ON public.quote_items
    FOR ALL
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.quotes q
            WHERE q.id = quote_items.quote_id
              AND q.user_id = (SELECT auth.uid())
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.quotes q
            WHERE q.id = quote_items.quote_id
              AND q.user_id = (SELECT auth.uid())
        )
    );

CREATE POLICY "Users can manage own quote_item_images"
    ON public.quote_item_images
    FOR ALL
    TO authenticated
    USING (
        EXISTS (
            SELECT 1
            FROM public.quote_items qi
            JOIN public.quotes q ON q.id = qi.quote_id
            WHERE qi.id = quote_item_images.quote_item_id
              AND q.user_id = (SELECT auth.uid())
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1
            FROM public.quote_items qi
            JOIN public.quotes q ON q.id = qi.quote_id
            WHERE qi.id = quote_item_images.quote_item_id
              AND q.user_id = (SELECT auth.uid())
        )
    );

CREATE POLICY "Users can manage own quote_extra_services"
    ON public.quote_extra_services
    FOR ALL
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.quotes q
            WHERE q.id = quote_extra_services.quote_id
              AND q.user_id = (SELECT auth.uid())
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.quotes q
            WHERE q.id = quote_extra_services.quote_id
              AND q.user_id = (SELECT auth.uid())
        )
    );

-- telegram_processed_updates resta chiusa al client (solo service_role)
DO $$
DECLARE
    pol record;
BEGIN
    IF to_regclass('public.telegram_processed_updates') IS NOT NULL THEN
        ALTER TABLE public.telegram_processed_updates ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON public.telegram_processed_updates FROM PUBLIC, anon, authenticated;
        FOR pol IN
            SELECT policyname FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'telegram_processed_updates'
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.telegram_processed_updates', pol.policyname);
        END LOOP;
    END IF;
END $$;

-- Indice aggiuntivo su body_daily_logs(user_id, date DESC) per hydrate a finestra 90gg veloce
CREATE INDEX IF NOT EXISTS idx_body_daily_logs_user_date
    ON public.body_daily_logs (user_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_body_workout_entries_user_date
    ON public.body_workout_entries (user_id, date DESC);

-- ---------------------------------------------------------------------------
-- 5. Eliminazione Account Self-Service (Apple App Store Guideline 5.1.1(v))
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_my_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid uuid := auth.uid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Autenticazione richiesta per eliminare l''account.' USING ERRCODE = '42501';
    END IF;

    -- Tutte le tabelle utente in public hanno FK REFERENCES auth.users(id) ON DELETE CASCADE.
    -- La pulizia dei bucket Storage viene eseguita via Storage API dalla Edge Function `delete-account`
    -- prima della cancellazione dell'utente Auth.
    DELETE FROM auth.users WHERE id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_my_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;
