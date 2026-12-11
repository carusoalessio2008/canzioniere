/**
 * Canzoniere Sant'Osvaldo e San Paolo - Core Logic
 * - Funzionamento 100% offline con doppia persistenza (localStorage + Service Worker Cache API)
 * - Adattamento automatico (Fit-to-Screen) con 2 colonne + spaziatura dinamica per suonare live senza scroll
 * - Auto-Scroll mani libere con velocità regolabile per canti lunghissimi
 * - Trasposizione accordi (ignora indicazioni tra virgolette "...")
 * - Scalette sincronizzate e segnalazione errori su Firestore
 */

const STORAGE_KEYS = {
  INDEX: 'canzoniere_sosp_index_v3',
  SONG_PREFIX: 'canzoniere_sosp_song_v3_',
  SETLISTS: 'canzoniere_sosp_setlists_v1',
  DELETED_SETLISTS: 'canzoniere_sosp_deleted_v1',
  THEME: 'canzoniere_sosp_theme'
};

let state = {
  songsIndex: [],
  filteredSongs: [],
  currentSong: null,
  currentCategory: 'all',
  searchQuery: '',
  transpose: 0,
  fontSize: 16,
  viewMode: 'chords',
  twoColumns: false,
  manualColumnsOverride: null,
  autoFitEnabled: true,
  autoScrollActive: false,
  autoScrollSpeed: 2,
  autoScrollTimer: null,
  setlists: {},
  activeSetlistId: null,
  activeSetlistIndex: -1
};

const NOTES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const NOTES_FLAT  = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

const IT_TO_ENG = {
  'Do': 'C', 'Do#': 'C#', 'Reb': 'Db', 'DO': 'C', 'DO#': 'C#', 'REb': 'Db',
  'Re': 'D', 'Re#': 'D#', 'Mib': 'Eb', 'RE': 'D', 'RE#': 'D#', 'MIb': 'Eb',
  'Mi': 'E', 'MI': 'E',
  'Fa': 'F', 'Fa#': 'F#', 'Solb': 'Gb', 'FA': 'F', 'FA#': 'F#', 'SOLb': 'Gb',
  'Sol': 'G', 'Sol#': 'G#', 'Lab': 'Ab', 'SOL': 'G', 'SOL#': 'G#', 'LAb': 'Ab',
  'La': 'A', 'La#': 'A#', 'Sib': 'Bb', 'LA': 'A', 'LA#': 'A#', 'SIb': 'Bb',
  'Si': 'B', 'SI': 'B'
};

const ENG_TO_IT_UPPER = {
  'C': 'DO', 'C#': 'DO#', 'Db': 'REb',
  'D': 'RE', 'D#': 'RE#', 'Eb': 'MIb',
  'E': 'MI',
  'F': 'FA', 'F#': 'FA#', 'Gb': 'SOLb',
  'G': 'SOL', 'G#': 'SOL#', 'Ab': 'LAb',
  'A': 'LA', 'A#': 'LA#', 'Bb': 'SIb',
  'B': 'SI'
};

const ENG_TO_IT_TITLE = {
  'C': 'Do', 'C#': 'Do#', 'Db': 'Reb',
  'D': 'Re', 'D#': 'Re#', 'Eb': 'Mib',
  'E': 'Mi',
  'F': 'Fa', 'F#': 'Fa#', 'Gb': 'Solb',
  'G': 'Sol', 'G#': 'Sol#', 'Ab': 'Lab',
  'A': 'La', 'A#': 'La#', 'Bb': 'Sib',
  'B': 'Si'
};

document.addEventListener('DOMContentLoaded', async () => {
  cleanupLegacyStorage();
  initTheme();
  filterCategory('all');
  updateOfflineBadge();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(err => console.log('SW:', err));
  }

  loadLocalSetlists();
  await loadSongsIndex();

  const urlParams = new URLSearchParams(window.location.search);
  const sharedSetlistId = urlParams.get('scaletta');
  const songSlug = urlParams.get('canto');

  if (sharedSetlistId) {
    await importSharedSetlist(sharedSetlistId);
  } else if (songSlug) {
    const songMeta = state.songsIndex.find(s => s.slug === songSlug || s.id === songSlug);
    if (songMeta) loadSong(songMeta);
  }

  document.getElementById('search-input').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    document.getElementById('clear-search').classList.toggle('hidden', !state.searchQuery);
    filterSongs();
  });

  window.addEventListener('resize', () => {
    if (state.currentSong && state.autoFitEnabled) {
      fitSongToScreen(true);
    }
  });

  window.addEventListener('online', () => {
    updateOfflineBadge();
    loadSongsIndex();
    if (window.fb) initFirebaseSync();
  });

  window.addEventListener('offline', () => {
    updateOfflineBadge();
    showToast("Sei offline: tutti i canti salvati restano disponibili");
  });

  if (window.fb) {
    initFirebaseSync();
  } else {
    window.addEventListener('firebase-ready', initFirebaseSync, { once: true });
  }
});

/* --- PULIZIA VECCHIE CHIAVI STORAGE (EVITA QUOTA EXCEEDED SU IPAD) --- */

function cleanupLegacyStorage() {
  try {
    Object.keys(localStorage).forEach(k => {
      if (
        k.startsWith('canzoniere_sosp_song_v1_') ||
        k.startsWith('canzoniere_sosp_song_v2_') ||
        k === 'canzoniere_sosp_index_v1' ||
        k === 'canzoniere_sosp_index_v2'
      ) {
        localStorage.removeItem(k);
      }
    });
  } catch (e) {
    console.warn("Errore pulizia storage:", e);
  }
}

function safeSetLocalStorage(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (e) {
    console.warn("Memoria localStorage piena, uso fallback Cache API:", e);
    return false;
  }
}

/* --- TEMA GIORNO / NOTTE --- */

function initTheme() {
  const isDark = document.documentElement.classList.contains('dark');
  updateThemeButtonUI(isDark);
}

