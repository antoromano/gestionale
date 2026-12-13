// supabase/functions/delete-account/index.ts
// Eliminazione completa account self-service (Apple App Store Guideline 5.1.1(v)):
// 1. Verifica il JWT dell'utente autenticato (mai fidarsi di parametri dal client).
// 2. Rimuove tutti i file dell'utente nei bucket Storage (`quote-attachments`, `business-assets`) sotto `<user_id>/`.
// 3. Elimina definitivamente l'utente da Supabase Auth (ON DELETE CASCADE rimuove tutti i record nelle tabelle `public.*`).

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const USER_BUCKETS = ["quote-attachments", "business-assets"];

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function listAllPathsUnderPrefix(
  admin: ReturnType<typeof createClient>,
  bucket: string,
  prefix: string,
): Promise<string[]> {
  const paths: string[] = [];
  const queue: string[] = [prefix];

  while (queue.length > 0) {
    const dir = queue.shift()!;
    let offset = 0;
    const limit = 100;

    for (;;) {
      const { data, error } = await admin.storage.from(bucket).list(dir, {
        limit,
        offset,
        sortBy: { column: "name", order: "asc" },
      });

      if (error) {
        console.warn(`delete-account: list(${bucket}/${dir}) fallita:`, error.message);
        break;
      }
      if (!data || data.length === 0) break;

      for (const item of data) {
        if (!item?.name) continue;
        const fullPath = `${dir}/${item.name}`;
        // In Supabase Storage le sottocartelle hanno `id === null`
        if (item.id === null) {
          queue.push(fullPath);
        } else {
          paths.push(fullPath);
        }
      }

      if (data.length < limit) break;
      offset += limit;
    }
  }

  return paths;
}

async function purgeUserStorage(admin: ReturnType<typeof createClient>, userId: string) {
  let removedFiles = 0;
  for (const bucket of USER_BUCKETS) {
    const paths = await listAllPathsUnderPrefix(admin, bucket, userId);
    for (let i = 0; i < paths.length; i += 100) {
      const chunk = paths.slice(i, i + 100);
      const { error } = await admin.storage.from(bucket).remove(chunk);
      if (error) {
        console.warn(`delete-account: remove(${bucket}) fallita:`, error.message);
      } else {
        removedFiles += chunk.length;
      }
    }
  }
  return removedFiles;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ ok: false, error: "Metodo non consentito." }, 405);
  }

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
    const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

    if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
      return json({ ok: false, error: "Configurazione server Supabase incompleta." }, 500);
    }

    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) {
      return json({ ok: false, error: "Token di autenticazione mancante." }, 401);
    }

    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: userData, error: userError } = await userClient.auth.getUser();
    const user = userData?.user;
    if (userError || !user?.id) {
      return json({ ok: false, error: "Sessione non valida o scaduta." }, 401);
    }

    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const removedFiles = await purgeUserStorage(admin, user.id);

    const { error: deleteErr } = await admin.auth.admin.deleteUser(user.id);
    if (deleteErr) {
      return json(
        { ok: false, error: `Impossibile eliminare l'account: ${deleteErr.message}` },
        500,
      );
    }

    return json({
      ok: true,
      deleted_user_id: user.id,
      removed_files: removedFiles,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Errore interno durante l'eliminazione dell'account.";
    return json({ ok: false, error: message }, 500);
  }
});
