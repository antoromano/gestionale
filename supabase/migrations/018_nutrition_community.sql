-- 018_nutrition_community.sql
-- BLOCCO P3 — Sistema completo "Nutrizione" Multi-Utente:
--   1. `public.user_profiles.is_admin` (+ trigger anti auto-promozione) e flag `nutrition_targets.enabled`
--   2. `public.food_catalog` comunitario stile MyFitnessPal (FTS italiano + barcode univoco + RLS admin/owner)
--   3. `public.food_diary_entries` privata per utente (RLS owner-only + Realtime)
--   4. Migrazione automatica alimenti esistenti da `brain_collection_items`
--   5. Seed di 120 alimenti freschi italiani (valori CREA/BDA per 100g/100ml/pz)

-- ---------------------------------------------------------------------------
-- 1. Admin flag e nutrition_targets.enabled su public.user_profiles
-- ---------------------------------------------------------------------------
ALTER TABLE public.user_profiles
    ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.user_profiles
    ALTER COLUMN nutrition_targets
    SET DEFAULT '{"enabled":true,"calories":2200,"protein":150,"carbs":220,"fat":70}'::jsonb;

UPDATE public.user_profiles
SET nutrition_targets = jsonb_set(nutrition_targets, '{enabled}', 'true'::jsonb, true)
WHERE NOT (nutrition_targets ? 'enabled');

UPDATE public.user_profiles p
SET is_admin = TRUE
FROM auth.users u
WHERE u.id = p.user_id
  AND lower(u.email) = 'rmnntn01@gmail.com';

-- Helper SECURITY DEFINER per policy RLS senza ricorsione
CREATE OR REPLACE FUNCTION public.is_current_user_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE(
        (SELECT p.is_admin FROM public.user_profiles p WHERE p.user_id = (SELECT auth.uid())),
        FALSE
    );
$$;

REVOKE ALL ON FUNCTION public.is_current_user_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_current_user_admin() TO authenticated, service_role;

-- Impedisce ad utenti non admin di autopromuoversi modificando user_profiles.is_admin
CREATE OR REPLACE FUNCTION public.guard_user_profile_admin_flag()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NEW.is_admin IS DISTINCT FROM OLD.is_admin THEN
        IF COALESCE(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
           AND NOT COALESCE((SELECT p.is_admin FROM public.user_profiles p WHERE p.user_id = (SELECT auth.uid())), FALSE) THEN
            NEW.is_admin := OLD.is_admin;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_user_profile_admin_flag() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_user_profile_admin ON public.user_profiles;
CREATE TRIGGER trg_guard_user_profile_admin
    BEFORE UPDATE ON public.user_profiles
    FOR EACH ROW EXECUTE FUNCTION public.guard_user_profile_admin_flag();

-- ---------------------------------------------------------------------------
-- 2. Catalogo Alimenti & Ricette Comunitario (`public.food_catalog`)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.food_catalog (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    is_public BOOLEAN NOT NULL DEFAULT TRUE,
    kind TEXT NOT NULL DEFAULT 'food' CHECK (kind IN ('food', 'recipe')),
    name TEXT NOT NULL,
    brand TEXT NOT NULL DEFAULT '',
    barcode TEXT,
    kcal_per_100 NUMERIC(8,2) NOT NULL DEFAULT 0,
    protein_per_100 NUMERIC(8,2) NOT NULL DEFAULT 0,
    carbs_per_100 NUMERIC(8,2) NOT NULL DEFAULT 0,
    fat_per_100 NUMERIC(8,2) NOT NULL DEFAULT 0,
    serving_size NUMERIC(8,2) NOT NULL DEFAULT 100,
    serving_unit TEXT NOT NULL DEFAULT 'g' CHECK (serving_unit IN ('g', 'ml', 'pz')),
    ingredients JSONB NOT NULL DEFAULT '[]'::jsonb,
    source TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'mfp_import', 'openfoodfacts', 'crea')),
    usage_count INT NOT NULL DEFAULT 0,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    fts TSVECTOR GENERATED ALWAYS AS (
        to_tsvector('italian', COALESCE(name, '') || ' ' || COALESCE(brand, ''))
    ) STORED
);

DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.food_catalog;
CREATE TRIGGER trg_touch_updated_at
    BEFORE INSERT OR UPDATE ON public.food_catalog
    FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE INDEX IF NOT EXISTS idx_food_catalog_fts
    ON public.food_catalog USING GIN (fts);