function toggleTheme() {
  const isDark = document.documentElement.classList.toggle('dark');
  safeSetLocalStorage(STORAGE_KEYS.THEME, isDark ? 'dark' : 'light');
  updateThemeButtonUI(isDark);
  filterCategory(state.currentCategory);
  switchSidebarTab(document.getElementById('panel-songs').classList.contains('hidden') ? 'setlists' : 'songs');
}

function updateThemeButtonUI(isDark) {
  const iconSun = document.getElementById('icon-sun');
  const iconMoon = document.getElementById('icon-moon');
  const label = document.getElementById('label-theme-toggle');
  if (!iconSun || !iconMoon) return;

  if (isDark) {
    iconSun.classList.remove('hidden');
    iconMoon.classList.add('hidden');
    if (label) label.innerText = 'Giorno';
  } else {
    iconSun.classList.add('hidden');
    iconMoon.classList.remove('hidden');
    if (label) label.innerText = 'Notte';
  }
}

/* --- GESTIONE INDICE, CANTI E SALVATAGGIO OFFLINE --- */

async function loadSongsIndex() {
  const cached = localStorage.getItem(STORAGE_KEYS.INDEX);
  if (cached) {
    state.songsIndex = JSON.parse(cached);
    filterSongs();
  }

  try {
    const fetchUrl = navigator.onLine ? `canti/index.json?t=${Date.now()}` : 'canti/index.json';
    const res = await fetch(fetchUrl);
    if (!res.ok) throw new Error("Errore fetch index");
    let freshData = await res.json();

    freshData = freshData.map(item => {
      const slug = item.slug || item.id || item.file.replace('.json', '');
      const rawCats = item.categories || (item.category ? [item.category] : (item.cat ? [item.cat] : []));
      return {
        ...item,
        slug,
        author: (item.author || item.sub || '').trim(),
        file: item.file || `${slug}.json`,
        categories: Array.isArray(rawCats) ? rawCats : [rawCats]
      };
    });

    freshData.sort((a, b) => a.title.localeCompare(b.title));

    const indexChanged = JSON.stringify(freshData) !== cached;
    state.songsIndex = freshData;
    safeSetLocalStorage(STORAGE_KEYS.INDEX, JSON.stringify(freshData));
    filterSongs();

    if (navigator.onLine) {
      if (indexChanged && cached) {
        showToast("Elenco canti aggiornato");
      }
      await prefetchAllSongsForOffline(freshData, indexChanged);
    } else {
      updateOfflineBadge();
    }
  } catch (err) {
    console.warn("Modalità offline per indice:", err);
    updateOfflineBadge();
    if (!cached) {
      document.getElementById('song-list').innerHTML = `<div class="p-4 text-center text-red-500 text-xs">Nessuna connessione e nessun dato salvato in locale. Apri l'app almeno una volta online.</div>`;
    }
  }
}

async function prefetchAllSongsForOffline(songsList, forceRefresh = false) {
  if (!navigator.onLine) return;

  const missing = songsList.filter(song => {
    const cacheKey = STORAGE_KEYS.SONG_PREFIX + song.slug;
    return forceRefresh || !localStorage.getItem(cacheKey);
  });

  if (missing.length === 0) {
    updateOfflineBadge();
    return;
  }

  const statusEl = document.getElementById('connection-status');
  let downloaded = 0;
  const batchSize = 6;

  for (let i = 0; i < missing.length; i += batchSize) {
    if (!navigator.onLine) break;
    const batch = missing.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (song) => {
        try {
          // Chiamata pulita senza query string per coerenza con la Cache API del Service Worker
          const res = await fetch(`canti/${song.file}`, { cache: 'reload' });
          if (res.ok) {
            const data = await res.json();
            safeSetLocalStorage(STORAGE_KEYS.SONG_PREFIX + song.slug, JSON.stringify(data));
            downloaded++;
          }
        } catch (e) {
          // Ignora singoli errori di rete
        }
      })
    );
    if (statusEl) {
      statusEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span> Salvataggio offline (${downloaded}/${missing.length})...`;
    }
  }

  updateOfflineBadge();
  if (downloaded > 0) {
    showToast(`${downloaded} canti salvati per l'uso offline`);
  }
}

function updateOfflineBadge() {
  const statusEl = document.getElementById('connection-status');
  if (!statusEl) return;

  if (!navigator.onLine) {
    statusEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-500"></span> Offline (Pronto)`;
  } else if (window.fb) {
    statusEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span> Cloud & Offline Pronti`;
  } else {
    statusEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span> Offline Pronto`;
  }
}

function filterCategory(cat) {
  state.currentCategory = cat;
  document.querySelectorAll('.cat-pill').forEach(btn => {
    const isActive = btn.dataset.cat === cat;
    btn.className = isActive 
      ? 'cat-pill active px-2.5 py-1 rounded-full text-xs font-semibold theme-btn-primary whitespace-nowrap transition shadow-2xs'
      : 'cat-pill px-2.5 py-1 rounded-full text-xs font-medium theme-subtle theme-text-secondary hover:opacity-80 whitespace-nowrap transition';
  });
  filterSongs();
}

function clearSearch() {
  state.searchQuery = '';
  document.getElementById('search-input').value = '';
  document.getElementById('clear-search').classList.add('hidden');
  filterSongs();
}

function filterSongs() {
  const q = state.searchQuery.toLowerCase().trim();
  
  state.filteredSongs = state.songsIndex.filter(song => {
    const matchesCat = state.currentCategory === 'all' || 
                       (song.categories && song.categories.includes(state.currentCategory));
    const matchesText = !q || 
                        song.title.toLowerCase().includes(q) || 
                        (song.author && song.author.toLowerCase().includes(q)) ||
                        (song.incipit && song.incipit.toLowerCase().includes(q)) ||
                        (song.search && song.search.toLowerCase().includes(q));
    return matchesCat && matchesText;
  });

  renderSongList();
}

