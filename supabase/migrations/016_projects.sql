-- 016_projects.sql
-- Sezione dedicata "Progetti" (progetti personali/interni separati dai Clienti)
-- + collegamento opzionale project_id su todos, appointments e finance_transactions.

CREATE TABLE IF NOT EXISTS public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('idea', 'active', 'paused', 'completed', 'archived')),
  category text DEFAULT 'personale',
  description text DEFAULT '',
  color text DEFAULT '#0066CC',
  links jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text DEFAULT '',
  is_deleted boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  extra jsonb NOT NULL DEFAULT '{}'::jsonb
);

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'projects' AND policyname = 'projects_owner_all'
  ) THEN
    CREATE POLICY projects_owner_all ON public.projects
      FOR ALL
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_projects_user_active
  ON public.projects (user_id, is_deleted);

ALTER TABLE public.todos
  ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL;

ALTER TABLE public.finance_transactions
  ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_todos_project_id ON public.todos (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_appointments_project_id ON public.appointments (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_finance_transactions_project_id ON public.finance_transactions (project_id) WHERE project_id IS NOT NULL;
