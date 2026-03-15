// YT Music Filter — Popup JS

const toggleEl    = document.getElementById('toggleEnabled');
const statusBar   = document.getElementById('statusBar');
const statusDot   = document.getElementById('statusDot');
const statusText  = document.getElementById('statusText');
const wordInput   = document.getElementById('wordInput');
const btnAdd      = document.getElementById('btnAdd');
const wordList    = document.getElementById('wordList');
const emptyState  = document.getElementById('emptyState');
const wordCount   = document.getElementById('wordCount');
const btnClear    = document.getElementById('btnClear');

let blockedWords = [];
let isEnabled = true;

function normalizeWord(w) {
  return w
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function saveAndNotify() {
  chrome.storage.sync.set({ blockedWords, isEnabled }, () => {
    // Notifica al content script en la pestaña activa
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0] && tabs[0].url && tabs[0].url.includes('music.youtube.com')) {
        chrome.tabs.sendMessage(tabs[0].id, { type: 'CONFIG_UPDATED' }).catch(() => {});
      }
    });
  });
}

function renderWords() {
  wordList.innerHTML = '';
  wordCount.textContent = blockedWords.length;

  if (blockedWords.length === 0) {
    emptyState.classList.add('visible');
  } else {
    emptyState.classList.remove('visible');
    blockedWords.forEach((word, idx) => {
      const tag = document.createElement('div');
      tag.className = 'word-tag';

      const span = document.createElement('span');
      span.className = 'word-tag-text';
      span.textContent = word;

      const btn = document.createElement('button');
      btn.className = 'word-tag-remove';
      btn.title = 'Eliminar';
      btn.textContent = '×';
      btn.addEventListener('click', () => {
        blockedWords.splice(idx, 1);
        saveAndNotify();
        renderWords();
      });

      tag.appendChild(span);
      tag.appendChild(btn);
      wordList.appendChild(tag);
    });
  }
}

function updateStatus() {
  if (isEnabled) {
    statusDot.className = 'status-dot active';
    statusText.textContent = blockedWords.length > 0
      ? `Activo — ${blockedWords.length} palabra${blockedWords.length !== 1 ? 's' : ''} bloqueada${blockedWords.length !== 1 ? 's' : ''}`
      : 'Activo — sin palabras bloqueadas';
  } else {
    statusDot.className = 'status-dot inactive';
    statusText.textContent = 'Filtro desactivado';
  }
}

function addWord() {
  const raw = wordInput.value.trim();
  if (!raw) return;
  const normalized = normalizeWord(raw);
  if (!normalized) return;
  if (blockedWords.some(w => normalizeWord(w) === normalized)) {
    // ya existe — pequeño shake visual
    wordInput.style.borderColor = 'rgba(255,71,87,0.7)';
    wordInput.style.boxShadow = '0 0 0 3px rgba(255,71,87,0.2)';
    setTimeout(() => {
      wordInput.style.borderColor = '';
      wordInput.style.boxShadow = '';
    }, 700);
    return;
  }
  blockedWords.push(normalized);
  wordInput.value = '';
  saveAndNotify();
  renderWords();
  updateStatus();
}

// Cargar configuración al abrir popup
chrome.storage.sync.get(['blockedWords', 'isEnabled'], (data) => {
  blockedWords = data.blockedWords || [];
  isEnabled = data.isEnabled !== undefined ? data.isEnabled : true;
  toggleEl.checked = isEnabled;
  renderWords();
  updateStatus();
});

// Eventos
btnAdd.addEventListener('click', addWord);

wordInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addWord();
});

toggleEl.addEventListener('change', () => {
  isEnabled = toggleEl.checked;
  saveAndNotify();
  updateStatus();
});

btnClear.addEventListener('click', () => {
  if (blockedWords.length === 0) return;
  if (confirm('¿Eliminar todas las palabras bloqueadas?')) {
    blockedWords = [];
    saveAndNotify();
    renderWords();
    updateStatus();
  }
});