function renderSongList() {
  const container = document.getElementById('song-list');
  if (state.filteredSongs.length === 0) {
    container.innerHTML = `<div class="p-8 text-center theme-text-muted text-sm">Nessun canto trovato.</div>`;
    return;
  }

  container.innerHTML = state.filteredSongs.map(song => {
    const cleanAuthor = (song.author || '').trim();
    const firstCat = song.categories && song.categories[0] ? song.categories[0] : '';
    const hasMeta = cleanAuthor || firstCat;

    return `
      <div onclick='selectSongFromList("${song.slug}")' 
           class="song-list-item p-3.5 cursor-pointer flex items-center justify-between group ${state.currentSong?.slug === song.slug ? 'is-active' : ''}">
        <div class="min-w-0 pr-2">
          <h4 class="font-semibold text-sm group-hover:text-blue-500 truncate">${song.title}</h4>
          ${hasMeta ? `
            <div class="flex items-center gap-2 mt-0.5">
              ${cleanAuthor ? `<span class="text-xs theme-text-muted truncate">${cleanAuthor}</span>` : ''}
              ${firstCat ? `<span class="text-[10px] px-1.5 py-0.2 theme-subtle theme-text-secondary rounded font-medium">${firstCat}</span>` : ''}
            </div>
          ` : ''}
        </div>
        <svg class="w-4 h-4 theme-text-muted group-hover:text-blue-500 shrink-0 transition-transform group-hover:translate-x-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
      </div>
    `;
  }).join('');
}

async function selectSongFromList(slug) {
  state.activeSetlistIndex = -1;
  updateSetlistNavBar();

  const meta = state.songsIndex.find(s => s.slug === slug);
  if (meta) {
    await loadSong(meta);
    if (window.innerWidth < 768) closeMobileSidebar();
  }
}

async function loadSong(meta) {
  stopAutoScroll();
  const cacheKey = STORAGE_KEYS.SONG_PREFIX + meta.slug;
  let songData = null;

  // 1. Legge subito da localStorage se presente
  const cached = localStorage.getItem(cacheKey);
  if (cached) {
    try {
      songData = JSON.parse(cached);
    } catch (e) {
      localStorage.removeItem(cacheKey);
    }
  }

  // 2. Se online aggiorna; se offline e non in localStorage, legge dalla Cache API del Service Worker
  try {
    const url = navigator.onLine ? `canti/${meta.file}?t=${Date.now()}` : `canti/${meta.file}`;
    const res = await fetch(url);
    if (res.ok) {
      songData = await res.json();
      safeSetLocalStorage(cacheKey, JSON.stringify(songData));
    }
  } catch (e) {
    console.log("Uso versione offline per", meta.slug);
  }

  if (!songData) {
    showToast("Canto non disponibile offline. Collegati a internet 5 secondi per salvarlo.", "error");
    return;
  }

  const normalizedData = normalizeSongFormat(songData);
  const songCats = normalizedData.categories || (normalizedData.category ? [normalizedData.category] : meta.categories || []);

  state.currentSong = {
    ...meta,
    ...normalizedData,
    categories: songCats,
    author: (normalizedData.author || normalizedData.sub || meta.author || '').trim()
  };
  state.transpose = 0;
  state.manualColumnsOverride = null;
  state.autoFitEnabled = true;
  
  const url = new URL(window.location);
  url.searchParams.set('canto', meta.slug);
  window.history.pushState({}, '', url);

  renderSongView();
  renderSongList();
  document.getElementById('song-scroll-container').scrollTop = 0;
}

function normalizeSongFormat(data) {
  if (data.sections && Array.isArray(data.sections)) {
    return data;
  }

  if (!data.lines || !Array.isArray(data.lines)) {
    return { ...data, sections: [] };
  }

  const sections = [];
  let currentSec = { type: 'strofa', label: '', lines: [] };
  let pendingChords = null;

  for (const item of data.lines) {
    if (item.t === 's') {
      if (pendingChords !== null) {
        currentSec.lines.push({ chords: pendingChords, lyrics: '' });
        pendingChords = null;
      }
      if (currentSec.label || currentSec.lines.length > 0) {
        sections.push(currentSec);
      }
      currentSec = { type: 'strofa', label: '', lines: [] };
    } else if (item.t === 'h') {
      if (pendingChords !== null) {
        currentSec.lines.push({ chords: pendingChords, lyrics: '' });
        pendingChords = null;
      }
      if (currentSec.label || currentSec.lines.length > 0) {
        sections.push(currentSec);
      }
      const lbl = item.v || '';
      const isRit = lbl.toLowerCase().includes('ritornello') || lbl.toLowerCase().startsWith('rit');
      currentSec = { type: isRit ? 'ritornello' : 'strofa', label: lbl, lines: [] };
    } else if (item.t === 'c') {
      if (pendingChords !== null) {
        currentSec.lines.push({ chords: pendingChords, lyrics: '' });
      }
      pendingChords = item.v || '';
    } else if (item.t === 'l') {
      currentSec.lines.push({
        chords: pendingChords || '',
        lyrics: item.v || ''
      });
      pendingChords = null;
    }
  }

  if (pendingChords !== null) {
    currentSec.lines.push({ chords: pendingChords, lyrics: '' });
  }
  if (currentSec.label || currentSec.lines.length > 0) {
    sections.push(currentSec);
  }

  return { ...data, sections };
}

/* --- VISUALIZZAZIONE, ADATTAMENTO LIVE E TRASPOSIZIONE --- */

function renderSongView() {
  document.getElementById('view-welcome').classList.add('hidden');
  const viewSong = document.getElementById('view-song');
  viewSong.classList.remove('hidden');

  const s = state.currentSong;
  document.getElementById('mobile-header-title').innerText = s.title;
  document.getElementById('song-title').innerText = s.title;
  document.getElementById('song-author').innerText = s.author || '';
  document.getElementById('transpose-display').innerText = state.transpose > 0 ? `+${state.transpose}` : state.transpose;

  const badgesContainer = document.getElementById('song-badges');
  const catBadges = (s.categories || []).map(c => 
    `<span class="px-2 py-0.5 rounded-md theme-subtle theme-text-secondary text-[10px] font-semibold uppercase tracking-wide">${c}</span>`
  ).join('');
  const capoBadge = s.capo 
    ? `<span class="px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 text-[10px] font-bold uppercase tracking-wide">Capotasto ${s.capo}°</span>` 
    : '';
  badgesContainer.innerHTML = catBadges + capoBadge;

  renderSongBody();
}

