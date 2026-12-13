// supabase/functions/telegram-proactive/index.ts
// Edge Function per Proattività Scheduled su Telegram (multi-utente isolata per `user_id` tramite `telegram_bot_subscribers`):
// - ?action=morning_brief (ore 08:30): Semaforo Recupero Muscolare (48-72h) + Scadenze Clienti & Preventivi
// - ?action=evening_check (ore 21:30): Controllo Biometria/Calorie/Sonno mancanti in data odierna

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

async function sendTelegramPush(botToken: string, chatId: string | number, text: string) {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
    }),
  });
  return res.json();
}

interface SubscriberRow {
  chat_id: number;
  user_id: string;
  first_name: string | null;
  is_authorized: boolean;
  daily_brief_enabled: boolean;
  evening_reminder_enabled: boolean;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") || "";
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

    const urlObj = new URL(req.url);
    let action = urlObj.searchParams.get("action") || "";

    let reqBody: Record<string, unknown> = {};
    if (req.method === "POST") {
      try {
        reqBody = await req.json();
        if (!action && typeof reqBody?.action === "string") {
          action = reqBody.action;
        }
      } catch {
        // body non JSON o vuoto
      }
    }

    if (!action) {
      action = "morning_brief";
    }

    const botToken = (typeof reqBody?.botToken === "string" && reqBody.botToken) || TELEGRAM_BOT_TOKEN;
    if (!botToken) {
      return new Response(
        JSON.stringify({ ok: false, error: "TELEGRAM_BOT_TOKEN mancante nei Secrets." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return new Response(
        JSON.stringify({ ok: false, error: "Configurazione Supabase mancante per lookup multi-utente." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Lookup esplicito tramite `telegram_bot_subscribers` (`chat_id -> user_id`), mai query globali senza `user_id`
    let subQuery = supabase
      .from("telegram_bot_subscribers")
      .select("chat_id, user_id, first_name, is_authorized, daily_brief_enabled, evening_reminder_enabled")
      .eq("is_authorized", true)
      .not("user_id", "is", null);

    if (reqBody?.chatId != null && String(reqBody.chatId).trim() !== "") {
      subQuery = subQuery.eq("chat_id", Number(reqBody.chatId));
    }
    if (action === "evening_check") {
      subQuery = subQuery.eq("evening_reminder_enabled", true);
    } else {
      subQuery = subQuery.eq("daily_brief_enabled", true);
    }

    const { data: subscribers, error: subErr } = await subQuery;
    if (subErr) {
      return new Response(
        JSON.stringify({ ok: false, error: `Errore lettura subscriber Telegram: ${subErr.message}` }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const activeSubs = (subscribers || []) as SubscriberRow[];
    if (activeSubs.length === 0) {
      return new Response(
        JSON.stringify({
          ok: true,
          action,
          sent: 0,
          reason: "Nessun subscriber autorizzato collegato a un account.",
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const todayIso = new Date().toISOString().split("T")[0];
    const results: Array<Record<string, unknown>> = [];

    for (const sub of activeSubs) {
      const userId = sub.user_id;
      const { data: profileRow } = await supabase
        .from("user_profiles")
        .select("display_name")
        .eq("user_id", userId)
        .maybeSingle();

      const greetingName = (profileRow?.display_name || sub.first_name || "").trim();
      const greetPrefix = greetingName ? ` ${esc(greetingName)}` : "";

      // --- 1. EVENING REMINDER (ORE 21:30) ---
      if (action === "evening_check") {
        const { data: todayLogs } = await supabase
          .from("body_daily_logs")
          .select("calories_kcal, sleep_hours")
          .eq("user_id", userId)
          .eq("date", todayIso)
          .limit(1);

        const row = todayLogs?.[0];
        const hasCalories = Boolean(row && row.calories_kcal != null);
        const hasSleep = Boolean(row && row.sleep_hours != null);

        if (!hasCalories || !hasSleep) {
          const eveningText = [
            `🌙 <b>Ciao${greetPrefix}! Non hai ancora registrato le calorie o il sonno di oggi.</b>`,
            "",
            'Rispondi direttamente a questo messaggio con i dati (es. <code>"2450 kcal, 160g pro, 7.5h sonno, peso 75.1kg"</code>) e li registro io nella Matrice Body!',
          ].join("\n");

          const tgRes = await sendTelegramPush(botToken, sub.chat_id, eveningText);
          results.push({ chat_id: sub.chat_id, user_id: userId, reminder_sent: true, telegram_response: tgRes });
        } else {
          results.push({ chat_id: sub.chat_id, user_id: userId, reminder_sent: false, reason: "Dati odierni già completi" });
        }
        continue;
      }

      // --- 2. MORNING BRIEF (ORE 08:30) ---
      const readyExercises: string[] = [];
      const recoveringExercises: string[] = [];

      const { data: columns } = await supabase
        .from("body_exercise_columns")
        .select("id, name, position")
        .eq("user_id", userId)
        .eq("is_active", true)
        .order("position", { ascending: true });

      const { data: recentWorkouts } = await supabase
        .from("body_workout_entries")
        .select("column_id, date, raw_notation")
        .eq("user_id", userId)
        .order("date", { ascending: false })
        .limit(100);

      const nowMs = new Date(`${todayIso}T08:30:00Z`).getTime();

      if (Array.isArray(columns) && columns.length > 0) {
        for (const col of columns) {
          const latest = (recentWorkouts || []).find(
            (w) => w.column_id === col.id && w.raw_notation && String(w.raw_notation).trim() !== "",
          );
          if (!latest) {
            readyExercises.push(`${col.name} (fresco)`);
            continue;
          }
          const lastMs = new Date(`${latest.date}T08:30:00Z`).getTime();
          const diffDays = Math.round((nowMs - lastMs) / (1000 * 60 * 60 * 24));
          if (diffDays >= 2) {
            readyExercises.push(`${col.name} (recuperato da ${diffDays}gg)`);
          } else {
            recoveringExercises.push(`${col.name} (${diffDays}gg fa)`);
          }
        }
      }

      const { data: quotes } = await supabase
        .from("quotes")
        .select("id")
        .eq("user_id", userId)
        .eq("is_deleted", false)
        .in("status", ["inviato", "bozza"]);
      const pendingQuotesCount = quotes?.length || 0;

      const { data: todos } = await supabase
        .from("todos")
        .select("id, priority")
        .eq("user_id", userId)
        .eq("is_deleted", false)
        .eq("is_completed", false);
      const urgentTodosCount = (todos || []).filter((t) => t.priority === "urgente" || t.priority === "alta").length;

      const muscleLine =
        readyExercises.length > 0
          ? `🏋️ <b>Recupero Muscolare (Finestra 48-72h):</b> ${esc(readyExercises.slice(0, 4).join(", "))} al 100%.`
          : `🏋️ <b>Recupero Muscolare:</b> Sessioni recenti registrate (${esc(recoveringExercises.join(", ") || "Riposo attivo consigliato")}).`;

      const workLine =
        pendingQuotesCount > 0 || urgentTodosCount > 0
          ? `💼 <b>Lavoro:</b> ${pendingQuotesCount} preventiv${pendingQuotesCount === 1 ? "o" : "i"} da verificare • ${urgentTodosCount} task ad alta priorità.`
          : `💼 <b>Lavoro:</b> Nessuna scadenza critica pendente oggi.`;

      const briefMessage = [
        `🌅 <b>Buongiorno${greetPrefix}! Briefing di oggi:</b>`,
        "",
        muscleLine,
        workLine,
        "",
        "<i>Invia una nota vocale o un messaggio quando vuoi per aggiornare Body o Second Brain.</i>",
      ].join("\n");

      const tgRes = await sendTelegramPush(botToken, sub.chat_id, briefMessage);
      results.push({
        chat_id: sub.chat_id,
        user_id: userId,
        ready_exercises: readyExercises,
        pending_quotes: pendingQuotesCount,
        urgent_todos: urgentTodosCount,
        telegram_response: tgRes,
      });
    }

    return new Response(
      JSON.stringify({
        ok: true,
        action,
        sent: results.length,
        results,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Errore interno telegram-proactive";
    return new Response(
      JSON.stringify({ ok: false, error: message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