CREATE UNIQUE INDEX IF NOT EXISTS idx_food_catalog_unique_barcode
    ON public.food_catalog (barcode)
    WHERE barcode IS NOT NULL AND barcode <> '' AND NOT is_deleted;

CREATE UNIQUE INDEX IF NOT EXISTS idx_food_catalog_public_dedup
    ON public.food_catalog (lower(name), lower(brand), kind)
    WHERE is_public = TRUE AND NOT is_deleted;

CREATE INDEX IF NOT EXISTS idx_food_catalog_usage
    ON public.food_catalog (usage_count DESC, updated_at DESC)
    WHERE NOT is_deleted AND is_public = TRUE;

ALTER TABLE public.food_catalog ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.food_catalog FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_catalog TO authenticated, service_role;

DROP POLICY IF EXISTS "food_catalog_select" ON public.food_catalog;
CREATE POLICY "food_catalog_select"
    ON public.food_catalog
    FOR SELECT
    TO authenticated
    USING (
        NOT is_deleted
        AND (is_public = TRUE OR created_by = (SELECT auth.uid()))
    );

DROP POLICY IF EXISTS "food_catalog_insert" ON public.food_catalog;
CREATE POLICY "food_catalog_insert"
    ON public.food_catalog
    FOR INSERT
    TO authenticated
    WITH CHECK (created_by = (SELECT auth.uid()));

DROP POLICY IF EXISTS "food_catalog_update" ON public.food_catalog;
CREATE POLICY "food_catalog_update"
    ON public.food_catalog
    FOR UPDATE
    TO authenticated
    USING (
        public.is_current_user_admin()
        OR (is_public = FALSE AND created_by = (SELECT auth.uid()))
    )
    WITH CHECK (
        public.is_current_user_admin()
        OR (is_public = FALSE AND created_by = (SELECT auth.uid()))
    );

DROP POLICY IF EXISTS "food_catalog_delete" ON public.food_catalog;
CREATE POLICY "food_catalog_delete"
    ON public.food_catalog
    FOR DELETE
    TO authenticated
    USING (
        public.is_current_user_admin()
        OR (is_public = FALSE AND created_by = (SELECT auth.uid()))
    );