function renderSongBody() {
  const container = document.getElementById('song-body');
  container.style.fontSize = `${state.fontSize}px`;

  if (!state.currentSong || !state.currentSong.sections) {
    container.innerHTML = '';
    return;
  }

  const html = state.currentSong.sections.map(sec => {
    const isChorus = sec.type === 'ritornello' || sec.label?.toLowerCase().includes('rit');
    const labelHtml = sec.label 
      ? `<div class="section-label text-xs font-bold uppercase tracking-wider mb-0.5 ${isChorus ? 'is-chorus' : ''}">${sec.label}</div>` 
      : '';

    const linesHtml = sec.lines.map(line => {
      const hasChords = line.chords && line.chords.trim().length > 0;
      const transposedChords = hasChords ? transposeLine(line.chords, state.transpose) : '';
      
      return `
        <div class="song-line">
          ${hasChords ? `<div class="chord-line font-mono-chord text-[0.9em] select-none">${transposedChords}</div>` : ''}
          ${line.lyrics !== undefined && line.lyrics !== '' ? `<div class="lyric-line ${isChorus ? 'font-semibold' : ''}">${line.lyrics}</div>` : ''}
        </div>
      `;
    }).join('');

    return `
      <div class="song-block ${isChorus ? 'is-chorus' : ''}">
        ${labelHtml}
        ${linesHtml}
      </div>
    `;
  }).join('');

  container.innerHTML = html;

  if (state.autoFitEnabled) {
    requestAnimationFrame(() => fitSongToScreen(true));
  }
}

function setVerticalSpacing(blockGapRem, chordGapEm, lyricHeight) {
  const root = document.documentElement;
  root.style.setProperty('--block-gap', `${blockGapRem}rem`);
  root.style.setProperty('--chord-top-gap', `${chordGapEm}em`);
  root.style.setProperty('--lyric-line-height', `${lyricHeight}`);
}

function applyColumnsState(enabled) {
  state.twoColumns = enabled;
  const container = document.getElementById('view-song');
  const btn = document.getElementById('btn-columns');
  const label = document.getElementById('label-columns');

  container.classList.toggle('two-columns', enabled);
  if (btn && label) {
    btn.classList.toggle('theme-btn-primary', enabled);
    label.innerText = enabled ? '1 Col' : '2 Col';
  }
}

function fitSongToScreen(silent = false) {
  const scrollBox = document.getElementById('song-scroll-container');
  const bodyEl = document.getElementById('song-body');
  if (!scrollBox || !bodyEl || !state.currentSong) return;

  state.autoFitEnabled = true;
  const isTabletOrDesktop = window.innerWidth >= 768;
  const baseFont = isTabletOrDesktop ? 16 : 14;
  const minFont = isTabletOrDesktop ? 12.5 : 11.5;

  state.fontSize = baseFont;
  bodyEl.style.fontSize = `${baseFont}px`;
  setVerticalSpacing(1.15, 0.32, 1.3);

  const fits = () => scrollBox.scrollHeight <= scrollBox.clientHeight + 6;

  if (state.manualColumnsOverride !== true) {
    applyColumnsState(false);
    if (fits()) return;
  }

  if (isTabletOrDesktop && state.manualColumnsOverride !== false) {
    applyColumnsState(true);
    if (fits()) return;
  }

  setVerticalSpacing(0.75, 0.18, 1.18);
  if (fits()) return;

  setVerticalSpacing(0.55, 0.10, 1.12);
  if (fits()) return;

  let currentSize = baseFont;
  while (!fits() && currentSize > minFont) {
    currentSize -= 0.5;
    state.fontSize = currentSize;
    bodyEl.style.fontSize = `${currentSize}px`;
  }

  if (!silent) {
    if (fits()) {
      showToast("Canto adattato allo schermo");
    } else {
      showToast("Canto molto lungo: usa 'Scorri' per il live");
    }
  }
}

function toggleColumns() {
  const next = !state.twoColumns;
  state.manualColumnsOverride = next;
  applyColumnsState(next);
}

/* --- AUTO-SCROLL LIVE (MANI LIBERE) --- */

function toggleAutoScroll() {
  if (state.autoScrollActive) {
    stopAutoScroll();
  } else {
    startAutoScroll();
  }
}

function startAutoScroll() {
  const scrollBox = document.getElementById('song-scroll-container');
  if (!scrollBox) return;

  if (scrollBox.scrollHeight <= scrollBox.clientHeight + 8) {
    showToast("Il canto entra già tutto nello schermo!");
    return;
  }

  state.autoScrollActive = true;
  document.getElementById('btn-autoscroll').classList.add('theme-btn-primary');
  document.getElementById('icon-autoscroll').innerText = '⏸';
  document.getElementById('label-autoscroll').innerText = 'Pausa';
  document.getElementById('autoscroll-speed-controls').classList.remove('hidden');

  let fractionalScroll = scrollBox.scrollTop;

  state.autoScrollTimer = setInterval(() => {
    const step = state.autoScrollSpeed * 0.25;
    fractionalScroll += step;
    scrollBox.scrollTop = fractionalScroll;

    if (scrollBox.scrollTop + scrollBox.clientHeight >= scrollBox.scrollHeight - 2) {
      stopAutoScroll();
    }
  }, 33);
}

function stopAutoScroll() {
  state.autoScrollActive = false;
  if (state.autoScrollTimer) {
    clearInterval(state.autoScrollTimer);
    state.autoScrollTimer = null;
  }
  const btn = document.getElementById('btn-autoscroll');
  if (btn) {
    btn.classList.remove('theme-btn-primary');
    document.getElementById('icon-autoscroll').innerText = '▶';
    document.getElementById('label-autoscroll').innerText = 'Scorri';
    document.getElementById('autoscroll-speed-controls').classList.add('hidden');
  }
}

