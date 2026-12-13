// src/mobile/haptics.js
// Wrapper sicuro per @capacitor/haptics su iOS nativo (no-op silenzioso su Web / PWA / Vitest).

import { Capacitor } from '@capacitor/core';

let cachedPlugin = null;
let pluginLoadFailed = false;

async function getHaptics() {
  if (pluginLoadFailed) return null;
  if (cachedPlugin) return cachedPlugin;
  try {
    if (!Capacitor.isNativePlatform()) return null;
    const mod = await import('@capacitor/haptics');
    cachedPlugin = mod;
    return mod;
  } catch {
    pluginLoadFailed = true;
    return null;
  }
}

/** Feedback leggero: cambio tab, apertura sottomenu, selezione picker, spunta to-do. */
export function hapticLight() {
  getHaptics()
    .then(mod => mod?.Haptics?.impact({ style: mod.ImpactStyle.Light }))
    .catch(() => {});
}

/** Feedback di successo: salvataggio form, creazione o ripristino elemento. */
export function hapticSuccess() {
  getHaptics()
    .then(mod => mod?.Haptics?.notification({ type: mod.NotificationType.Success }))
    .catch(() => {});
}

/** Feedback di avviso/attenzione: eliminazione, svuota cestino, azione distruttiva. */
export function hapticWarning() {
  getHaptics()
    .then(mod => mod?.Haptics?.notification({ type: mod.NotificationType.Warning }))
    .catch(() => {});
}