-- RPC sicura per incrementare usage_count quando un utente logga un alimento condiviso
CREATE OR REPLACE FUNCTION public.increment_food_usage(p_food_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN;
    END IF;
    UPDATE public.food_catalog
    SET usage_count = COALESCE(usage_count, 0) + 1
    WHERE id = p_food_id
      AND NOT is_deleted
      AND (is_public = TRUE OR created_by = auth.uid());
END;
$$;

REVOKE ALL ON FUNCTION public.increment_food_usage(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.increment_food_usage(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Diario Alimentare Privato (`public.food_diary_entries`)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.food_diary_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    log_date DATE NOT NULL,
    food_id UUID REFERENCES public.food_catalog(id) ON DELETE SET NULL,
    food_name TEXT NOT NULL,
    is_recipe BOOLEAN NOT NULL DEFAULT FALSE,
    recipe_ingredients JSONB,
    quantity NUMERIC(10,2) NOT NULL DEFAULT 100,
    unit TEXT NOT NULL DEFAULT 'g',
    calories_kcal NUMERIC(8,2) NOT NULL DEFAULT 0,
    protein_g NUMERIC(8,2) NOT NULL DEFAULT 0,
    carbs_g NUMERIC(8,2) NOT NULL DEFAULT 0,
    fat_g NUMERIC(8,2) NOT NULL DEFAULT 0,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    extra JSONB NOT NULL DEFAULT '{}'::jsonb
);

DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.food_diary_entries;
CREATE TRIGGER trg_touch_updated_at
    BEFORE INSERT OR UPDATE ON public.food_diary_entries
    FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE INDEX IF NOT EXISTS idx_food_diary_entries_user_date
    ON public.food_diary_entries (user_id, log_date DESC)
    WHERE NOT is_deleted;

ALTER TABLE public.food_diary_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.food_diary_entries FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_diary_entries TO authenticated, service_role;

DROP POLICY IF EXISTS "Users can manage own food_diary_entries" ON public.food_diary_entries;
CREATE POLICY "Users can manage own food_diary_entries"
    ON public.food_diary_entries
    FOR ALL
    TO authenticated
    USING ((SELECT auth.uid()) = user_id)
    WITH CHECK ((SELECT auth.uid()) = user_id);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'food_diary_entries'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.food_diary_entries;
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Migrazione automatica alimenti esistenti da brain_collection_items
-- ---------------------------------------------------------------------------
INSERT INTO public.food_catalog (
    created_by,
    is_public,
    kind,
    name,
    brand,
    kcal_per_100,
    protein_per_100,
    carbs_per_100,
    fat_per_100,
    serving_size,
    serving_unit,
    source,
    usage_count
)
SELECT
    i.user_id,
    TRUE,
    'food',
    trim(i.title),
    COALESCE(trim(i.data->>'brand'), ''),
    GREATEST(0, COALESCE(
        NULLIF(regexp_replace(COALESCE(i.data->>'kcal_per_100g', i.data->>'kcal', i.data->>'calories', i.data->>'calorie', '0'), '[^0-9\.,]', '', 'g'), '')::numeric,
        0
    )),
    GREATEST(0, COALESCE(
        NULLIF(regexp_replace(COALESCE(i.data->>'protein_per_100g', i.data->>'protein_g', i.data->>'proteine', i.data->>'protein', '0'), '[^0-9\.,]', '', 'g'), '')::numeric,
        0
    )),
    GREATEST(0, COALESCE(
        NULLIF(regexp_replace(COALESCE(i.data->>'carbs_per_100g', i.data->>'carbs_g', i.data->>'carboidrati', i.data->>'carbs', '0'), '[^0-9\.,]', '', 'g'), '')::numeric,
        0
    )),
    GREATEST(0, COALESCE(
        NULLIF(regexp_replace(COALESCE(i.data->>'fat_per_100g', i.data->>'fat_g', i.data->>'grassi', i.data->>'fat', '0'), '[^0-9\.,]', '', 'g'), '')::numeric,
        0
    )),
    CASE
        WHEN COALESCE(i.data->>'serving_unit', 'g') = 'pz' THEN 1
        ELSE GREATEST(1, COALESCE(NULLIF(regexp_replace(COALESCE(i.data->>'base_serving_qty', '100'), '[^0-9\.]', '', 'g'), '')::numeric, 100))
    END,
    CASE
        WHEN COALESCE(i.data->>'serving_unit', 'g') IN ('g', 'ml', 'pz') THEN COALESCE(i.data->>'serving_unit', 'g')
        ELSE 'g'
    END,
    'mfp_import',
    COALESCE(i.usage_count, 0)
FROM public.brain_collection_items i
JOIN public.brain_collections c ON c.id = i.collection_id
WHERE NOT i.is_deleted
  AND NOT c.is_deleted
  AND c.bridge_config->>'type' = 'scale_and_sum_to_body'
  AND trim(COALESCE(i.title, '')) <> ''
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. Seed di 120 alimenti freschi italiani (valori CREA / BDA per 100g/100ml/pz)
-- ---------------------------------------------------------------------------
INSERT INTO public.food_catalog (
    is_public, kind, name, brand, kcal_per_100, protein_per_100, carbs_per_100, fat_per_100, serving_size, serving_unit, source
) VALUES
-- Carni & Pollame (16)
(TRUE, 'food', 'Petto di pollo (crudo)', 'CREA', 110, 23.3, 0, 1.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Petto di pollo ai ferri', 'CREA', 165, 31.0, 0, 3.6, 100, 'g', 'crea'),
(TRUE, 'food', 'Coscia di pollo senza pelle', 'CREA', 130, 19.5, 0, 5.5, 100, 'g', 'crea'),
(TRUE, 'food', 'Petto di tacchino (crudo)', 'CREA', 107, 24.0, 0, 1.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Fesa di tacchino arrosto', 'CREA', 115, 22.0, 1.0, 2.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Manzo magro (filetto/fesa)', 'CREA', 127, 21.5, 0, 4.5, 100, 'g', 'crea'),
(TRUE, 'food', 'Macinato di manzo magro', 'CREA', 155, 21.0, 0, 7.8, 100, 'g', 'crea'),
(TRUE, 'food', 'Vitello magro (fesa)', 'CREA', 107, 20.7, 0, 2.7, 100, 'g', 'crea'),
(TRUE, 'food', 'Lonza di maiale', 'CREA', 146, 21.3, 0, 6.7, 100, 'g', 'crea'),
(TRUE, 'food', 'Bresaola della Valtellina', 'CREA', 151, 32.0, 0, 2.6, 100, 'g', 'crea'),
(TRUE, 'food', 'Prosciutto crudo magro', 'CREA', 159, 27.8, 0.3, 5.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Prosciutto cotto magro', 'CREA', 132, 22.2, 0.9, 4.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Speck magro', 'CREA', 196, 28.3, 0.5, 9.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Coniglio magro', 'CREA', 118, 20.0, 0, 4.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Cavallo (filetto)', 'CREA', 133, 21.4, 0, 4.6, 100, 'g', 'crea'),
(TRUE, 'food', 'Salsiccia di suino fresca', 'CREA', 304, 15.2, 0.5, 26.8, 100, 'g', 'crea'),

-- Pesce & Frutti di Mare (14)
(TRUE, 'food', 'Salmone fresco', 'CREA', 185, 18.4, 0, 12.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Salmone affumicato', 'CREA', 147, 20.2, 0.5, 7.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Tonno al naturale sgocciolato', 'CREA', 103, 25.1, 0, 0.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Tonno sott''olio sgocciolato', 'CREA', 192, 25.2, 0, 10.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Tonno fresco (filetto)', 'CREA', 159, 21.5, 0.1, 8.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Merluzzo / Nasello fresco', 'CREA', 71, 17.0, 0, 0.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Orata fresca', 'CREA', 121, 20.7, 0.6, 3.8, 100, 'g', 'crea'),
(TRUE, 'food', 'Branzino / Spigola', 'CREA', 82, 16.5, 0.6, 1.5, 100, 'g', 'crea'),
(TRUE, 'food', 'Sgombro fresco', 'CREA', 170, 17.0, 0.5, 11.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Pesce spada', 'CREA', 109, 16.9, 0.5, 4.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Gamberi / Mazzancolle', 'CREA', 71, 13.6, 2.9, 0.6, 100, 'g', 'crea'),
(TRUE, 'food', 'Calamari freschi', 'CREA', 68, 12.6, 0.6, 1.7, 100, 'g', 'crea'),
(TRUE, 'food', 'Polpo fresco', 'CREA', 57, 10.6, 1.4, 1.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Cozze sgusciate', 'CREA', 84, 11.7, 3.4, 2.7, 100, 'g', 'crea'),

-- Uova & Latticini (15)
(TRUE, 'food', 'Uovo di gallina intero (1 medio)', 'CREA', 78, 6.5, 0.4, 5.5, 1, 'pz', 'crea'),
(TRUE, 'food', 'Uova intere', 'CREA', 128, 12.4, 0.7, 8.7, 100, 'g', 'crea'),
(TRUE, 'food', 'Albume d''uovo', 'CREA', 43, 10.7, 0.5, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Yogurt greco 0% grassi', 'CREA', 57, 10.3, 3.8, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Yogurt greco 2% grassi', 'CREA', 73, 9.7, 3.9, 2.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Yogurt bianco intero', 'CREA', 66, 3.8, 4.3, 3.9, 100, 'g', 'crea'),
(TRUE, 'food', 'Skyr bianco naturale', 'CREA', 62, 11.0, 4.0, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Latte parzialmente scremato', 'CREA', 46, 3.5, 5.0, 1.5, 100, 'ml', 'crea'),
(TRUE, 'food', 'Latte intero', 'CREA', 64, 3.3, 4.9, 3.6, 100, 'ml', 'crea'),
(TRUE, 'food', 'Latte scremato', 'CREA', 36, 3.6, 5.3, 0.2, 100, 'ml', 'crea'),
(TRUE, 'food', 'Parmigiano Reggiano', 'CREA', 392, 33.0, 0, 28.4, 100, 'g', 'crea'),
(TRUE, 'food', 'Grana Padano', 'CREA', 398, 33.0, 0, 29.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Mozzarella vaccina (fiordilatte)', 'CREA', 253, 18.7, 0.7, 19.5, 100, 'g', 'crea'),
(TRUE, 'food', 'Ricotta vaccina', 'CREA', 146, 8.8, 3.5, 10.9, 100, 'g', 'crea'),
(TRUE, 'food', 'Fiocchi di latte', 'CREA', 98, 12.5, 3.2, 4.0, 100, 'g', 'crea'),

-- Cereali, Pasta, Pane & Patate (18)
(TRUE, 'food', 'Pasta di semola di grano duro (cruda)', 'CREA', 353, 12.5, 72.0, 1.5, 100, 'g', 'crea'),
(TRUE, 'food', 'Pasta integrale (cruda)', 'CREA', 324, 13.4, 63.0, 2.5, 100, 'g', 'crea'),
(TRUE, 'food', 'Riso basmati (crudo)', 'CREA', 354, 8.5, 77.5, 0.8, 100, 'g', 'crea'),
(TRUE, 'food', 'Riso bianco brillato (crudo)', 'CREA', 332, 6.7, 78.0, 0.4, 100, 'g', 'crea'),
(TRUE, 'food', 'Riso integrale (crudo)', 'CREA', 337, 7.5, 73.0, 1.9, 100, 'g', 'crea'),
(TRUE, 'food', 'Fiocchi d''avena', 'CREA', 373, 13.5, 60.0, 7.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Pane comune bianco', 'CREA', 275, 8.2, 57.5, 1.4, 100, 'g', 'crea'),
(TRUE, 'food', 'Pane integrale', 'CREA', 224, 7.5, 44.0, 1.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Pane di segale', 'CREA', 219, 8.3, 45.4, 1.7, 100, 'g', 'crea'),
(TRUE, 'food', 'Fette biscottate classiche', 'CREA', 408, 11.3, 76.0, 6.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Gallette di riso', 'CREA', 387, 8.0, 81.5, 2.8, 100, 'g', 'crea'),
(TRUE, 'food', 'Farro perlato (crudo)', 'CREA', 335, 15.1, 67.1, 2.5, 100, 'g', 'crea'),
(TRUE, 'food', 'Orzo perlato (crudo)', 'CREA', 319, 10.4, 70.5, 1.4, 100, 'g', 'crea'),
(TRUE, 'food', 'Quinoa (cruda)', 'CREA', 368, 14.1, 64.2, 6.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Cous cous di semola (crudo)', 'CREA', 356, 12.8, 72.4, 0.6, 100, 'g', 'crea'),
(TRUE, 'food', 'Patate gialle / bianche (crude)', 'CREA', 80, 2.1, 17.5, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Patate dolci / americane', 'CREA', 86, 1.6, 20.1, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Gnocchi di patate freschi', 'CREA', 156, 4.3, 33.4, 0.5, 100, 'g', 'crea'),

-- Legumi (8)
(TRUE, 'food', 'Lenticchie secche', 'CREA', 291, 22.7, 51.1, 1.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Lenticchie cotte / in scatola sgocciolate', 'CREA', 92, 6.9, 16.3, 0.4, 100, 'g', 'crea'),
(TRUE, 'food', 'Ceci secchi', 'CREA', 316, 20.9, 46.9, 6.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Ceci cotti / in scatola sgocciolati', 'CREA', 120, 7.0, 18.9, 2.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Fagioli borlotti cotti', 'CREA', 97, 6.4, 16.5, 0.5, 100, 'g', 'crea'),
(TRUE, 'food', 'Fagioli cannellini cotti', 'CREA', 91, 6.2, 15.2, 0.4, 100, 'g', 'crea'),
(TRUE, 'food', 'Piselli surgelati / freschi', 'CREA', 76, 5.5, 11.4, 0.6, 100, 'g', 'crea'),
(TRUE, 'food', 'Tofu al naturale', 'CREA', 100, 10.9, 1.9, 5.5, 100, 'g', 'crea'),

-- Frutta Fresca (16)
(TRUE, 'food', 'Mela fresca', 'CREA', 48, 0.3, 12.0, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Banana', 'CREA', 65, 1.2, 15.4, 0.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Arancia', 'CREA', 34, 0.7, 7.8, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Kiwi verde', 'CREA', 44, 1.2, 9.0, 0.6, 100, 'g', 'crea'),
(TRUE, 'food', 'Fragole', 'CREA', 27, 0.9, 5.3, 0.4, 100, 'g', 'crea'),
(TRUE, 'food', 'Mirtilli freschi', 'CREA', 42, 0.7, 9.7, 0.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Pera', 'CREA', 35, 0.3, 8.8, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Pesca', 'CREA', 27, 0.8, 6.1, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Uva fresca', 'CREA', 61, 0.5, 15.6, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Anguria / Cocomero', 'CREA', 16, 0.4, 3.7, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Melone estivo', 'CREA', 33, 0.8, 7.4, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Ananas fresco', 'CREA', 40, 0.5, 10.0, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Mandarino / Clementina', 'CREA', 53, 0.9, 12.8, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Ciliegie', 'CREA', 38, 0.8, 9.0, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Albicocche', 'CREA', 28, 0.4, 6.8, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Avocado', 'CREA', 231, 4.4, 1.8, 23.0, 100, 'g', 'crea'),

-- Verdure & Ortaggi (18)
(TRUE, 'food', 'Zucchine fresche', 'CREA', 14, 1.3, 1.4, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Broccoli', 'CREA', 27, 3.0, 2.0, 0.4, 100, 'g', 'crea'),
(TRUE, 'food', 'Spinaci freschi', 'CREA', 23, 2.9, 1.4, 0.4, 100, 'g', 'crea'),
(TRUE, 'food', 'Pomodori da insalata', 'CREA', 17, 1.2, 2.8, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Passata di pomodoro', 'CREA', 29, 1.3, 4.8, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Carote crude', 'CREA', 35, 1.1, 7.6, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Insalata lattuga / misticanza', 'CREA', 15, 1.5, 2.0, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Rucola', 'CREA', 28, 2.6, 3.9, 0.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Cetrioli', 'CREA', 14, 0.7, 1.8, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Peperoni freschi', 'CREA', 22, 0.9, 4.2, 0.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Melanzane', 'CREA', 18, 1.1, 2.6, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Finocchi', 'CREA', 9, 1.2, 1.0, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Fagiolini verdi', 'CREA', 24, 2.1, 3.0, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Cavolfiore', 'CREA', 25, 3.2, 2.7, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Zucca gialla', 'CREA', 18, 1.1, 3.5, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Funghi champignon', 'CREA', 21, 3.1, 0.8, 0.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Asparagi', 'CREA', 29, 3.6, 3.3, 0.2, 100, 'g', 'crea'),
(TRUE, 'food', 'Cipolla dorata / rossa', 'CREA', 26, 1.0, 5.7, 0.1, 100, 'g', 'crea'),

-- Frutta Secca, Oli, Condimenti & Colazione / Integratori (15)
(TRUE, 'food', 'Olio extravergine d''oliva (EVO)', 'CREA', 899, 0, 0, 99.9, 100, 'g', 'crea'),
(TRUE, 'food', 'Burro', 'CREA', 758, 0.8, 1.1, 83.4, 100, 'g', 'crea'),
(TRUE, 'food', 'Mandorle dolci secche', 'CREA', 603, 22.0, 4.6, 55.3, 100, 'g', 'crea'),
(TRUE, 'food', 'Noci secche', 'CREA', 689, 14.3, 5.1, 68.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Nocciole secche', 'CREA', 655, 13.8, 6.1, 64.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Pistacchi tostati', 'CREA', 608, 18.1, 8.1, 56.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Arachidi tostate', 'CREA', 598, 29.0, 8.5, 50.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Burro di arachidi 100%', 'CREA', 598, 28.0, 10.0, 50.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Semi di chia', 'CREA', 486, 16.5, 42.1, 30.7, 100, 'g', 'crea'),
(TRUE, 'food', 'Miele millefiori', 'CREA', 304, 0.6, 80.3, 0, 100, 'g', 'crea'),
(TRUE, 'food', 'Marmellata / Confettura di frutta', 'CREA', 222, 0.5, 55.0, 0.1, 100, 'g', 'crea'),
(TRUE, 'food', 'Cioccolato fondente 70%+', 'CREA', 565, 7.8, 36.0, 41.0, 100, 'g', 'crea'),
(TRUE, 'food', 'Proteine Whey in polvere', 'CREA', 390, 78.0, 6.5, 5.5, 100, 'g', 'crea'),
(TRUE, 'food', 'Bevanda di soia senza zuccheri', 'CREA', 33, 3.3, 0.5, 1.8, 100, 'ml', 'crea'),
(TRUE, 'food', 'Bevanda di avena senza zuccheri', 'CREA', 43, 0.8, 6.7, 1.4, 100, 'ml', 'crea')
ON CONFLICT DO NOTHING;
