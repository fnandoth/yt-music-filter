// ============================================================
// YT Music Filter — Content Script v3
//
// Fixes:
//  - Cola: se oculta visualmente (visibility:hidden) pero NUNCA
//    se elimina del DOM, así la extensión siempre puede leerla
//  - Tokenización: el título se fragmenta en palabras puras,
//    eliminando paréntesis, corchetes, guiones, etc. antes de
//    comparar → "canción(remix)" matchea con "canción" o "remix"
//  - Sin <audio>: usa el span .time-info para leer tiempo actual
//    y duración, y el selector exacto del botón Next del DOM real
// ============================================================

const SKIP_AHEAD_SECONDS = 5;
const POLL_MS            = 800;  // intervalo de lectura del time-info
const DEBOUNCE_MS        = 900;

// ── Normalización y tokenización ──────────────────────────────
// Elimina diacríticos y convierte a minúsculas
function normalize(text) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, ''); // quita tildes/diacríticos
}

// Fragmenta un título en palabras puras, ignorando toda puntuación
// "Canción (Remix) feat. Artista - 2024" →
// ["cancion", "remix", "feat", "artista", "2024"]
function tokenize(text) {
  return normalize(text)
    .replace(/[^a-z0-9\s]/g, ' ')   // reemplaza todo símbolo por espacio
    .split(/\s+/)
    .filter(w => w.length > 0);
}

// Verifica si el título contiene alguna palabra bloqueada
// Soporta frases (varios tokens) y palabras sueltas
function isTitleBlocked(title, blockedList) {
  if (!blockedList || blockedList.length === 0 || !title) return false;
  const titleTokens = tokenize(title);
  const titleNorm   = normalize(title).replace(/[^a-z0-9\s]/g, ' ');

  return blockedList.some(blocked => {
    const nb = normalize(blocked).replace(/[^a-z0-9\s]/g, ' ').trim();
    if (!nb) return false;
    const blockedTokens = nb.split(/\s+/).filter(w => w.length > 0);
    if (blockedTokens.length === 1) {
      // Palabra suelta: debe ser token exacto
      return titleTokens.includes(blockedTokens[0]);
    } else {
      // Frase: busca subcadena de tokens
      return titleNorm.includes(blockedTokens.join(' '));
    }
  });
}

// ── Estado global ──────────────────────────────────────────────
let blockedWords     = [];
let isEnabled        = true;
let skippingNow      = false;
let lastSkippedTitle = '';
let pollInterval     = null;
let domObserver      = null;

// ── Storage ────────────────────────────────────────────────────
function loadConfig(cb) {
  chrome.storage.sync.get(['blockedWords', 'isEnabled'], (data) => {
    blockedWords = data.blockedWords || [];
    isEnabled    = data.isEnabled !== undefined ? data.isEnabled : true;
    if (cb) cb();
  });
}

