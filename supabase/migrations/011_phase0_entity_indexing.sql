-- 011_phase0_entity_indexing.sql
-- FASE 0: Indice composito parziale per lookup e upsert idempotenti delle memorie collegate
-- ai record del gestionale (`client`, `quote`, `appointment`, `body_log`) in `public.brain_memories`.
-- Idempotente: sicuro da rieseguire.

CREATE INDEX IF NOT EXISTS idx_brain_memories_user_source
    ON public.brain_memories (user_id, source_type, source_id)
    WHERE source_id IS NOT NULL AND NOT is_deleted;
