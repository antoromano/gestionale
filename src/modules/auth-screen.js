// src/modules/auth-screen.js
// Schermata di autenticazione multi-utente: Accedi, Crea account (con verifica email),
// Password dimenticata e Imposta nuova password (PASSWORD_RECOVERY).

import {
  signIn,
  signUp,
  resendConfirmationEmail,
  resetPassword,
  updatePassword,
  getSession,
} from '../services/auth.js';
import { escapeHtml } from '../utils/formatters.js';

export function showAuthScreen({ onSuccess, initialMode = 'login', initialEmail = '' }) {
  let root = document.getElementById('auth-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'auth-root';
    document.body.appendChild(root);
  }

  let mode = initialMode; // 'login' | 'register' | 'verify_email' | 'forgot_password' | 'reset_password'
  let pendingEmail = initialEmail;

  const render = ({ error = '', info = '' } = {}) => {
    if (mode === 'verify_email') {
      root.innerHTML = `
        <div class="auth-screen">
          <div class="auth-card" id="auth-verify-card">
            <div class="auth-logo" aria-hidden="true">G</div>
            <h1 class="auth-title">Verifica la tua email</h1>
            <p class="auth-sub">
              Abbiamo inviato un link di conferma a <strong>${escapeHtml(pendingEmail)}</strong>.
              Apri l'email e clicca il link per attivare il tuo account, poi torna qui per accedere.
            </p>
            <div class="auth-info" role="status" ${info ? '' : 'hidden'}>${escapeHtml(info)}</div>
            <div class="auth-error" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error)}</div>
            <button class="auth-submit" type="button" id="auth-resend-btn">Reinvia email</button>
            <button class="auth-switch" type="button" id="auth-back-login">Torna all'accesso</button>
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

      root.querySelector('#auth-back-login').addEventListener('click', () => {
        mode = 'login';
        render();
      });
      return;
    }

    if (mode === 'forgot_password') {
      root.innerHTML = `
        <div class="auth-screen">
          <form class="auth-card" id="auth-forgot-form" novalidate>
            <div class="auth-logo" aria-hidden="true">G</div>
            <h1 class="auth-title">Recupera password</h1>
            <p class="auth-sub">Inserisci la tua email: ti invieremo un link per impostare una nuova password.</p>

            <label class="auth-label" for="auth-email">Email</label>
            <input id="auth-email" class="auth-input" type="email" autocomplete="email" required value="${escapeHtml(pendingEmail)}" placeholder="nome@esempio.it" />

            <div class="auth-info" role="status" ${info ? '' : 'hidden'}>${escapeHtml(info)}</div>
            <div class="auth-error" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error)}</div>

            <button class="auth-submit" type="submit" id="auth-submit">Invia link di recupero</button>
            <button class="auth-switch" type="button" id="auth-back-login">Torna all'accesso</button>
          </form>
        </div>`;

      root.querySelector('#auth-email')?.focus();
      root.querySelector('#auth-back-login').addEventListener('click', () => {
        mode = 'login';
        render();
      });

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
          render({ info: 'Se l\'indirizzo è registrato, riceverai a breve un link per reimpostare la password.' });
        } catch (err) {
          render({ error: err.message });
        }
      });
      return;
    }

    if (mode === 'reset_password') {
      root.innerHTML = `
        <div class="auth-screen">
          <form class="auth-card" id="auth-reset-form" novalidate>
            <div class="auth-logo" aria-hidden="true">G</div>
            <h1 class="auth-title">Imposta nuova password</h1>
            <p class="auth-sub">Scegli una nuova password di almeno 6 caratteri per il tuo account.</p>

            <label class="auth-label" for="auth-new-password">Nuova password</label>
            <input id="auth-new-password" class="auth-input" type="password" autocomplete="new-password" required minlength="6" placeholder="Almeno 6 caratteri" />

            <label class="auth-label" for="auth-confirm-password">Conferma nuova password</label>
            <input id="auth-confirm-password" class="auth-input" type="password" autocomplete="new-password" required minlength="6" placeholder="Ripeti la password" />

            <div class="auth-info" role="status" ${info ? '' : 'hidden'}>${escapeHtml(info)}</div>
            <div class="auth-error" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error)}</div>

            <button class="auth-submit" type="submit" id="auth-submit">Salva nuova password</button>
            <button class="auth-switch" type="button" id="auth-back-login">Torna all'accesso</button>
          </form>
        </div>`;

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

    const isLogin = mode === 'login';
    root.innerHTML = `
      <div class="auth-screen">
        <form class="auth-card" id="auth-form" novalidate>
          <div class="auth-logo" aria-hidden="true">G</div>
          <h1 class="auth-title">${isLogin ? 'Bentornato' : 'Crea il tuo account'}</h1>
          <p class="auth-sub">${isLogin
            ? 'Accedi per sincronizzare il tuo spazio di lavoro su ogni dispositivo.'
            : 'Crea il tuo spazio personale sincronizzato in cloud in totale isolamento.'}</p>

          <label class="auth-label" for="auth-email">Email</label>
          <input id="auth-email" class="auth-input" type="email" autocomplete="email" required value="${escapeHtml(pendingEmail)}" placeholder="nome@esempio.it" />

          <label class="auth-label" for="auth-password">Password</label>
          <input id="auth-password" class="auth-input" type="password" autocomplete="${isLogin ? 'current-password' : 'new-password'}" required minlength="6" placeholder="Almeno 6 caratteri" />

          ${isLogin ? '' : `
            <label class="auth-label" for="auth-password-confirm">Conferma password</label>
            <input id="auth-password-confirm" class="auth-input" type="password" autocomplete="new-password" required minlength="6" placeholder="Ripeti la password" />
          `}

          <div class="auth-info" role="status" ${info ? '' : 'hidden'}>${escapeHtml(info)}</div>
          <div class="auth-error" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error)}</div>

          <button class="auth-submit" type="submit" id="auth-submit">${isLogin ? 'Accedi' : 'Crea account'}</button>

          <div class="auth-links">
            ${isLogin ? '<button class="auth-switch" type="button" id="auth-forgot">Password dimenticata?</button>' : ''}
            <button class="auth-switch" type="button" id="auth-switch">${isLogin ? 'Non hai un account? Crea account' : 'Hai già un account? Accedi'}</button>
          </div>
        </form>
      </div>`;

    const form = root.querySelector('#auth-form');
    root.querySelector('#auth-switch').addEventListener('click', () => {
      pendingEmail = root.querySelector('#auth-email')?.value.trim() || pendingEmail;
      mode = isLogin ? 'register' : 'login';
      render();
    });
    root.querySelector('#auth-forgot')?.addEventListener('click', () => {
      pendingEmail = root.querySelector('#auth-email')?.value.trim() || pendingEmail;
      mode = 'forgot_password';
      render();
    });
    root.querySelector('#auth-email')?.focus();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = root.querySelector('#auth-email').value.trim();
      const password = root.querySelector('#auth-password').value;
      pendingEmail = email;

      if (!email || !password) return render({ error: 'Inserisci email e password.' });
      if (!isLogin) {
        if (password.length < 6) return render({ error: 'La password deve avere almeno 6 caratteri.' });
        const confirmPw = root.querySelector('#auth-password-confirm')?.value || '';
        if (password !== confirmPw) return render({ error: 'Le due password non coincidono.' });
      }

      const btn = root.querySelector('#auth-submit');
      btn.disabled = true;
      btn.textContent = isLogin ? 'Accesso in corso…' : 'Creazione account…';
      try {
        if (isLogin) {
          const session = await signIn(email, password);
          onSuccess(session);
        } else {
          const res = await signUp(email, password);
          if (res.session) {
            onSuccess(res.session);
          } else {
            mode = 'verify_email';
            render();
          }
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
