-- 015_body_daily_logs_steps.sql
-- Aggiunge la colonna `steps` (passi giornalieri) a `public.body_daily_logs`.

ALTER TABLE public.body_daily_logs
    ADD COLUMN IF NOT EXISTS steps INT;