function changeScrollSpeed(delta) {
  state.autoScrollSpeed = Math.max(1, Math.min(5, state.autoScrollSpeed + delta));
  document.getElementById('autoscroll-speed-label').innerText = `${state.autoScrollSpeed}x`;
}

function transpose(delta) {
  state.transpose += delta;
  if (state.transpose > 11) state.transpose -= 12;
  if (state.transpose < -11) state.transpose += 12;
  document.getElementById('transpose-display').innerText = state.transpose > 0 ? `+${state.transpose}` : state.transpose;
  renderSongBody();
}

function transposeLine(line, semitones) {
  const parts = line.split(/("[^"]*")/g);
  const chordTokenRegex = /(?<=^|[\s(\[|])((?:SOL#?|SOLb|DO#?|RE[b#]?|MI|FA#?|LA[b#]?|SI[b]?|Sol#?|Solb|Do#?|Re[b#]?|Mi|Fa#?|La[b#]?|Si[b]?|[A-G][#b]?)(?:[-m]|maj|min|dim|aug|sus|add|7|9|11|13|6|5|4|2)*)(\/(?:SOL#?|SOLb|DO#?|RE[b#]?|MI|FA#?|LA[b#]?|SI[b]?|Sol#?|Solb|Do#?|Re[b#]?|Mi|Fa#?|La[b#]?|Si[b]?|[A-G][#b]?))?(?=$|[\s)\].,;|])(\s*)/g;
  const useFlats = [-1, -2, -3, -5, -7, 4, 5, 10].includes(semitones);

  return parts.map((segment, index) => {
    if (index % 2 === 1) {
      return segment.slice(1, -1);
    }

    if (semitones === 0) return segment;

    return segment.replace(chordTokenRegex, (match, chordPart, bassPart, trailingSpaces) => {
      const rootMatch = chordPart.match(/^(SOL#?|SOLb|DO#?|RE[b#]?|MI|FA#?|LA[b#]?|SI[b]?|Sol#?|Solb|Do#?|Re[b#]?|Mi|Fa#?|La[b#]?|Si[b]?|[A-G][#b]?)(.*)$/);
      if (!rootMatch) return match;

      const root = rootMatch[1];
      const suffix = rootMatch[2] || '';
      const newRoot = transposeNote(root, semitones, useFlats);

      let newBass = '';
      if (bassPart) {
        newBass = '/' + transposeNote(bassPart.substring(1), semitones, useFlats);
      }

      const oldChordFull = chordPart + (bassPart || '');
      const newChordFull = newRoot + suffix + newBass;

      let adjustedSpaces = trailingSpaces;
      const lenDiff = newChordFull.length - oldChordFull.length;
      if (lenDiff > 0 && trailingSpaces.length > 1) {
        adjustedSpaces = ' '.repeat(Math.max(1, trailingSpaces.length - lenDiff));
      } else if (lenDiff < 0 && trailingSpaces.length > 0) {
        adjustedSpaces = trailingSpaces + ' '.repeat(-lenDiff);
      }

      return newChordFull + adjustedSpaces;
    });
  }).join('');
}

function transposeNote(note, semitones, useFlats = false) {
  const isEnglish = /^[A-G][#b]?$/.test(note);
  const isUpperItalian = !isEnglish && note === note.toUpperCase();

  const engNote = isEnglish ? note : (IT_TO_ENG[note] || note);

  let idx = NOTES_SHARP.indexOf(engNote);
  if (idx === -1) idx = NOTES_FLAT.indexOf(engNote);
  if (idx === -1) return note;

  const newIdx = ((idx + semitones) % 12 + 12) % 12;
  const newEng = useFlats ? NOTES_FLAT[newIdx] : NOTES_SHARP[newIdx];

  if (isEnglish) return newEng;
  return isUpperItalian ? (ENG_TO_IT_UPPER[newEng] || newEng) : (ENG_TO_IT_TITLE[newEng] || newEng);
}

function changeFontSize(delta) {
  state.autoFitEnabled = false;
  state.fontSize = Math.max(11, Math.min(28, state.fontSize + delta));
  document.getElementById('song-body').style.fontSize = `${state.fontSize}px`;
}

function toggleViewMode() {
  const container = document.getElementById('view-song');
  const btnLabel = document.getElementById('label-view-mode');
  const iconChords = document.getElementById('icon-chords');
  const iconBook = document.getElementById('icon-book');

  if (state.viewMode === 'chords') {
    state.viewMode = 'book';
    container.classList.add('mode-book');
    btnLabel.innerText = 'Libro';
    iconChords.classList.add('hidden');
    iconBook.classList.remove('hidden');
    showToast("Modalità Libro (senza accordi)");
  } else {
    state.viewMode = 'chords';
    container.classList.remove('mode-book');
    btnLabel.innerText = 'Accordi';
    iconChords.classList.remove('hidden');
    iconBook.classList.add('hidden');
    if (state.autoFitEnabled) {
      requestAnimationFrame(() => fitSongToScreen(true));
    }
  }
}

/* --- GESTIONE SCALETTE --- */

function getDeletedSetlistIds() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.DELETED_SETLISTS) || '[]');
  } catch (e) {
    return [];
  }
}

function markSetlistAsDeletedLocally(id) {
  const deleted = getDeletedSetlistIds();
  if (!deleted.includes(id)) {
    deleted.push(id);
    safeSetLocalStorage(STORAGE_KEYS.DELETED_SETLISTS, JSON.stringify(deleted));
  }
}

function loadLocalSetlists() {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.SETLISTS);
    if (saved) {
      const parsed = JSON.parse(saved);
      const deletedIds = getDeletedSetlistIds();
      Object.keys(parsed).forEach(id => {
        if (deletedIds.includes(id) || parsed[id]?.deleted === true) {
          delete parsed[id];
        }
      });
      state.setlists = parsed;
    }
  } catch (e) {
    state.setlists = {};
  }
  updateSetlistBadge();
}

function saveLocalSetlists() {
  safeSetLocalStorage(STORAGE_KEYS.SETLISTS, JSON.stringify(state.setlists));
  updateSetlistBadge();
}

function updateSetlistBadge() {
  const count = Object.keys(state.setlists).length;
  const badge = document.getElementById('setlist-badge');
  badge.innerText = count;
  badge.classList.toggle('hidden', count === 0);
}

function createNewSetlist() {
  const input = document.getElementById('new-setlist-name');
  const name = input.value.trim();
  if (!name) return;

  const id = 'sl_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 5);
  const newSetlist = {
    id,
    name,
    songs: [],
    deleted: false,
    updatedAt: Date.now()
  };

  state.setlists[id] = newSetlist;
  saveLocalSetlists();
  syncSetlistToCloud(newSetlist);

  input.value = '';
  renderSetlistsIndex();
  openSetlistDetail(id);
  showToast("Scaletta creata");
}

function renderSetlistsIndex() {
  const container = document.getElementById('setlists-index');
  const list = Object.values(state.setlists)
    .filter(sl => !sl.deleted)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  if (list.length === 0) {
    container.innerHTML = `<div class="text-center p-6 theme-text-muted text-xs">Nessuna scaletta salvata.<br>Creane una qui sopra!</div>`;
    return;
  }

  container.innerHTML = list.map(sl => `
    <div onclick="openSetlistDetail('${sl.id}')" class="setlist-card p-3 rounded-xl cursor-pointer flex justify-between items-center">
      <div>
        <h4 class="font-bold text-sm">${sl.name}</h4>
        <p class="text-xs theme-text-muted">${(sl.songs || []).length} canti</p>
      </div>
      <svg class="w-4 h-4 theme-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
    </div>
  `).join('');
}

function openSetlistDetail(id) {
  state.activeSetlistId = id;
  const sl = state.setlists[id];
  if (!sl || sl.deleted) return;

  document.getElementById('setlists-index').classList.add('hidden');
  document.getElementById('active-setlist-view').classList.remove('hidden');
  document.getElementById('current-setlist-title').innerText = sl.name;
  document.getElementById('current-setlist-meta').innerText = `${(sl.songs || []).length} canti • Sincronizzato`;

  const container = document.getElementById('setlist-songs-container');
  if (!sl.songs || sl.songs.length === 0) {
    container.innerHTML = `<div class="p-6 text-center theme-text-muted text-xs">Scaletta vuota.<br>Apri un canto e clicca "+ Scaletta".</div>`;
    return;
  }

  container.innerHTML = sl.songs.map((slug, idx) => {
    const songMeta = state.songsIndex.find(s => s.slug === slug) || { title: slug, author: '' };
    return `
      <div class="setlist-card p-2.5 rounded-lg flex items-center justify-between gap-2">
        <div onclick="playSetlistSong('${id}', ${idx})" class="flex-1 cursor-pointer min-w-0">
          <div class="flex items-center gap-2">
            <span class="w-5 h-5 rounded-full theme-subtle theme-text-secondary text-[10px] font-bold flex items-center justify-center shrink-0">${idx + 1}</span>
            <span class="font-semibold text-sm truncate hover:text-blue-500">${songMeta.title}</span>
          </div>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button onclick="moveSongInSetlist('${id}', ${idx}, -1)" class="p-1 theme-text-muted hover:opacity-80 disabled:opacity-20" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button onclick="moveSongInSetlist('${id}', ${idx}, 1)" class="p-1 theme-text-muted hover:opacity-80 disabled:opacity-20" ${idx === sl.songs.length - 1 ? 'disabled' : ''}>↓</button>
          <button onclick="removeSongFromSetlist('${id}', ${idx})" class="p-1 text-red-500 hover:text-red-400 ml-1">✕</button>
        </div>
      </div>
    `;
  }).join('');
}

function closeSetlistDetail() {
  state.activeSetlistId = null;
  document.getElementById('active-setlist-view').classList.add('hidden');
  document.getElementById('setlists-index').classList.remove('hidden');
  renderSetlistsIndex();
}

function toggleAddToSetlistMenu() {
  const menu = document.getElementById('add-setlist-dropdown');
  const isHidden = menu.classList.contains('hidden');
  if (isHidden) {
    const listContainer = document.getElementById('dropdown-setlist-items');
    const setlists = Object.values(state.setlists).filter(sl => !sl.deleted);
    if (setlists.length === 0) {
      listContainer.innerHTML = `<div class="p-3 text-xs theme-text-muted text-center">Crea prima una scaletta nel menu!</div>`;
    } else {
      listContainer.innerHTML = setlists.map(sl => `
        <button onclick="addCurrentSongToSetlist('${sl.id}')" class="w-full text-left px-3 py-2 text-xs font-medium hover:bg-blue-500/10 hover:text-blue-500 truncate block transition">
          + ${sl.name}
        </button>
      `).join('');
    }
    menu.classList.remove('hidden');
  } else {
    menu.classList.add('hidden');
  }
}

function addCurrentSongToSetlist(setlistId) {
  document.getElementById('add-setlist-dropdown').classList.add('hidden');
  if (!state.currentSong || !state.setlists[setlistId]) return;

  const sl = state.setlists[setlistId];
  sl.songs.push(state.currentSong.slug);
  sl.deleted = false;
  sl.updatedAt = Date.now();
  
  saveLocalSetlists();
  syncSetlistToCloud(sl);
  if (state.activeSetlistId === setlistId) openSetlistDetail(setlistId);
  showToast(`Aggiunto a "${sl.name}"`);
}

function removeSongFromSetlist(setlistId, index) {
  const sl = state.setlists[setlistId];
  sl.songs.splice(index, 1);
  sl.updatedAt = Date.now();
  saveLocalSetlists();
  syncSetlistToCloud(sl);
  openSetlistDetail(setlistId);
}

function moveSongInSetlist(setlistId, index, direction) {
  const sl = state.setlists[setlistId];
  const newIndex = index + direction;
  if (newIndex < 0 || newIndex >= sl.songs.length) return;
  
  const temp = sl.songs[index];
  sl.songs[index] = sl.songs[newIndex];
  sl.songs[newIndex] = temp;
  sl.updatedAt = Date.now();
  
  saveLocalSetlists();
  syncSetlistToCloud(sl);
  openSetlistDetail(setlistId);
}

async function deleteCurrentSetlist() {
  if (!state.activeSetlistId) return;
  if (!confirm("Eliminare questa scaletta?")) return;

  const id = state.activeSetlistId;
  delete state.setlists[id];
  markSetlistAsDeletedLocally(id);
  saveLocalSetlists();
  closeSetlistDetail();
  showToast("Scaletta eliminata");

  if (!navigator.onLine) return;
  const fb = await waitForFirebase();
  if (!fb) return;

  const docRef = fb.doc(fb.db, "setlists", id);
  try {
    await fb.setDoc(docRef, { id, deleted: true, updatedAt: Date.now() }, { merge: true });
    await fb.deleteDoc(docRef);
  } catch (err) {
    console.warn("Eliminazione fisica Firestore (gestita via soft-delete):", err);
  }
}

function playSetlistSong(setlistId, index) {
  const sl = state.setlists[setlistId];
  if (!sl || !sl.songs[index]) return;

  state.activeSetlistId = setlistId;
  state.activeSetlistIndex = index;

  const slug = sl.songs[index];
  const meta = state.songsIndex.find(s => s.slug === slug);
  if (meta) {
    loadSong(meta);
    updateSetlistNavBar();
    if (window.innerWidth < 768) closeMobileSidebar();
  }
}

function updateSetlistNavBar() {
  const bar = document.getElementById('setlist-nav-bar');
  if (state.activeSetlistId && state.activeSetlistIndex >= 0) {
    const sl = state.setlists[state.activeSetlistId];
    if (!sl) return bar.classList.add('hidden');
    bar.classList.remove('hidden');
    document.getElementById('setlist-progress').innerText = `${sl.name} (${state.activeSetlistIndex + 1}/${sl.songs.length})`;
    document.getElementById('btn-prev-song').disabled = state.activeSetlistIndex === 0;
    document.getElementById('btn-next-song').disabled = state.activeSetlistIndex >= sl.songs.length - 1;
  } else {
    bar.classList.add('hidden');
  }
}

function prevSongInSetlist() {
  if (state.activeSetlistIndex > 0) playSetlistSong(state.activeSetlistId, state.activeSetlistIndex - 1);
}

function nextSongInSetlist() {
  const sl = state.setlists[state.activeSetlistId];
  if (sl && state.activeSetlistIndex < sl.songs.length - 1) playSetlistSong(state.activeSetlistId, state.activeSetlistIndex + 1);
}

/* --- CLOUD SYNC (FIREBASE) --- */

function waitForFirebase(timeoutMs = 8000) {
  if (window.fb) return Promise.resolve(window.fb);
  return new Promise((resolve) => {
    let resolved = false;
    const onReady = () => {
      if (!resolved) {
        resolved = true;
        resolve(window.fb);
      }
    };
    window.addEventListener('firebase-ready', onReady, { once: true });
    setTimeout(() => {
      if (!resolved) {
        resolved = true;
        window.removeEventListener('firebase-ready', onReady);
        resolve(window.fb || null);
      }
    }, timeoutMs);
  });
}

function initFirebaseSync() {
  if (!window.fb) return;
  updateOfflineBadge();

  const deletedIds = getDeletedSetlistIds();

  Object.values(state.setlists).forEach(sl => {
    if (!deletedIds.includes(sl.id) && !sl.deleted) {
      syncSetlistToCloud(sl);
    }
  });

  if (window._fbCollectionUnsub) return;

  window._fbCollectionUnsub = window.fb.onSnapshot(
    window.fb.collection(window.fb.db, "setlists"),
    (querySnapshot) => {
      const currentDeleted = getDeletedSetlistIds();
      let changed = false;
      const validRemoteIds = new Set();

      querySnapshot.forEach((docSnap) => {
        const remoteData = docSnap.data();
        const id = remoteData.id || docSnap.id;

        if (remoteData.deleted === true || currentDeleted.includes(id)) {
          if (remoteData.deleted === true) {
            markSetlistAsDeletedLocally(id);
          }
          return;
        }

        validRemoteIds.add(id);

        const localData = state.setlists[id];
        if (!localData || (remoteData.updatedAt || 0) > (localData.updatedAt || 0)) {
          state.setlists[id] = { ...remoteData, id, deleted: false };
          changed = true;
        }
      });

      Object.keys(state.setlists).forEach((localId) => {
        if (!validRemoteIds.has(localId)) {
          delete state.setlists[localId];
          changed = true;
          if (state.activeSetlistId === localId) {
            closeSetlistDetail();
          }
        }
      });

      if (changed) {
        saveLocalSetlists();
        renderSetlistsIndex();
        if (state.activeSetlistId && state.setlists[state.activeSetlistId]) {
          openSetlistDetail(state.activeSetlistId);
        }
      }
    },
    (err) => {
      console.warn("Errore sync collezione scalette:", err);
      updateOfflineBadge();
    }
  );
}

async function syncSetlistToCloud(setlist) {
  if (!navigator.onLine || !setlist || setlist.deleted) return;
  const deletedIds = getDeletedSetlistIds();
  if (deletedIds.includes(setlist.id)) return;

  const fb = await waitForFirebase();
  if (!fb) return;
  try {
    await fb.setDoc(fb.doc(fb.db, "setlists", setlist.id), { ...setlist, deleted: false });
  } catch (err) {
    console.warn("Sync offline:", err);
  }
}

function shareSetlist() {
  if (!state.activeSetlistId) return;
  const sl = state.setlists[state.activeSetlistId];
  if (sl) syncSetlistToCloud(sl);

  const url = `${window.location.origin}${window.location.pathname}?scaletta=${state.activeSetlistId}`;
  navigator.clipboard.writeText(url).then(() => {
    showToast("Link scaletta copiato!");
  }).catch(() => {
    prompt("Copia questo link per condividere:", url);
  });
}

async function importSharedSetlist(id) {
  switchSidebarTab('setlists');

  if (!navigator.onLine) {
    if (state.setlists[id] && !state.setlists[id].deleted) {
      openSetlistDetail(id);
      if (state.setlists[id].songs?.length > 0) playSetlistSong(id, 0);
    } else {
      showToast("Sei offline: scaletta non presente in locale", "error");
    }
    return;
  }

  const fb = await waitForFirebase();
  if (!fb) {
    if (state.setlists[id] && !state.setlists[id].deleted) openSetlistDetail(id);
    else showToast("Connessione Cloud non disponibile", "error");
    return;
  }

  try {
    const snap = await fb.getDoc(fb.doc(fb.db, "setlists", id));
    if (snap.exists() && snap.data().deleted !== true) {
      const data = snap.data();
      state.setlists[id] = { ...data, id, deleted: false };
      saveLocalSetlists();
      renderSetlistsIndex();
      openSetlistDetail(id);
      if (data.songs && data.songs.length > 0) {
        playSetlistSong(id, 0);
      }
      showToast(`Scaletta "${data.name}" caricata!`);
    } else {
      if (snap.exists() && snap.data().deleted === true) {
        markSetlistAsDeletedLocally(id);
      }
      delete state.setlists[id];
      saveLocalSetlists();
      renderSetlistsIndex();
      showToast("Scaletta non trovata o eliminata", "error");
    }
  } catch (e) {
    console.error("Errore Firestore importSharedSetlist:", e);
    showToast("Errore permessi o rete Cloud", "error");
  }
}

/* --- SEGNALAZIONE ERRORI --- */

function openReportModal() {
  if (!state.currentSong) return;
  document.getElementById('report-song-name').innerText = `Canto: ${state.currentSong.title}`;
  document.getElementById('report-details').value = '';
  document.getElementById('report-modal').classList.remove('hidden');
}

function closeReportModal() {
  document.getElementById('report-modal').classList.add('hidden');
}

async function submitSongReport() {
  if (!state.currentSong) return;
  if (!navigator.onLine) {
    showToast("Sei offline: riprova quando hai internet", "error");
    return;
  }

  const type = document.getElementById('report-type').value;
  const details = document.getElementById('report-details').value.trim();

  if (!details) {
    showToast("Scrivi brevemente qual è l'errore", "error");
    return;
  }

  const reportId = 'rep_' + Date.now();
  const payload = {
    id: reportId,
    songSlug: state.currentSong.slug,
    songTitle: state.currentSong.title,
    type,
    details,
    resolved: false,
    createdAt: Date.now()
  };

  const fb = await waitForFirebase();
  if (!fb) {
    showToast("Cloud non disponibile, riprova più tardi", "error");
    return;
  }

  try {
    await fb.setDoc(fb.doc(fb.db, "segnalazioni", reportId), payload);
    closeReportModal();
    showToast("Grazie! Segnalazione inviata");
  } catch (err) {
    console.error("Errore invio segnalazione:", err);
    showToast("Errore durante l'invio", "error");
  }
}

/* --- UI UTILS & SIDEBAR --- */

function toggleSidebar() {
  const bd = document.getElementById('sidebar-backdrop');
  if (window.innerWidth < 768) {
    const isOpen = document.body.classList.toggle('sidebar-open-mobile');
    bd.classList.toggle('hidden', !isOpen);
  } else {
    document.body.classList.toggle('sidebar-collapsed');
    if (state.currentSong && state.autoFitEnabled) {
      setTimeout(() => fitSongToScreen(true), 320);
    }
  }
}

function closeMobileSidebar() {
  document.body.classList.remove('sidebar-open-mobile');
  document.getElementById('sidebar-backdrop').classList.add('hidden');
}

function switchSidebarTab(tab) {
  const isSongs = tab === 'songs';
  document.getElementById('tab-songs').className = isSongs 
    ? 'flex-1 py-2 text-xs font-semibold rounded-lg theme-surface shadow-xs transition'
    : 'flex-1 py-2 text-xs font-semibold rounded-lg theme-text-secondary hover:opacity-90 transition';
  
  document.getElementById('tab-setlists').className = !isSongs 
    ? 'flex-1 py-2 text-xs font-semibold rounded-lg theme-surface shadow-xs transition flex items-center justify-center gap-1.5'
    : 'flex-1 py-2 text-xs font-semibold rounded-lg theme-text-secondary hover:opacity-90 transition flex items-center justify-center gap-1.5';

  document.getElementById('panel-songs').classList.toggle('hidden', !isSongs);
  document.getElementById('panel-setlists').classList.toggle('hidden', isSongs);

  if (!isSongs) renderSetlistsIndex();
}

function goHome() {
  stopAutoScroll();
  document.getElementById('view-song').classList.add('hidden');
  document.getElementById('view-welcome').classList.remove('hidden');
  document.getElementById('mobile-header-title').innerText = 'Canzoniere SO-SP';
  state.currentSong = null;
  renderSongList();
}

function showToast(msg, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `px-4 py-2.5 rounded-xl shadow-lg text-xs font-semibold text-white text-center transition-all transform translate-y-2 opacity-0 ${type === 'error' ? 'bg-red-600' : 'bg-slate-800 border border-slate-700'}`;
  el.innerText = msg;
  container.appendChild(el);

  requestAnimationFrame(() => el.classList.remove('translate-y-2', 'opacity-0'));
  setTimeout(() => {
    el.classList.add('opacity-0');
    setTimeout(() => el.remove(), 300);
  }, 2500);
}

async function forceUpdateCache() {
  if (!navigator.onLine) {
    showToast("Sei offline: collegati a internet per aggiornare", "error");
    return;
  }

  localStorage.removeItem(STORAGE_KEYS.INDEX);
  Object.keys(localStorage).forEach(k => {
    if (k.startsWith(STORAGE_KEYS.SONG_PREFIX)) localStorage.removeItem(k);
  });

  if ('caches' in window) {
    const cacheNames = await caches.keys();
    await Promise.all(cacheNames.map(name => caches.delete(name)));
  }

  showToast("Cache svuotata, ricarico...");
  setTimeout(() => window.location.reload(), 800);
}