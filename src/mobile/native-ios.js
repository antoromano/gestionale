// src/mobile/native-ios.js
// Bridge per Capacitor iOS + gestione universale tastiera via window.visualViewport.
// Imposta --m-vv-h su :root (altezza reale visibile) e body.ios-kb-open senza mai
// sottrarre --ios-kb-h da 100dvh (evita il doppio calcolo con Keyboard.resize: "body").

import { Capacitor } from '@capacitor/core';

let viewportBound = false;
let nativeKbOpen = false;

export function isNativeIos() {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
  } catch {
    return false;
  }
}

function isEditableFocused() {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function bindVisualViewport() {
  if (viewportBound || typeof window === 'undefined' || !document?.documentElement) return;
  viewportBound = true;

  const root = document.documentElement;
  let baselineHeight = Math.max(window.innerHeight || 0, window.visualViewport?.height || 0);

  const syncViewport = () => {
    const vv = window.visualViewport;
    const h = vv ? Math.round(vv.height) : Math.round(window.innerHeight || 0);
    if (h > 0) {
      root.style.setProperty('--m-vv-h', `${h}px`);
    }

    if (!nativeKbOpen && h > baselineHeight) {
      baselineHeight = h;
    }

    const shrink = Math.max(baselineHeight, window.innerHeight || 0) - h;
    const kbDetected = nativeKbOpen || (shrink > 120 && isEditableFocused());
    document.body.classList.toggle('ios-kb-open', kbDetected);
  };

  syncViewport();

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewport);
    window.visualViewport.addEventListener('scroll', syncViewport);
  }
  window.addEventListener('resize', () => {
    if (!nativeKbOpen && !isEditableFocused()) {
      baselineHeight = Math.max(window.innerHeight || 0, window.visualViewport?.height || 0);
    }
    syncViewport();
  });
  window.addEventListener('orientationchange', () => {
    baselineHeight = 0;
    setTimeout(() => {
      baselineHeight = Math.max(window.innerHeight || 0, window.visualViewport?.height || 0);
      syncViewport();
    }, 220);
  });
  document.addEventListener('focusin', () => setTimeout(syncViewport, 80));
  document.addEventListener('focusout', () => setTimeout(syncViewport, 120));

  return syncViewport;
}

export async function initNativeIos() {
  const syncViewport = bindVisualViewport();
  if (!isNativeIos()) return;

  document.body.classList.add('is-native-ios');

  try {
    const { StatusBar, Style } = await import('@capacitor/status-bar');
    await StatusBar.setStyle({ style: Style.Light });
    await StatusBar.setBackgroundColor({ color: '#F2F2F7' });
  } catch {
    /* StatusBar non disponibile in ambiente test/web */
  }

  try {
    const { Keyboard } = await import('@capacitor/keyboard');
    await Keyboard.setAccessoryBarVisible({ isVisible: true }).catch(() => {});
    Keyboard.addListener('keyboardWillShow', () => {
      nativeKbOpen = true;
      document.body.classList.add('ios-kb-open');
      syncViewport?.();
    });
    Keyboard.addListener('keyboardDidShow', () => {
      nativeKbOpen = true;
      document.body.classList.add('ios-kb-open');
      syncViewport?.();
    });
    Keyboard.addListener('keyboardWillHide', () => {
      nativeKbOpen = false;
      document.body.classList.remove('ios-kb-open');
      syncViewport?.();
    });
    Keyboard.addListener('keyboardDidHide', () => {
      nativeKbOpen = false;
      document.body.classList.remove('ios-kb-open');
      syncViewport?.();
    });
  } catch {
    /* Keyboard plugin non disponibile */
  }
}
