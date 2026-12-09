// src/mobile/native-ios.js
// Bridge opzionale per Capacitor iOS (nessun effetto su Web / PWA).

import { Capacitor } from '@capacitor/core';

export function isNativeIos() {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
  } catch {
    return false;
  }
}

export async function initNativeIos() {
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
    Keyboard.addListener('keyboardWillShow', () => document.body.classList.add('ios-kb-open'));
    Keyboard.addListener('keyboardWillHide', () => document.body.classList.remove('ios-kb-open'));
  } catch {
    /* Keyboard plugin non disponibile */
  }
}
