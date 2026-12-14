// src/modules/auth-screen.js
// Schermate iniziali di autenticazione: Benvenuto, Accedi, Registrati,
// Verifica email, Password dimenticata e Imposta nuova password (PASSWORD_RECOVERY).

import {
  signIn,
  signUp,
  resendConfirmationEmail,
  resetPassword,
  updatePassword,
  getSession,
} from '../services/auth.js';
import { escapeHtml } from '../utils/formatters.js';

const ICONS = {
  back: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>`,
  user: `<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 12a4.5 4.5 0 1 0-4.5-4.5A4.5 4.5 0 0 0 12 12Zm0 2.25c-4.2 0-7.5 2.1-7.5 4.5V20a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-1.25c0-2.4-3.3-4.5-7.5-4.5Z"/></svg>`,
  mail: `<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 0 1.5 8v8A2.5 2.5 0 0 0 4 18.5h16a2.5 2.5 0 0 0 2.5-2.5V8A2.5 2.5 0 0 0 20 5.5H4Zm0 1.8 8 5.2 8-5.2V8l-8 5.2L4 8v-.7Z"/></svg>`,
  lock: `<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17 10h-1V7.5a4 4 0 0 0-8 0V10H7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2Zm-7-2.5a2 2 0 0 1 4 0V10h-4V7.5Z"/></svg>`,
  eye: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8" fill="currentColor" stroke="none"/></svg>`,
  eyeOff: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 18.5c-6.4 0-10-6.5-10-6.5a19.7 19.7 0 0 1 5.06-5.28"/><path d="M9.9 5.74A10.5 10.5 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a19.8 19.8 0 0 1-3.16 4.19"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`,
  check: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`,
  leafAccent: `<svg class="auth-leaf-accent" viewBox="0 0 90 90" fill="none" aria-hidden="true">
    <path d="M88 58C64 52 46 38 38 14C56 18 76 34 88 58Z" fill="#4E7A56" fill-opacity="0.92"/>
    <path d="M88 58C68 50 52 38 38 14" stroke="#2D4F35" stroke-width="1.3" stroke-linecap="round" stroke-opacity="0.45"/>
    <path d="M84 62C62 60 44 64 26 76C42 78 64 74 84 62Z" fill="#3B6343" fill-opacity="0.88"/>
    <path d="M84 62C64 64 46 68 26 76" stroke="#1E3824" stroke-width="1.2" stroke-linecap="round" stroke-opacity="0.4"/>
  </svg>`,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function wirePasswordToggles(root) {
  root.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = root.querySelector(`#${targetId}`);
      if (!input) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.innerHTML = showing ? ICONS.eye : ICONS.eyeOff;
      btn.setAttribute('aria-label', showing ? 'Mostra password' : 'Nascondi password');
    });
  });
}

function wireEmailValidityCheck(root) {
  const emailInput = root.querySelector('#auth-email');
  const checkBadge = root.querySelector('#auth-email-check');
  if (!emailInput || !checkBadge) return;
  const sync = () => {
    checkBadge.classList.toggle('is-valid', EMAIL_RE.test(emailInput.value.trim()));
  };
  emailInput.addEventListener('input', sync);
  sync();
}

