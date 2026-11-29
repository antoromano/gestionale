// src/modules/help.js
// Guida Interattiva, Scorciatoie Tastiera macOS & FAQ per Sviluppatori Freelance

import { icon } from '../utils/icons.js';

export function renderHelp(container) {
  container.innerHTML = `
    <div class="max-w-prose">
      <div class="card help-header-card">
        <div class="cluster-sm mb-2">
          <span class="text-accent">${icon('help', 20)}</span>
          <h2 class="text-lg font-bold text-primary">Guida Rapida & Architettura del Sistema</h2>
        </div>
        <p class="text-base text-secondary">
          Workspace nativo progettato per <strong>Ingegneri Informatici e Sviluppatori Freelance</strong>.
          Consulta le scorciatoie rapide da tastiera e apri ciascuna sezione per i dettagli operativi.
        </p>

        <div class="grid-4 mt-4 pt-3 border-top-subtle">
          <div class="surface-box">
            <div class="row-between">
              <span class="text-sm font-semibold text-primary">Quick Inbox</span>
              <kbd class="kbd-hint">⌘K</kbd>
            </div>
            <div class="text-xs text-tertiary mt-1">Cattura note o comandi rapidi nella barra in alto</div>
          </div>
          <div class="surface-box">
            <div class="row-between">
              <span class="text-sm font-semibold text-primary">Inspector IA</span>
              <kbd class="kbd-hint">⌘J</kbd>
            </div>
            <div class="text-xs text-tertiary mt-1">Apre o chiude il pannello laterale AI non bloccante</div>
          </div>
          <div class="surface-box">
            <div class="row-between">
              <span class="text-sm font-semibold text-primary">Sidebar</span>
              <kbd class="kbd-hint">⌘\\</kbd>
            </div>
            <div class="text-xs text-tertiary mt-1">Mostra o nasconde la barra laterale per focus massimo</div>
          </div>
          <div class="surface-box">
            <div class="row-between">
              <span class="text-sm font-semibold text-primary">Chiudi pannello</span>
              <kbd class="kbd-hint">Esc</kbd>
            </div>
            <div class="text-xs text-tertiary mt-1">Chiude popover, modali attive o l'Inspector IA</div>
          </div>
        </div>
      </div>

      <!-- 1. Second Brain Tri-Layer & 3D Graph -->
      <details class="ux-guide-callout" open>
        <summary>
          <span>${icon('brain', 15)} <span>1. Second Brain: Architettura Cognitiva Tri-Layer Ibrida & Grafo 3D</span></span>
          <span class="badge badge-blue mono">pgvector • Mem0 • 3D GraphRAG</span>
        </summary>
        <div class="callout-body">
          <p class="mb-3">
            Il tuo <strong>Second Brain</strong> organizza automaticamente ogni informazione (tecnica, clienti, salute/allenamento, regole) su <strong>3 livelli cognitivi sincronizzati</strong> dentro PostgreSQL:
          </p>
          <div class="grid-3">
            <div class="surface-box">
              <div class="font-semibold text-base text-primary mb-2">1. Livello Semantico (pgvector)</div>
              <div class="text-sm text-secondary">
                Archivia appunti e fonti con <strong>embedding vettoriali</strong> e tag GIN per ritrovare concetti per significato.
              </div>
            </div>
            <div class="surface-box">
              <div class="font-semibold text-base text-primary mb-2">2. Livello Fatti Atomici (Mem0)</div>
              <div class="text-sm text-secondary">
                Estrae coppie <code class="code-inline">(Soggetto, Chiave, Valore)</code>. Quando un valore cambia, <strong>storicizza il vecchio stato</strong> e attiva il nuovo.
              </div>
            </div>
            <div class="surface-box">
              <div class="font-semibold text-base text-primary mb-2">3. Knowledge Graph 3D (Three.js)</div>
              <div class="text-sm text-secondary">
                Mappa spaziale 3D force-directed che collega Clienti, Tecnologie, Esercizi e Metriche fino a <strong>2 Hop di distanza</strong>.
              </div>
            </div>
          </div>
        </div>
      </details>

      <!-- 2. Modulo Body & Matrice Diario -->
      <details class="ux-guide-callout">
        <summary>
          <span>${icon('body', 15)} <span>2. Modulo Corpo: Matrice Diario a Colonne, Notazione Compatta & Recupero</span></span>
          <span class="badge badge-green mono">Frequenza 2-3gg</span>
        </summary>
        <div class="callout-body stack-xs">
          <div><strong>Notazione rapida numerica:</strong> digita <code class="code-inline">20(10,10,10,10)</code> per 4 serie da 10 con 20 kg, oppure <code class="code-inline">14,14,14,14</code> a corpo libero.</div>
          <div><strong>Varianti a parole complete:</strong> usa i chip per inserire <em>Presa Larga</em>, <em>Anelli</em>, <em>Pseudo Planche</em> e il selettore <em>Singolo Arto</em>.</div>
          <div><strong>Semaforo 2-3 Giorni:</strong> visualizza a colpo d'occhio quali gruppi muscolari sono freschi e nella finestra ideale per essere allenati oggi.</div>
        </div>
      </details>

      <!-- 3. Scheda Cliente & Onboarding IA -->
      <details class="ux-guide-callout">
        <summary>
          <span>${icon('clients', 15)} <span>3. Scheda Cliente Unificata, Ambienti Git & Onboarding Rapido con IA</span></span>
          <span class="badge badge-gray mono">CRM + Dev</span>
        </summary>
        <div class="callout-body">
          <p class="mb-2">
            Usa i <strong>Segmented Control</strong> nella scheda cliente per navigare tra <em>Attività & To-do</em>, <em>Ambienti & GitHub</em>, <em>Preventivi & Canoni MRR</em> e <em>Agenda & Rilasci</em>.
          </p>
          <div class="surface-box mono text-xs text-primary">
            Prompt IA di esempio: "Lavoro con TechCorp (ref. Marco), sito www.techcorp.it, repo antoromano/techcorp-web, stack Next.js e Supabase, canone 300€/mese. Deploy mercoledì alle 15."
          </div>
        </div>
      </details>

      <!-- 4. Preventivi, Pagamenti & Report Finanziari -->
      <details class="ux-guide-callout">
        <summary>
          <span>${icon('reports', 15)} <span>4. Preventivi, Pagamenti (Acconto/Saldo) & Report Finanziari Anti-Duplicazione</span></span>
          <span class="badge badge-gray mono">MRR • ARR • Margine</span>
        </summary>
        <div class="callout-body stack-xs">
          <div><strong>Preventivi & PDF:</strong> crea preventivi con allegati tecnici, calcola automaticamente Rivalsa Previdenziale/IVA e genera PDF pronti per il cliente.</div>
          <div><strong>Zero doppio conteggio:</strong> i to-do inclusi in un preventivo non gonfiano il valore concordato; solo i lavori autonomi/extra vengono sommati separatamente.</div>
          <div><strong>MRR & ARR:</strong> monitora i canoni di manutenzione ricorrenti separatamente dai progetti una tantum.</div>
        </div>
      </details>

      <!-- 5. FAQ Tecniche -->
      <details class="ux-guide-callout">
        <summary>
          <span>${icon('settings', 15)} <span>5. Domande Frequenti (Token GitHub, Cloud Sync, Cestino & Fisco)</span></span>
          <span class="badge badge-gray mono">FAQ</span>
        </summary>
        <div class="callout-body stack-sm">
          <div>
            <strong class="text-primary">Token GitHub per repository privati:</strong> per i repo pubblici non serve alcun token. Per i repo privati genera un Personal Access Token (<code class="code-inline">repo</code>) e incollalo in <em>Impostazioni → GitHub</em>.
          </div>
          <div>
            <strong class="text-primary">Ripristino dal Cestino:</strong> qualsiasi elemento eliminato finisce nel <em>Cestino</em> e può essere ripristinato con un clic.
          </div>
          <div>
            <strong class="text-primary">Architettura Local-First + Supabase Cloud:</strong> l'app lavora istantaneamente in locale e sincronizza in background tutte le tabelle con Supabase PostgreSQL protetto da Row Level Security.
          </div>
        </div>
      </details>
    </div>
  `;
}