// ── Leer tiempo desde el span .time-info ──────────────────────
// Formato: "1:56 / 3:14"  o  "0:45 / 1:23:45"
function parseTime(str) {
  const parts = str.trim().split(':').map(Number);
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function getPlayerTime() {
  const span = document.querySelector('.time-info.ytmusic-player-bar');
  if (!span) return null;
  const text = span.textContent || '';
  const match = text.match(/^([\d:]+)\s*\/\s*([\d:]+)$/);
  if (!match) return null;
  return {
    current:  parseTime(match[1]),
    duration: parseTime(match[2]),
  };
}

// ── Título de la barra del reproductor (player bar) ───────────
// Usa el selector exacto del DOM real proporcionado
function getPlayerBarTitle() {
  const el = document.querySelector(
    'yt-formatted-string.title.ytmusic-player-bar'
  );
  if (!el) return '';
  return (el.getAttribute('title') || el.textContent || '').trim();
}

// ── Cola: leer todos los items (incluyendo los ocultos) ────────
// IMPORTANTE: los items ocultos siguen en el DOM con visibility:hidden,
// por eso podemos leerlos aunque no se vean
function readQueue() {
  const items = document.querySelectorAll('ytmusic-player-queue-item');
  return Array.from(items).map(el => {
    const isActive =
      el.hasAttribute('selected') ||
      el.classList.contains('selected') ||
      !!el.querySelector('[selected]');

    // Selector exacto proporcionado: yt-formatted-string.song-title.ytmusic-player-queue-item
    const titleEl =
      el.querySelector('yt-formatted-string.song-title') ||
      el.querySelector('.song-title') ||
      el.querySelector('yt-formatted-string[title]') ||
      el.querySelector('yt-formatted-string');

    const title = titleEl
      ? (titleEl.getAttribute('title') || titleEl.textContent || '').trim()
      : '';

    return { el, title, isActive };
  });
}

function getNextQueueItem() {
  const queue    = readQueue();
  const activeIdx = queue.findIndex(q => q.isActive);
  if (activeIdx === -1) return null;
  // Busca el siguiente que sea visible (no todos los que siguen son candidatos reales)
  for (let i = activeIdx + 1; i < queue.length; i++) {
    if (queue[i].title) return queue[i];
  }
  return null;
}

// ── Botón Next: selector exacto del DOM real ──────────────────
function clickNext() {
  // Selector preciso basado en el HTML real proporcionado
  const btn =
    document.querySelector('yt-icon-button.next-button button#button') ||
    document.querySelector('.next-button button') ||
    document.querySelector('button[aria-label="Next"]');

  if (btn) {
    btn.click();
    return true;
  }
  return false;
}

// ── Pre-saltar el siguiente si está bloqueado ──────────────────
function preSkipNextIfBlocked() {
  if (!isEnabled || blockedWords.length === 0 || skippingNow) return;
  const next = getNextQueueItem();
  if (!next || !next.title) return;

  if (isTitleBlocked(next.title, blockedWords)) {
    console.log(`[YTMFilter] Pre-saltando siguiente: "${next.title}"`);
    skippingNow = true;
    showNotification(`⏭ Saltando: "${next.title}"`);
    clickNext();
    setTimeout(() => {
      skippingNow = false;
      // Encadena: el nuevo "siguiente" también puede estar bloqueado
      preSkipNextIfBlocked();
    }, DEBOUNCE_MS);
  }
}

// ── Saltar la canción ACTUAL si está bloqueada ─────────────────
function skipCurrentIfBlocked() {
  if (!isEnabled || blockedWords.length === 0) return;
  const title = getPlayerBarTitle();
  if (!title || title === lastSkippedTitle) return;

  if (isTitleBlocked(title, blockedWords)) {
    lastSkippedTitle = title;
    console.log(`[YTMFilter] Actual bloqueada: "${title}"`);
    skippingNow = true;
    showNotification(`⛔ Bloqueada: "${title}"`);
    setTimeout(() => {
      clickNext();
      setTimeout(() => {
        skippingNow = false;
        skipCurrentIfBlocked(); // encadena por si la siguiente también está bloqueada
      }, DEBOUNCE_MS);
    }, 250);
  }
}

// ── Ocultar visualmente items bloqueados en la cola ────────────
// USA visibility:hidden + height:0 en lugar de display:none
// CRÍTICO: el elemento DEBE permanecer en el DOM para poder
// leer su título y saber si la canción entrante está bloqueada
function filterQueueVisuals() {
  readQueue().forEach(({ el, title, isActive }) => {
    if (!isActive && isEnabled && isTitleBlocked(title, blockedWords)) {
      el.classList.add('ytmf-blocked');
    } else {
      el.classList.remove('ytmf-blocked');
    }
  });

  // Listas / playlists fuera de la cola (aquí sí podemos ocultar con display:none)
  const listSels = [
    'ytmusic-responsive-list-item-renderer',
    'ytmusic-playlist-panel-video-renderer',
    'ytmusic-two-row-item-renderer',
  ];
  document.querySelectorAll(listSels.join(',')).forEach(el => {
    const t =
      el.querySelector('yt-formatted-string.title') ||
      el.querySelector('.song-title') ||
      el.querySelector('yt-formatted-string[title]') ||
      el.querySelector('yt-formatted-string');
    const title = t ? (t.getAttribute('title') || t.textContent || '').trim() : '';
    if (title && isEnabled && isTitleBlocked(title, blockedWords)) {
      el.classList.add('ytmf-blocked-list');
    } else {
      el.classList.remove('ytmf-blocked-list');
    }
  });
}

// ── Polling del tiempo de reproducción ────────────────────────
// Como no hay <audio> accesible directamente, leemos el span cada POLL_MS
let lastPollTime = -1;

function pollPlayerTime() {
  const t = getPlayerTime();
  if (!t || t.duration < 2) return;

  const remaining = t.duration - t.current;

  // Evita lanzar pre-skip múltiples veces en el mismo segundo
  if (Math.abs(t.current - lastPollTime) < 0.5) return;
  lastPollTime = t.current;

  if (remaining > 0 && remaining <= SKIP_AHEAD_SECONDS) {
    preSkipNextIfBlocked();
  }
}

function startPolling() {
  if (pollInterval) clearInterval(pollInterval);
  pollInterval = setInterval(pollPlayerTime, POLL_MS);
}

// ── MutationObserver: detecta cambios de canción ──────────────
let lastObservedTitle = '';

function startObserver() {
  if (domObserver) domObserver.disconnect();
  domObserver = new MutationObserver(() => {
    filterQueueVisuals();
    // Detecta cambio de canción por cambio de título en el player bar
    const currentTitle = getPlayerBarTitle();
    if (currentTitle && currentTitle !== lastObservedTitle) {
      lastObservedTitle = currentTitle;
      skippingNow = false; // reset al cambiar canción
      setTimeout(skipCurrentIfBlocked, 350);
    }
  });
  domObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
}

// ── Notificación visual ────────────────────────────────────────
function showNotification(msg) {
  const existing = document.getElementById('ytmf-notification');
  if (existing) existing.remove();
  const notif = document.createElement('div');
  notif.id = 'ytmf-notification';
  notif.textContent = msg;
  document.body.appendChild(notif);
  setTimeout(() => { if (notif.parentNode) notif.remove(); }, 2800);
}

// ── Mensajes desde popup ───────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'CONFIG_UPDATED') {
    loadConfig(() => {
      lastSkippedTitle = '';
      skippingNow      = false;
      filterQueueVisuals();
      skipCurrentIfBlocked();
    });
    sendResponse({ ok: true });
  }
  return true;
});

// ── Init ───────────────────────────────────────────────────────
loadConfig(() => {
  filterQueueVisuals();
  skipCurrentIfBlocked();
  startPolling();
  startObserver();
});