export function showAuthScreen({ onSuccess, initialMode = 'welcome', initialEmail = '' }) {
  let root = document.getElementById('auth-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'auth-root';
    document.body.appendChild(root);
  }

  let mode = initialMode; // 'welcome' | 'login' | 'register' | 'verify_email' | 'forgot_password' | 'reset_password'
  let pendingEmail = initialEmail;
  let pendingName = '';
  let rememberMe = true;

  const render = ({ error = '', info = '' } = {}) => {
    if (mode === 'welcome') {
      root.innerHTML = `
        <div class="auth-screen">
          <div class="auth-shell auth-shell--welcome">
            <div class="auth-welcome-bg" aria-hidden="true"></div>
            <div class="auth-welcome-scrim" aria-hidden="true"></div>
            <div class="auth-welcome-content">
              <div class="auth-welcome-hero">
                <h1 class="auth-welcome-title">Tutto il tuo<br/>lavoro, in un<br/>unico posto</h1>
              </div>
              <div class="auth-welcome-actions">
                <button class="auth-btn-glass" type="button" id="auth-go-login">Accedi</button>
                <button class="auth-btn-ghost" type="button" id="auth-go-register">Crea un account</button>
              </div>
            </div>
          </div>
        </div>`;

      root.querySelector('#auth-go-login').addEventListener('click', () => {
        mode = 'login';
        render();
      });
      root.querySelector('#auth-go-register').addEventListener('click', () => {
        mode = 'register';
        render();
      });
      return;
    }

    if (mode === 'verify_email') {
      root.innerHTML = `
        <div class="auth-screen">
          <div class="auth-shell auth-shell--light" id="auth-verify-card">
            <div class="auth-topbar">
              <button class="auth-back-btn" type="button" id="auth-back-login" aria-label="Torna indietro">${ICONS.back}</button>
            </div>
            ${ICONS.leafAccent}
            <div class="auth-body auth-body--centered">
              <div class="auth-header">
                <h1 class="auth-title">Verifica email</h1>
                <p class="auth-sub">
                  Abbiamo inviato un link di conferma a <strong>${escapeHtml(pendingEmail)}</strong>.
                  Apri la tua casella di posta e clicca il link per attivare l'account.
                </p>
              </div>
              <div class="auth-info" role="status" ${info ? '' : 'hidden'}>${escapeHtml(info)}</div>
              <div class="auth-error" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error)}</div>
              <button class="auth-submit" type="button" id="auth-resend-btn">Reinvia email</button>
              <p class="auth-footer">
                Già confermato?
                <button class="auth-inline-link" type="button" id="auth-back-login-link">Accedi</button>
              </p>
            </div>
          </div>
        </div>`;

      root.querySelector('#auth-resend-btn').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Invio in corso…';
        try {
          await resendConfirmationEmail(pendingEmail);
          render({ info: 'Email di conferma inviata di nuovo. Controlla anche la cartella spam.' });
        } catch (err) {
          render({ error: err.message });
        }
      });

      const goLogin = () => {
        mode = 'login';
        render();
      };
      root.querySelector('#auth-back-login').addEventListener('click', goLogin);
      root.querySelector('#auth-back-login-link').addEventListener('click', goLogin);
      return;
    }

    if (mode === 'forgot_password') {
      root.innerHTML = `
        <div class="auth-screen">
          <form class="auth-shell auth-shell--light" id="auth-forgot-form" novalidate>
            <div class="auth-topbar">
              <button class="auth-back-btn" type="button" id="auth-back-login" aria-label="Torna indietro">${ICONS.back}</button>
            </div>
            ${ICONS.leafAccent}
            <div class="auth-body">
              <div class="auth-header">
                <h1 class="auth-title">Recupera password</h1>
                <p class="auth-sub">Inserisci la tua email per ricevere il link di ripristino</p>
              </div>

              <div class="auth-fields">
                <div class="auth-field">
                  <span class="auth-field-icon">${ICONS.mail}</span>
                  <input id="auth-email" class="auth-input" type="email" autocomplete="email" required value="${escapeHtml(pendingEmail)}" placeholder="nome@esempio.it" aria-label="Email" />
                  <span class="auth-field-check" id="auth-email-check" aria-hidden="true">${ICONS.check}</span>
                </div>
              </div>

              <div class="auth-info" role="status" ${info ? '' : 'hidden'}>${escapeHtml(info)}</div>
              <div class="auth-error" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error)}</div>

              <button class="auth-submit" type="submit" id="auth-submit">Invia link di recupero</button>

              <p class="auth-footer">
                Ricordi la password?
                <button class="auth-inline-link" type="button" id="auth-back-login-link">Accedi</button>
              </p>
            </div>
          </form>
        </div>`;

      wireEmailValidityCheck(root);
      root.querySelector('#auth-email')?.focus();
      const goLogin = () => {
        mode = 'login';
        render();
      };
      root.querySelector('#auth-back-login').addEventListener('click', goLogin);
      root.querySelector('#auth-back-login-link').addEventListener('click', goLogin);

      root.querySelector('#auth-forgot-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = root.querySelector('#auth-email').value.trim();
        pendingEmail = email;
        if (!email) return render({ error: 'Inserisci il tuo indirizzo email.' });

        const btn = root.querySelector('#auth-submit');
        btn.disabled = true;
        btn.textContent = 'Invio in corso…';
        try {
          await resetPassword(email);
          render({ info: "Se l'indirizzo è registrato, riceverai a breve un link per reimpostare la password." });
        } catch (err) {
          render({ error: err.message });
        }
      });
      return;
    }

    if (mode === 'reset_password') {
      root.innerHTML = `
        <div class="auth-screen">
          <form class="auth-shell auth-shell--light" id="auth-reset-form" novalidate>
            <div class="auth-topbar">
              <button class="auth-back-btn" type="button" id="auth-back-login" aria-label="Torna indietro">${ICONS.back}</button>
            </div>
            ${ICONS.leafAccent}
            <div class="auth-body">
              <div class="auth-header">
                <h1 class="auth-title">Nuova password</h1>
                <p class="auth-sub">Scegli una nuova password di almeno 6 caratteri</p>
              </div>

              <div class="auth-fields">
                <div class="auth-field">
                  <span class="auth-field-icon">${ICONS.lock}</span>
                  <input id="auth-new-password" class="auth-input" type="password" autocomplete="new-password" required minlength="6" placeholder="Nuova password" aria-label="Nuova password" />
                  <button class="auth-eye-btn" type="button" data-toggle-password="auth-new-password" aria-label="Mostra password">${ICONS.eye}</button>
                </div>
                <div class="auth-field">
                  <span class="auth-field-icon">${ICONS.lock}</span>
                  <input id="auth-confirm-password" class="auth-input" type="password" autocomplete="new-password" required minlength="6" placeholder="Conferma nuova password" aria-label="Conferma nuova password" />
                  <button class="auth-eye-btn" type="button" data-toggle-password="auth-confirm-password" aria-label="Mostra password">${ICONS.eye}</button>
                </div>
              </div>

              <div class="auth-info" role="status" ${info ? '' : 'hidden'}>${escapeHtml(info)}</div>
              <div class="auth-error" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error)}</div>

              <button class="auth-submit" type="submit" id="auth-submit">Salva nuova password</button>
            </div>
          </form>
        </div>`;

      wirePasswordToggles(root);
      root.querySelector('#auth-new-password')?.focus();
      root.querySelector('#auth-back-login').addEventListener('click', () => {
        mode = 'login';
        render();
      });

      root.querySelector('#auth-reset-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const pw = root.querySelector('#auth-new-password').value;
        const confirmPw = root.querySelector('#auth-confirm-password').value;
        if (!pw || pw.length < 6) return render({ error: 'La password deve avere almeno 6 caratteri.' });
        if (pw !== confirmPw) return render({ error: 'Le due password non coincidono.' });

        const btn = root.querySelector('#auth-submit');
        btn.disabled = true;
        btn.textContent = 'Aggiornamento…';
        try {
          await updatePassword(pw);
          const session = await getSession();
          if (session) {
            onSuccess(session);
          } else {
            mode = 'login';
            render({ info: 'Password aggiornata. Ora puoi accedere con la nuova password.' });
          }
        } catch (err) {
          render({ error: err.message });
        }
      });
      return;
    }

    if (mode === 'login') {
      root.innerHTML = `
        <div class="auth-screen">
          <form class="auth-shell auth-shell--login" id="auth-form" novalidate>
            <div class="auth-wave-hero">
              <div class="auth-wave-bg" aria-hidden="true"></div>
              <div class="auth-topbar auth-topbar--over-hero">
                <button class="auth-back-btn auth-back-btn--light" type="button" id="auth-back-welcome" aria-label="Torna indietro">${ICONS.back}</button>
              </div>
              <svg class="auth-wave-cutout" viewBox="0 0 390 64" preserveAspectRatio="none" aria-hidden="true">
                <path d="M0,48 C95,62 215,6 390,14 L390,64 L0,64 Z" fill="#FFFFFF"/>
              </svg>
            </div>

            <div class="auth-body auth-body--login">
              ${ICONS.leafAccent}
              <div class="auth-header">
                <h1 class="auth-title">Bentornato</h1>
                <p class="auth-sub">Accedi al tuo account</p>
              </div>

              <div class="auth-fields">
                <div class="auth-field">
                  <span class="auth-field-icon">${ICONS.mail}</span>
                  <input id="auth-email" class="auth-input" type="email" autocomplete="email" required value="${escapeHtml(pendingEmail)}" placeholder="Email" aria-label="Email" />
                  <span class="auth-field-check" id="auth-email-check" aria-hidden="true">${ICONS.check}</span>
                </div>

                <div class="auth-field">
                  <span class="auth-field-icon">${ICONS.lock}</span>
                  <input id="auth-password" class="auth-input" type="password" autocomplete="current-password" required minlength="6" placeholder="Password" aria-label="Password" />
                  <button class="auth-eye-btn" type="button" data-toggle-password="auth-password" aria-label="Mostra password">${ICONS.eye}</button>
                </div>
              </div>

              <div class="auth-meta-row">
                <label class="auth-remember">
                  <input type="checkbox" id="auth-remember" ${rememberMe ? 'checked' : ''} />
                  <span class="auth-remember-box" aria-hidden="true">${ICONS.check}</span>
                  <span>Ricordami</span>
                </label>
                <button class="auth-forgot-link" type="button" id="auth-forgot">Password dimenticata?</button>
              </div>

              <div class="auth-info" role="status" ${info ? '' : 'hidden'}>${escapeHtml(info)}</div>
              <div class="auth-error" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error)}</div>

              <div class="auth-cta-stack">
                <button class="auth-submit" type="submit" id="auth-submit">Accedi</button>
                <p class="auth-footer">
                  Non hai un account?
                  <button class="auth-inline-link" type="button" id="auth-switch">Registrati</button>
                </p>
              </div>
            </div>
          </form>
        </div>`;

      wirePasswordToggles(root);
      wireEmailValidityCheck(root);

      root.querySelector('#auth-remember')?.addEventListener('change', (ev) => {
        rememberMe = ev.currentTarget.checked;
      });
      root.querySelector('#auth-back-welcome').addEventListener('click', () => {
        pendingEmail = root.querySelector('#auth-email')?.value.trim() || pendingEmail;
        mode = 'welcome';
        render();
      });
      root.querySelector('#auth-switch').addEventListener('click', () => {
        pendingEmail = root.querySelector('#auth-email')?.value.trim() || pendingEmail;
        mode = 'register';
        render();
      });
      root.querySelector('#auth-forgot').addEventListener('click', () => {
        pendingEmail = root.querySelector('#auth-email')?.value.trim() || pendingEmail;
        mode = 'forgot_password';
        render();
      });

      root.querySelector('#auth-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = root.querySelector('#auth-email').value.trim();
        const password = root.querySelector('#auth-password').value;
        pendingEmail = email;

        if (!email || !password) return render({ error: 'Inserisci email e password.' });

        const btn = root.querySelector('#auth-submit');
        btn.disabled = true;
        btn.textContent = 'Accesso in corso…';
        try {
          const session = await signIn(email, password);
          onSuccess(session);
        } catch (err) {
          render({ error: err.message });
        }
      });
      return;
    }

    // mode === 'register'
    root.innerHTML = `
      <div class="auth-screen">
        <form class="auth-shell auth-shell--light" id="auth-form" novalidate>
          <div class="auth-topbar">
            <button class="auth-back-btn" type="button" id="auth-back-welcome" aria-label="Torna indietro">${ICONS.back}</button>
          </div>
          ${ICONS.leafAccent}

          <div class="auth-body">
            <div class="auth-header">
              <h1 class="auth-title">Registrati</h1>
              <p class="auth-sub">Crea il tuo nuovo account</p>
            </div>

            <div class="auth-fields">
              <div class="auth-field">
                <span class="auth-field-icon">${ICONS.user}</span>
                <input id="auth-name" class="auth-input" type="text" autocomplete="name" value="${escapeHtml(pendingName)}" placeholder="Nome completo" aria-label="Nome completo" />
              </div>

              <div class="auth-field">
                <span class="auth-field-icon">${ICONS.mail}</span>
                <input id="auth-email" class="auth-input" type="email" autocomplete="email" required value="${escapeHtml(pendingEmail)}" placeholder="nome@esempio.it" aria-label="Email" />
                <span class="auth-field-check" id="auth-email-check" aria-hidden="true">${ICONS.check}</span>
              </div>

              <div class="auth-field">
                <span class="auth-field-icon">${ICONS.lock}</span>
                <input id="auth-password" class="auth-input" type="password" autocomplete="new-password" required minlength="6" placeholder="Password (min. 6 caratteri)" aria-label="Password" />
                <button class="auth-eye-btn" type="button" data-toggle-password="auth-password" aria-label="Mostra password">${ICONS.eye}</button>
              </div>

              <div class="auth-field">
                <span class="auth-field-icon">${ICONS.lock}</span>
                <input id="auth-password-confirm" class="auth-input" type="password" autocomplete="new-password" required minlength="6" placeholder="Conferma password" aria-label="Conferma password" />
                <button class="auth-eye-btn" type="button" data-toggle-password="auth-password-confirm" aria-label="Mostra password">${ICONS.eye}</button>
              </div>
            </div>

            <div class="auth-info" role="status" ${info ? '' : 'hidden'}>${escapeHtml(info)}</div>
            <div class="auth-error" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error)}</div>

            <div class="auth-cta-stack">
              <button class="auth-submit" type="submit" id="auth-submit">Crea account</button>
              <p class="auth-footer">
                Hai già un account?
                <button class="auth-inline-link" type="button" id="auth-switch">Accedi</button>
              </p>
            </div>
          </div>
        </form>
      </div>`;

    wirePasswordToggles(root);
    wireEmailValidityCheck(root);

    root.querySelector('#auth-back-welcome').addEventListener('click', () => {
      pendingName = root.querySelector('#auth-name')?.value.trim() || pendingName;
      pendingEmail = root.querySelector('#auth-email')?.value.trim() || pendingEmail;
      mode = 'welcome';
      render();
    });
    root.querySelector('#auth-switch').addEventListener('click', () => {
      pendingName = root.querySelector('#auth-name')?.value.trim() || pendingName;
      pendingEmail = root.querySelector('#auth-email')?.value.trim() || pendingEmail;
      mode = 'login';
      render();
    });

    root.querySelector('#auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fullName = root.querySelector('#auth-name')?.value.trim() || '';
      const email = root.querySelector('#auth-email').value.trim();
      const password = root.querySelector('#auth-password').value;
      const confirmPw = root.querySelector('#auth-password-confirm')?.value || '';
      pendingName = fullName;
      pendingEmail = email;

      if (!email || !password) return render({ error: 'Inserisci email e password.' });
      if (password.length < 6) return render({ error: 'La password deve avere almeno 6 caratteri.' });
      if (password !== confirmPw) return render({ error: 'Le due password non coincidono.' });

      const btn = root.querySelector('#auth-submit');
      btn.disabled = true;
      btn.textContent = 'Creazione account…';
      try {
        const res = await signUp(email, password, fullName);
        if (res.session) {
          onSuccess(res.session);
        } else {
          mode = 'verify_email';
          render();
        }
      } catch (err) {
        render({ error: err.message });
      }
    });
  };

  render();
}

export function hideAuthScreen() {
  document.getElementById('auth-root')?.remove();
}
