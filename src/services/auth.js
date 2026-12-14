// src/services/auth.js
// Autenticazione multi-utente su Supabase Auth (Web + Capacitor iOS):
// login, registrazione con verifica email, recupero password, callback deep-link, logout pulito ed eliminazione account.

import { getSupabase } from './supabase.js';
import { store } from './store.js';
import { cloud } from './cloud.js';
import { localCache } from './local-cache.js';
import { isNativeApp } from '../utils/device.js';

export const CAPACITOR_AUTH_REDIRECT_URL = 'it.antoromano.gestionale://auth-callback';

export function getAuthRedirectUrl() {
  if (isNativeApp()) return CAPACITOR_AUTH_REDIRECT_URL;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${window.location.pathname || '/'}`;
  }
  return undefined;
}

function friendly(message = '') {
  if (/invalid login credentials/i.test(message)) return 'Email o password non corretti.';
  if (/email not confirmed/i.test(message)) return 'Conferma prima la tua email usando il link ricevuto nella casella di posta.';
  if (/password should be at least/i.test(message)) return 'La password deve avere almeno 6 caratteri.';
  if (/same password|different from the old password/i.test(message)) return 'Scegli una password diversa da quella precedente.';
  if (/already registered|already exists/i.test(message)) return 'Questa email è già registrata: accedi oppure recupera la password.';
  if (/rate limit|for security purposes/i.test(message)) return 'Troppi tentativi ravvicinati: aspetta un minuto e riprova.';
  if (/failed to fetch|network/i.test(message)) return 'Nessuna connessione a Internet.';
  return message || 'Operazione non riuscita.';
}

export async function getSession() {
  const client = getSupabase();
  if (!client) return null;
  const { data, error } = await client.auth.getSession();
  if (error) return null;
  return data?.session || null;
}

export async function signIn(email, password) {
  const client = getSupabase();
  if (!client) throw new Error('Cloud non configurato.');
  const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw new Error(friendly(error.message));
  return data.session;
}

/**
 * Registrazione multi-utente.
 * NON chiama `signIn()` se `data.session === null` (conferma email attiva): restituisce invece
 * `{ session: null, user, needsEmailConfirmation: true }` così la UI mostra la schermata di verifica email.
 */
export async function signUp(email, password, fullName = '') {
  const client = getSupabase();
  if (!client) throw new Error('Cloud non configurato.');
  const redirectTo = getAuthRedirectUrl();
  const trimmedName = String(fullName || '').trim();
  const options = {};
  if (redirectTo) options.emailRedirectTo = redirectTo;
  if (trimmedName) options.data = { full_name: trimmedName };
  const { data, error } = await client.auth.signUp({
    email: email.trim(),
    password,
    ...(Object.keys(options).length ? { options } : {}),
  });
  if (error) throw new Error(friendly(error.message));
  const session = data?.session || null;
  return {
    session,
    user: data?.user || null,
    needsEmailConfirmation: !session,
  };
}

/** Reinvia l'email di verifica account per un utente che non ha ancora confermato. */
export async function resendConfirmationEmail(email) {
  const client = getSupabase();
  if (!client) throw new Error('Cloud non configurato.');
  const redirectTo = getAuthRedirectUrl();
  const { error } = await client.auth.resend({
    type: 'signup',
    email: email.trim(),
    ...(redirectTo ? { options: { emailRedirectTo: redirectTo } } : {}),
  });
  if (error) throw new Error(friendly(error.message));
  return true;
}

/** Avvia il recupero password via email (supporta redirect Web e deep-link Capacitor). */
export async function resetPassword(email) {
  const client = getSupabase();
  if (!client) throw new Error('Cloud non configurato.');
  const redirectTo = getAuthRedirectUrl();
  const { error } = await client.auth.resetPasswordForEmail(
    email.trim(),
    redirectTo ? { redirectTo } : undefined,
  );
  if (error) throw new Error(friendly(error.message));
  return true;
}

/** Aggiorna la password dell'utente corrente (usato nel flusso PASSWORD_RECOVERY). */
export async function updatePassword(newPassword) {
  const client = getSupabase();
  if (!client) throw new Error('Cloud non configurato.');
  const { data, error } = await client.auth.updateUser({ password: newPassword });
  if (error) throw new Error(friendly(error.message));
  return data?.user || null;
}

/**
 * Gestisce un URL di callback Auth (deep-link Capacitor `appUrlOpen` o URL Web con `?code=` / `#access_token=`).
 * @returns {Promise<{handled: boolean, isRecovery: boolean, session: object|null}>}
 */
export async function handleAuthCallbackUrl(rawUrl) {
  const client = getSupabase();
  if (!client || !rawUrl) return { handled: false, isRecovery: false, session: null };

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return { handled: false, isRecovery: false, session: null };
  }

  const code = url.searchParams.get('code');
  const queryType = url.searchParams.get('type');
  const hashParams = new URLSearchParams(url.hash ? url.hash.replace(/^#/, '') : '');
  const hashType = hashParams.get('type');
  const accessToken = hashParams.get('access_token');
  const refreshToken = hashParams.get('refresh_token');
  const isRecovery = queryType === 'recovery' || hashType === 'recovery';

  if (code && typeof client.auth.exchangeCodeForSession === 'function') {
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    if (error) throw new Error(friendly(error.message));
    return { handled: true, isRecovery, session: data?.session || null };
  }

  if (accessToken && refreshToken && typeof client.auth.setSession === 'function') {
    const { data, error } = await client.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (error) throw new Error(friendly(error.message));
    return { handled: true, isRecovery, session: data?.session || null };
  }

  return { handled: false, isRecovery, session: null };
}

/**
 * Elimina definitivamente l'account autenticato e tutti i suoi dati + file Storage
 * (Apple App Store Guideline 5.1.1(v)).
 */
export async function deleteAccount() {
  const client = getSupabase();
  if (!client) throw new Error('Cloud non configurato.');

  let edgeMissing = false;
  if (client.functions?.invoke) {
    const { data, error } = await client.functions.invoke('delete-account', { body: {} });
    if (!error && data?.ok !== false) {
      return data || { ok: true };
    }
    const msg = String(error?.message || data?.error || '');
    if (/not found|404/i.test(msg)) {
      edgeMissing = true;
    } else if (error || data?.ok === false) {
      throw new Error(friendly(msg || 'Impossibile eliminare l\'account.'));
    }
  } else {
    edgeMissing = true;
  }

  if (edgeMissing && typeof client.rpc === 'function') {
    const { error } = await client.rpc('delete_my_account');
    if (error) throw new Error(friendly(error.message));
    return { ok: true, via: 'rpc' };
  }

  throw new Error('Servizio eliminazione account non disponibile.');
}

export async function signOut() {
  const client = getSupabase();
  if (client) await client.auth.signOut();
}

/**
 * Logout sicuro multi-utente:
 * ferma `cloud`, svuota/pulisce le code IndexedDB dell'utente uscito, azzera `store.data` in memoria
 * SENZA invocare `save()` né `allowBulkDelete()`, poi disconnette Supabase Auth.
 */
export async function performCleanSignOut({ clearUserCache = false } = {}) {
  const uid = store.currentUserId || cloud.userId;
  cloud.stop();
  if (uid) {
    if (clearUserCache) {
      await localCache.clearUser(uid);
    } else {
      await localCache.flush(uid).catch(() => {});
      localCache.cancelPending(uid);
    }
  }
  store.resetInMemory();
  try {
    await signOut();
  } catch {
    /* sessione già revocata (es. dopo eliminazione account) */
  }
}

export function onAuthChange(callback) {
  const client = getSupabase();
  if (!client) return () => {};
  const { data } = client.auth.onAuthStateChange((event, session) => callback(event, session));
  return () => data?.subscription?.unsubscribe?.();
}
