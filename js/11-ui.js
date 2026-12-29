import { bus } from './01-eventBus.js';
import { state, DEFAULT_COVER, THEMES, PRESET_WALLPAPERS } from './02-state.js';
import { storage } from './03-storage.js';
import { audioEngine } from './04-audioEngine.js';
import { searchApi } from './05-searchApi.js';
import { downloadManager } from './06-downloadManager.js';
import { importer } from './07-importer.js';
import { coverManager } from './08-coverManager.js';
import { lyricsManager } from './09-lyricsManager.js';

class UIController {
  constructor() {
    this.toastTimer = null;
    this.pocketHoldTimer = null;
    this.editingCoverFile = null;
  }

  init() {
    this._renderThemesAndWallpapers();
    this.applySavedVisualSettings();
    this._bindNavigation();
    this._bindSearch();
    this._bindPlayerControls();
    this._bindDrawerAndModals();
    this._bindInputsAndGestures();
    this._bindBusEvents();
    this.refreshAllViews();
  }

  _renderThemesAndWallpapers() {
    const themeGrid = document.getElementById('themeGrid');
    if (themeGrid) {
      themeGrid.innerHTML = THEMES.map(
        (t) => `
        <button class="theme-swatch ${state.settings.theme === t.id ? 'active' : ''}" data-theme-id="${t.id}">
          <span class="swatch-circle" style="background:${t.color}"></span>
          <span>${t.name}</span>
        </button>
      `
      ).join('');

      themeGrid.querySelectorAll('.theme-swatch').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.themeId;
          state.settings.theme = id;
          storage.saveMeta('settings', state.settings);
          this.applySavedVisualSettings();
          themeGrid.querySelectorAll('.theme-swatch').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });
    }

    const wpGrid = document.getElementById('presetWallpapersGrid');
    if (wpGrid) {
      wpGrid.innerHTML = PRESET_WALLPAPERS.map(
        (w) => `
        <button class="wallpaper-thumb ${state.settings.wallpaperType === 'preset' && state.settings.wallpaperValue === w.id ? 'active' : ''}"
          data-wp-id="${w.id}"
          style="background:${w.css === 'none' ? '#181828' : w.css}"
          title="${w.name}">
        </button>
      `
      ).join('');

      wpGrid.querySelectorAll('.wallpaper-thumb').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.settings.wallpaperType = 'preset';
          state.settings.wallpaperValue = btn.dataset.wpId;
          storage.saveMeta('settings', state.settings);
          this.applySavedVisualSettings();
          wpGrid.querySelectorAll('.wallpaper-thumb').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });
    }
  }

  applySavedVisualSettings() {
    document.documentElement.setAttribute('data-theme', state.settings.theme || 'nebulosa');
    const themeObj = THEMES.find((t) => t.id === state.settings.theme);
    if (themeObj) {
      document.getElementById('metaThemeColor')?.setAttribute('content', themeObj.color);
    }

    const wpEl = document.getElementById('appWallpaper');
    if (wpEl) {
      if (state.settings.wallpaperType === 'custom' && state.settings.wallpaperValue) {
        wpEl.style.backgroundImage = `url("${state.settings.wallpaperValue}")`;
      } else {
        const preset = PRESET_WALLPAPERS.find((p) => p.id === state.settings.wallpaperValue) || PRESET_WALLPAPERS[1];
        wpEl.style.backgroundImage = preset.css === 'none' ? 'none' : preset.css;
      }
    }

    const op = Number(state.settings.wallpaperOpacity) || 45;
    document.documentElement.style.setProperty('--wallpaper-opacity', (op / 100).toFixed(2));
    const opSlider = document.getElementById('wallpaperOpacitySlider');
    const opLabel = document.getElementById('wallpaperOpacityVal');
    if (opSlider) opSlider.value = op;
    if (opLabel) opLabel.textContent = `${op}%`;

    document.querySelectorAll('.eq-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.eq === state.settings.eqPreset);
    });
    const normCheck = document.getElementById('toggleNormalizer');
    if (normCheck) normCheck.checked = Boolean(state.settings.normalizer);

    document.querySelectorAll('.speed-btn').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.speed) === Number(state.settings.playbackSpeed));
    });
  }

  switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.app-view').forEach((v) => v.classList.remove('active'));
    document.getElementById(`view-${tabName}`)?.classList.add('active');

    document.querySelectorAll('.nav-item').forEach((n) => {
      n.classList.toggle('active', n.dataset.tab === tabName);
    });

    if (tabName === 'downloads') this.renderDownloads();
    if (tabName === 'library') this.renderLibrary();
    if (tabName === 'home') this.renderHome();
  }

  _bindNavigation() {
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => this.switchTab(btn.dataset.tab));
    });

    document.querySelectorAll('.quick-card').forEach((card) => {
      card.addEventListener('click', () => {
        const act = card.dataset.action;
        if (act === 'open-liked') {
          state.libraryFilter = 'liked';
          this.switchTab('library');
        } else if (act === 'scan-folder') {
          importer.scanDirectory();
        } else if (act === 'import-files') {
          document.getElementById('hiddenAudioInput')?.click();
        } else if (act === 'go-downloads') {
          this.switchTab('downloads');
        }
      });
    });

    document.getElementById('btnLibScan')?.addEventListener('click', () => importer.scanDirectory());
    document.getElementById('btnLibImport')?.addEventListener('click', () => {
      document.getElementById('hiddenAudioInput')?.click();
    });

    document.querySelectorAll('#libraryFilters .filter-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.libraryFilter = chip.dataset.filter;
        this.renderLibrary();
      });
    });

    document.getElementById('btnPlayRecentAll')?.addEventListener('click', () => {
      const recents = this._getRecentTracks();
      if (recents.length) audioEngine.playTrack(recents[0], recents);
    });
  }

  _bindSearch() {
    const input = document.getElementById('searchInput');
    const clearBtn = document.getElementById('btnClearSearch');
    const banner = document.getElementById('searchStatusBanner');

    input?.addEventListener('input', () => {
      const val = input.value;
      clearBtn?.classList.toggle('hidden', !val);

      if (!navigator.onLine && val.trim()) {
        banner?.classList.remove('hidden');
        if (banner) banner.textContent = 'Modo sin internet: mostrando coincidencias en tu biblioteca local.';
        const localMatches = state.tracks.filter(
          (t) =>
            t.title.toLowerCase().includes(val.toLowerCase()) ||
            t.artist.toLowerCase().includes(val.toLowerCase())
        );
        this._renderTrackList('searchResultsList', localMatches, 'Sin coincidencias en tu biblioteca');
        return;
      }

      searchApi.searchWithDebounce(val, (res) => {
        if (res.status === 'empty') {
          banner?.classList.add('hidden');
          document.getElementById('searchResultsList').innerHTML = `
            <div class="empty-state">
              <span class="empty-emoji">🌐</span>
              <p>Explora música sin límites</p>
              <small>Escribe un artista o canción. Tolerante a errores de escritura.</small>
            </div>`;
          return;
        }

        if (res.status === 'loading') {
          banner?.classList.remove('hidden');
          if (banner) banner.textContent = 'Buscando pistas...';
          return;
        }

        if (res.status === 'error') {
          banner?.classList.remove('hidden');
          if (banner) banner.textContent = res.message;
          return;
        }

        banner?.classList.add('hidden');
        state.searchResults = res.results;
        this._renderTrackList(
          'searchResultsList',
          res.results,
          `No se encontraron resultados para "${res.query}"`
        );
      });
    });

    clearBtn?.addEventListener('click', () => {
      if (input) input.value = '';
      clearBtn.classList.add('hidden');
      banner?.classList.add('hidden');
      state.searchResults = [];
      document.getElementById('searchResultsList').innerHTML = `
        <div class="empty-state">
          <span class="empty-emoji">🌐</span>
          <p>Explora música sin límites</p>
          <small>Escribe un artista o canción. Tolerante a errores de escritura.</small>
        </div>`;
    });
  }

  refreshAllViews() {
    this.renderHome();
    this.renderLibrary();
    this.renderDownloads();
    this.updateStorageCounters();
  }

  _getRecentTracks() {
    return state.recentIds
      .map((id) => state.tracks.find((t) => t.id === id))
      .filter(Boolean);
  }

  renderHome() {
    const likedCount = state.tracks.filter((t) => t.liked).length;
    const offlineCount = state.tracks.filter((t) => t.audioBlob instanceof Blob || t.fileHandle).length;

    const likedEl = document.getElementById('homeLikedCount');
    const offEl = document.getElementById('homeOfflineCount');
    if (likedEl) likedEl.textContent = `${likedCount} pista${likedCount === 1 ? '' : 's'}`;
    if (offEl) offEl.textContent = `${offlineCount} guardada${offlineCount === 1 ? '' : 's'}`;

    const recents = this._getRecentTracks();
    const playAllBtn = document.getElementById('btnPlayRecentAll');
    playAllBtn?.classList.toggle('hidden', recents.length === 0);

    if (recents.length === 0) {
      document.getElementById('recentTracksList').innerHTML = `
        <div class="empty-state">
          <span class="empty-emoji">🎧</span>
          <p>Aún no has reproducido música</p>
          <small>Busca canciones en línea o importa tus MP3 locales</small>
        </div>`;
    } else {
      this._renderTrackList('recentTracksList', recents, '');
    }
  }

  renderLibrary() {
    document.querySelectorAll('#libraryFilters .filter-chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.filter === state.libraryFilter);
    });

    let list = [...state.tracks];
    if (state.libraryFilter === 'liked') list = list.filter((t) => t.liked);
    else if (state.libraryFilter === 'downloaded') list = list.filter((t) => t.sourceType === 'downloaded');
    else if (state.libraryFilter === 'local') list = list.filter((t) => t.sourceType === 'local');

    this._renderTrackList('libraryTracksList', list, 'No hay canciones en esta categoría');
  }

  renderDownloads() {
    const activeSec = document.getElementById('activeDownloadsSection');
    const activeList = document.getElementById('activeDownloadsList');

    if (state.activeDownloads.size > 0) {
      activeSec?.classList.remove('hidden');
      if (activeList) {
        activeList.innerHTML = Array.from(state.activeDownloads.values())
          .map(
            ({ track, progress }) => `
            <div class="track-item">
              <img class="track-thumb" src="${track.coverUrl || DEFAULT_COVER}" onerror="this.src='${DEFAULT_COVER}'" alt="" />
              <div class="track-info">
                <div class="track-title">${this._escape(track.title)}</div>
                <div class="track-sub">Descargando... ${progress}%</div>
                <div class="download-progress-bar">
                  <div class="download-progress-fill" style="width:${progress}%"></div>
                </div>
              </div>
            </div>`
          )
          .join('');
      }
    } else {
      activeSec?.classList.add('hidden');
    }

    const downloaded = state.tracks.filter((t) => t.sourceType === 'downloaded' || t.audioBlob instanceof Blob);
    this._renderTrackList('downloadedTracksList', downloaded, 'No tienes descargas internas guardadas');
    this.updateStorageCounters();
  }

  async updateStorageCounters() {
    const mb = await storage.estimateUsageMB();
    const badge = document.getElementById('storageUsedBadge');
    if (badge) badge.textContent = `${mb} MB usados`;
    const summary = document.getElementById('backupStorageSummary');
    if (summary) {
      summary.textContent = `Tienes ${state.tracks.length} canciones en tu biblioteca ocupando ${mb} MB de almacenamiento interno.`;
    }
  }
  _renderTrackList(containerId, tracks, emptyText) {
    const container = document.getElementById(containerId);
    if (!container) return;

    if (!tracks || tracks.length === 0) {
      container.innerHTML = `<div class="empty-state"><p>${emptyText}</p></div>`;
      return;
    }

    container.innerHTML = '';
    tracks.forEach((track) => {
      const isPlayingThis = state.currentTrack && state.currentTrack.id === track.id;
      const isSaved = downloadManager.isAlreadySaved(track.id);
      const isLocal = track.sourceType === 'local';

      const row = document.createElement('div');
      row.className = `track-item ${isPlayingThis ? 'playing' : ''}`;

      const badgeLabel = isLocal ? 'Local' : isSaved ? 'Offline' : (track.isFullTrack ? 'Completa' : '30s');
      const durText = track.duration ? this._formatTime(track.duration) : '';

      row.innerHTML = `
        <img class="track-thumb" src="${track.coverUrl || DEFAULT_COVER}" alt="" loading="lazy" />
        <div class="track-info">
          <div class="track-title">${this._escape(track.title)}</div>
          <div class="track-sub">
            <span class="track-tag">${badgeLabel}</span>
            <span>${this._escape(track.artist)}${durText ? ` • ${durText}` : ''}</span>
          </div>
        </div>
        <div class="track-actions">
          ${
            !isLocal && !isSaved
              ? `<button class="icon-btn sm btn-dl-row" title="Descargar sin internet"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg></button>`
              : ''
          }
          <button class="icon-btn sm btn-more-row" title="Opciones">⋮</button>
        </div>
      `;


      const thumbImg = row.querySelector('.track-thumb');
      if (thumbImg) {
        thumbImg.onerror = () => {
          thumbImg.src = DEFAULT_COVER;
        };
      }

      row.addEventListener('click', () => {
        audioEngine.playTrack(track, tracks);
      });

   const dlBtn = row.querySelector('.btn-dl-row');
   if (dlBtn) {
     dlBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
     dlBtn.addEventListener('click', (e) => {
       e.preventDefault();
       e.stopPropagation();
       downloadManager.downloadToApp(track);
     });
   }

   const moreBtn = row.querySelector('.btn-more-row');
   if (moreBtn) {
     moreBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
     moreBtn.addEventListener('click', (e) => {
       e.preventDefault();
       e.stopPropagation();
       this.openTrackActionSheet(track);
     });
   }

      container.appendChild(row);
    });
  }

  _bindPlayerControls() {
    document.getElementById('miniPlayer')?.addEventListener('click', () => this.openFullPlayer());
    document.getElementById('btnMinimizePlayer')?.addEventListener('click', () => this.closeFullPlayer());

    document.getElementById('btnMiniPlay')?.addEventListener('click', () => audioEngine.togglePlay());
    document.getElementById('btnMiniNext')?.addEventListener('click', () => audioEngine.next());
    document.getElementById('btnMiniLike')?.addEventListener('click', () => this.toggleLikeCurrent());

    document.getElementById('btnPlayPause')?.addEventListener('click', () => audioEngine.togglePlay());
    document.getElementById('btnNext')?.addEventListener('click', () => audioEngine.next());
    document.getElementById('btnPrev')?.addEventListener('click', () => audioEngine.prev());
    document.getElementById('btnPlayerLike')?.addEventListener('click', () => this.toggleLikeCurrent());

    document.getElementById('btnShuffle')?.addEventListener('click', (e) => {
      state.shuffle = !state.shuffle;
      e.currentTarget.classList.toggle('active', state.shuffle);
      this.showToast(state.shuffle ? 'Modo aleatorio activado' : 'Orden normal');
    });

 document.getElementById('btnRepeat')?.addEventListener('click', (e) => {
   const modes = ['off', 'all', 'one'];
   const next = modes[(modes.indexOf(state.repeatMode) + 1) % modes.length];
   state.repeatMode = next;
   const btn = e.currentTarget;
   btn.classList.toggle('active', next !== 'off');
   btn.innerHTML =
     next === 'one'
       ? '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path><text x="10" y="15" font-size="8" fill="currentColor" stroke="none" font-weight="bold">1</text></svg>'
       : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>';
   const labels = { off: 'Repetir desactivado', all: 'Repetir lista', one: 'Repetir canción actual' };
   this.showToast(labels[next]);
 });

    const seekBar = document.getElementById('playerSeekBar');
    seekBar?.addEventListener('input', () => {
      audioEngine.seekToPercent(seekBar.value);
    });

    document.getElementById('btnToggleLyrics')?.addEventListener('click', () => {
      state.ui.lyricsViewOpen = !state.ui.lyricsViewOpen;
      document.getElementById('playerArtworkStage')?.classList.toggle('hidden', state.ui.lyricsViewOpen);
      document.getElementById('playerLyricsStage')?.classList.toggle('hidden', !state.ui.lyricsViewOpen);
      document.getElementById('btnToggleLyrics')?.classList.toggle('active', state.ui.lyricsViewOpen);
      bus.emit('UI_PLAYER_STATE');
    });

    document.getElementById('btnToggleLyricsTools')?.addEventListener('click', () => {
      document.getElementById('lyricsToolsPanel')?.classList.toggle('hidden');
    });

    document.getElementById('btnSearchLyricsManual')?.addEventListener('click', () => {
      const q = document.getElementById('lyricsManualQuery')?.value;
      if (q) lyricsManager.searchOnline(q);
    });

    document.getElementById('btnOffsetMinus')?.addEventListener('click', () => lyricsManager.adjustOffset(-0.5));
    document.getElementById('btnOffsetPlus')?.addEventListener('click', () => lyricsManager.adjustOffset(0.5));

    document.getElementById('btnOpenQueue')?.addEventListener('click', () => this.openQueueModal());
    document.getElementById('btnOpenAudioSettings')?.addEventListener('click', () => this.openModal('modalEqualizer'));
    document.getElementById('btnPlayerOptions')?.addEventListener('click', () => {
      if (state.currentTrack) this.openTrackActionSheet(state.currentTrack);
    });
    document.getElementById('btnEditCover')?.addEventListener('click', () => {
      if (state.currentTrack) this.openCoverEditor(state.currentTrack);
    });

    document.getElementById('btnPocketMode')?.addEventListener('click', () => {
      state.ui.pocketModeOpen = true;
      document.getElementById('pocketModeOverlay')?.classList.remove('hidden');
    });
  }

  openFullPlayer() {
    if (!state.currentTrack) return;
    state.ui.fullPlayerOpen = true;
    document.getElementById('fullPlayer')?.classList.remove('hidden');
    bus.emit('UI_PLAYER_STATE');
  }

  closeFullPlayer() {
    state.ui.fullPlayerOpen = false;
    document.getElementById('fullPlayer')?.classList.add('hidden');
    bus.emit('UI_PLAYER_STATE');
  }

  async toggleLikeCurrent() {
    const track = state.currentTrack;
    if (!track) return;

    track.liked = !track.liked;
    const idx = state.tracks.findIndex((t) => t.id === track.id);
    if (idx !== -1) {
      state.tracks[idx].liked = track.liked;
      await storage.saveTrack(state.tracks[idx]);
    } else if (track.liked) {
      const copy = { ...track, addedAt: Date.now() };
      state.tracks.unshift(copy);
      await storage.saveTrack(copy);
    }
    this._syncLikeIcons();
    this.refreshAllViews();
    this.showToast(track.liked ? '❤️ Añadida a Me Gusta' : 'Quitada de Me Gusta');
  }

  refreshAllViews() {
    this.renderHome();
    this.renderLibrary();
    this.renderDownloads();
    if (state.searchResults.length > 0) {
      this._renderTrackList('searchResultsList', state.searchResults, '');
    }
    this.updateStorageCounters();
  }

  _syncLikeIcons() {

    const liked = Boolean(state.currentTrack && state.currentTrack.liked);
    const icon = liked ? '❤️' : '🤍';
    const b1 = document.getElementById('btnMiniLike');
    const b2 = document.getElementById('btnPlayerLike');
    if (b1) b1.textContent = icon;
    if (b2) b2.textContent = icon;
  }

  _bindDrawerAndModals() {
    const drawer = document.getElementById('sideDrawer');
    const drawerBg = document.getElementById('drawerBackdrop');

    const closeDrawer = () => {
      drawer?.classList.add('hidden');
      drawerBg?.classList.add('hidden');
    };

    document.getElementById('btnOpenDrawer')?.addEventListener('click', () => {
      this.closeAllModals();
      drawer?.classList.remove('hidden');
      drawerBg?.classList.remove('hidden');
    });

    document.getElementById('btnCloseDrawer')?.addEventListener('click', closeDrawer);
    drawerBg?.addEventListener('click', closeDrawer);

    document.querySelectorAll('.drawer-item[data-modal]').forEach((item) => {
      item.addEventListener('click', () => {
        const target = item.dataset.modal;
        closeDrawer();
        this.openModal(target);
      });
    });

    document.getElementById('btnCheckUpdates')?.addEventListener('click', async () => {
      closeDrawer();
      this.showToast('Buscando actualizaciones...');
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          await reg.update();
          if (reg.waiting) {
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            window.location.reload();
            return;
          }
        }
      }
      this.showToast('✅ Tienes la última versión de Musicadox');
    });

    document.getElementById('modalBackdrop')?.addEventListener('click', () => this.closeAllModals());
    document.querySelectorAll('.close-modal').forEach((btn) => {
      btn.addEventListener('click', () => this.closeAllModals());
    });

    document.querySelectorAll('.help-accordion details').forEach((det) => {
      det.addEventListener('toggle', () => {
        if (det.open) {
          document.querySelectorAll('.help-accordion details').forEach((other) => {
            if (other !== det) other.open = false;
          });
        }
      });
    });

    document.querySelectorAll('.eq-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        audioEngine.applyEqPreset(btn.dataset.eq);
        document.querySelectorAll('.eq-btn').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    document.getElementById('toggleNormalizer')?.addEventListener('change', (e) => {
      audioEngine.setNormalizer(e.target.checked);
    });

    document.querySelectorAll('.speed-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        audioEngine.setPlaybackSpeed(btn.dataset.speed);
        document.querySelectorAll('.speed-btn').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    const timerInput = document.getElementById('customTimerInput');
    timerInput?.addEventListener('input', () => {
      timerInput.value = timerInput.value.replace(/[^0-9]/g, '').slice(0, 3);
    });

    document.querySelectorAll('.timer-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        audioEngine.startSleepTimer(btn.dataset.mins);
        this.closeAllModals();
        this.showToast(`⏱️ Se pausará en ${btn.dataset.mins} minutos`);
      });
    });

    document.getElementById('btnStartCustomTimer')?.addEventListener('click', () => {
      const val = parseInt(timerInput?.value || '0', 10);
      if (!val || val < 1 || val > 999) {
        this.showToast('Ingresa un número entre 1 y 999 minutos');
        return;
      }
      audioEngine.startSleepTimer(val);
      if (timerInput) timerInput.value = '';
      this.closeAllModals();
      this.showToast(`⏱️ Se pausará en ${val} minuto${val === 1 ? '' : 's'}`);
    });

    document.getElementById('btnCancelTimer')?.addEventListener('click', () => {
      audioEngine.cancelSleepTimer();
      this.closeAllModals();
      this.showToast('Temporizador cancelado');
    });

    document.getElementById('actPlayNext')?.addEventListener('click', () => {
      const t = state.ui.selectedTrackForAction;
      this.closeAllModals();
      if (t) audioEngine.playNextInQueue(t);
    });

    document.getElementById('actDownloadApp')?.addEventListener('click', () => {
      const t = state.ui.selectedTrackForAction;
      this.closeAllModals();
      if (t) downloadManager.downloadToApp(t);
    });

    document.getElementById('actExportDevice')?.addEventListener('click', () => {
      const t = state.ui.selectedTrackForAction;
      this.closeAllModals();
      if (t) downloadManager.exportToDevice(t);
    });

    document.getElementById('actEditTrack')?.addEventListener('click', () => {
      const t = state.ui.selectedTrackForAction;
      this.closeAllModals();
      if (t) this.openCoverEditor(t);
    });

    document.getElementById('actRemoveTrack')?.addEventListener('click', () => {
      const t = state.ui.selectedTrackForAction;
      this.closeAllModals();
      if (t) this.requestSafeDelete(t);
    });

    document.getElementById('btnConfirmDeleteYes')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const trackId = state.ui.pendingDeleteId;
      if (!trackId) return;

      btn.disabled = true;
      try {
        await this.executeSafeDelete(trackId);
      } finally {
        btn.disabled = false;
        state.ui.pendingDeleteId = null;
        this.closeAllModals();
      }
    });

    document.getElementById('btnDownloadCoverImg')?.addEventListener('click', () => {
      const t = state.ui.selectedTrackForAction || state.currentTrack;
      if (t) coverManager.downloadCoverImage(t);
    });

    document.getElementById('btnChangeCoverImg')?.addEventListener('click', () => {
      document.getElementById('hiddenCoverInput')?.click();
    });

    document.getElementById('btnSaveTrackMeta')?.addEventListener('click', async () => {
      const t = state.ui.selectedTrackForAction || state.currentTrack;
      if (!t) return;
      const title = document.getElementById('editTrackTitleInput')?.value;
      const artist = document.getElementById('editTrackArtistInput')?.value;
      await coverManager.updateTrackCoverAndMeta(t.id, {
        title,
        artist,
        newImageFile: this.editingCoverFile
      });
      this.editingCoverFile = null;
      this.closeAllModals();
    });

    document.getElementById('btnExportBackup')?.addEventListener('click', () => this.exportBackupJson());
    document.getElementById('btnImportBackup')?.addEventListener('click', () => {
      document.getElementById('hiddenBackupInput')?.click();
    });
    document.getElementById('btnRestoreIgnored')?.addEventListener('click', async () => {
      await storage.clearIgnored();
      this.showToast('Lista de canciones ocultas restaurada');
    });
    document.getElementById('btnRepairCache')?.addEventListener('click', async () => {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      this.showToast('Interfaz reparada. Recargando...');
      setTimeout(() => window.location.reload(), 900);
    });
  }

  openModal(modalId) {
    this.closeAllModals();
    document.getElementById('modalBackdrop')?.classList.remove('hidden');
    document.getElementById(modalId)?.classList.remove('hidden');
  }

  closeAllModals() {
    document.getElementById('modalBackdrop')?.classList.add('hidden');
    document.querySelectorAll('.bottom-modal').forEach((m) => m.classList.add('hidden'));
  }

  openTrackActionSheet(track) {
    state.ui.selectedTrackForAction = track;
    const titleEl = document.getElementById('actionModalTrackTitle');
    if (titleEl) titleEl.textContent = track.title;

    const inLib = state.tracks.some((t) => t.id === track.id);
    const isSaved = downloadManager.isAlreadySaved(track.id);

    document.getElementById('actDownloadApp')?.classList.toggle('hidden', isSaved || track.sourceType === 'local');
    document.getElementById('actRemoveTrack')?.classList.toggle('hidden', !inLib);
    this.openModal('modalTrackActions');
  }

  openCoverEditor(track) {
    state.ui.selectedTrackForAction = track;
    this.editingCoverFile = null;
    const img = document.getElementById('editorCoverPreview');
    const tIn = document.getElementById('editTrackTitleInput');
    const aIn = document.getElementById('editTrackArtistInput');
    if (img) {
      img.onerror = () => { img.src = DEFAULT_COVER; };
      img.src = track.coverUrl || DEFAULT_COVER;
    }
    if (tIn) tIn.value = track.title || '';
    if (aIn) aIn.value = track.artist || '';
    this.openModal('modalCoverEditor');
  }

  openQueueModal() {
    this._renderTrackList('queueListContainer', state.queue, 'La cola está vacía');
    this.openModal('modalQueue');
  }

  requestSafeDelete(track) {
    state.ui.pendingDeleteId = track.id;
    const msg = document.getElementById('confirmDeleteMsg');
    if (msg) {
      msg.innerHTML = `¿Seguro que quieres quitar <strong>"${this._escape(track.title)}"</strong> de Musicadox?<br><br>El archivo original en tu dispositivo <strong>NO se borrará</strong>.`;
    }
    this.openModal('modalConfirmDelete');
  }

  async executeSafeDelete(trackId) {
    const idx = state.tracks.findIndex((t) => t.id === trackId);
    if (idx === -1) return;

    const target = state.tracks[idx];
    if (target.fingerprint) {
      await storage.addIgnored(target.fingerprint);
    }

    if (state.currentTrack && state.currentTrack.id === trackId) {
      if (state.queue.length > 1) {
        audioEngine.next();
      } else {
        audioEngine.pause();
        state.currentTrack = null;
        document.getElementById('miniPlayer')?.classList.add('hidden');
        this.closeFullPlayer();
      }
    }

    state.tracks.splice(idx, 1);
    state.queue = state.queue.filter((t) => t.id !== trackId);
    await storage.deleteTrack(trackId);
    this.refreshAllViews();
    this.showToast('Quitada de Musicadox (archivo original intacto)');
  }

  _bindInputsAndGestures() {
    document.getElementById('hiddenAudioInput')?.addEventListener('change', (e) => {
      importer.importFileList(e.target.files);
      e.target.value = '';
    });

    document.getElementById('hiddenWallpaperInput')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        state.settings.wallpaperType = 'custom';
        state.settings.wallpaperValue = reader.result;
        storage.saveMeta('settings', state.settings);
        this.applySavedVisualSettings();
        this.showToast('Fondo personalizado aplicado');
      };
      reader.readAsDataURL(file);
      e.target.value = '';
    });

    document.getElementById('wallpaperOpacitySlider')?.addEventListener('input', (e) => {
      state.settings.wallpaperOpacity = Number(e.target.value);
      storage.saveMeta('settings', state.settings);
      this.applySavedVisualSettings();
    });

    document.getElementById('btnUploadWallpaper')?.addEventListener('click', () => {
      document.getElementById('hiddenWallpaperInput')?.click();
    });

    document.getElementById('btnResetWallpaper')?.addEventListener('click', () => {
      state.settings.wallpaperType = 'preset';
      state.settings.wallpaperValue = 'none';
      storage.saveMeta('settings', state.settings);
      this.applySavedVisualSettings();
    });

    document.getElementById('hiddenCoverInput')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      this.editingCoverFile = file;
      const preview = document.getElementById('editorCoverPreview');
      if (preview) preview.src = URL.createObjectURL(file);
      e.target.value = '';
    });

    document.getElementById('hiddenBackupInput')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.importBackupJson(file);
      e.target.value = '';
    });

    const unlockBtn = document.getElementById('btnUnlockPocket');
    const fillBar = document.getElementById('pocketUnlockFill');
    const startHold = () => {
      if (fillBar) {
        fillBar.style.transition = 'width 1.5s linear';
        fillBar.style.width = '100%';
      }
      this.pocketHoldTimer = setTimeout(() => {
        state.ui.pocketModeOpen = false;
        document.getElementById('pocketModeOverlay')?.classList.add('hidden');
        if (fillBar) {
          fillBar.style.transition = 'none';
          fillBar.style.width = '0%';
        }
      }, 1500);
    };
    const cancelHold = () => {
      clearTimeout(this.pocketHoldTimer);
      if (fillBar) {
        fillBar.style.transition = 'none';
        fillBar.style.width = '0%';
      }
    };

    unlockBtn?.addEventListener('pointerdown', startHold);
    unlockBtn?.addEventListener('pointerup', cancelHold);
    unlockBtn?.addEventListener('pointerleave', cancelHold);

    const artStage = document.getElementById('playerArtworkStage');
    let touchStartX = 0;
    artStage?.addEventListener('touchstart', (e) => {
      touchStartX = e.changedTouches[0].clientX;
    }, { passive: true });
    artStage?.addEventListener('touchend', (e) => {
      const diff = e.changedTouches[0].clientX - touchStartX;
      if (Math.abs(diff) > 65) {
        if (diff < 0) audioEngine.next();
        else audioEngine.prev();
      }
    }, { passive: true });
  }

  _bindBusEvents() {
    bus.on('TRACK_CHANGED', (track) => {
      if (!track) return;
      const cover = track.coverUrl || DEFAULT_COVER;
      document.getElementById('miniPlayer')?.classList.remove('hidden');

      const miniCover = document.getElementById('miniCover');
      const playerCover = document.getElementById('playerCover');
      const ambient = document.getElementById('fullPlayerAmbient');

      if (miniCover) {
        miniCover.onerror = () => { miniCover.src = DEFAULT_COVER; };
        miniCover.src = cover;
      }
      if (playerCover) {
        playerCover.onerror = () => { playerCover.src = DEFAULT_COVER; };
        playerCover.src = cover;
      }
      if (ambient) ambient.style.backgroundImage = `url("${cover}")`;

      const miniTitle = document.getElementById('miniTitle');
      const miniArtist = document.getElementById('miniArtist');
      const pTitle = document.getElementById('playerTitle');
      const pArtist = document.getElementById('playerArtist');
      const srcLabel = document.getElementById('playerSourceLabel');

      if (miniTitle) miniTitle.textContent = track.title;
      if (miniArtist) miniArtist.textContent = track.artist;
      if (pTitle) pTitle.textContent = track.title;
      if (pArtist) pArtist.textContent = track.artist;
      if (srcLabel) {
        srcLabel.textContent =
          track.sourceType === 'local'
            ? 'Archivo Local'
            : track.sourceType === 'downloaded'
            ? 'Descarga Offline'
            : 'Streaming en Línea';
      }

      this._syncLikeIcons();
      this.refreshAllViews();
    });

    bus.on('PLAY_STATE_CHANGED', (playing) => {
      const svgMini = playing
        ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>'
        : '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>';
      const svgFull = playing
        ? '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>'
        : '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>';
      const b1 = document.getElementById('btnMiniPlay');
      const b2 = document.getElementById('btnPlayPause');
      if (b1) b1.innerHTML = svgMini;
      if (b2) b2.innerHTML = svgFull;
    });

    bus.on('TIME_UPDATE', ({ current, duration, percent }) => {
      const miniFill = document.getElementById('miniProgressFill');
      const seekBar = document.getElementById('playerSeekBar');
      const curEl = document.getElementById('playerCurrentTime');
      const totEl = document.getElementById('playerTotalTime');

      if (miniFill) miniFill.style.width = `${percent}%`;
      if (seekBar) seekBar.value = percent;
      if (curEl) curEl.textContent = this._formatTime(current);
      if (totEl) totEl.textContent = this._formatTime(duration);
    });

    bus.on('SLEEP_TIMER_TICK', (remainingSec) => {
      const badge = document.getElementById('sleepBadge');
      const cancelBtn = document.getElementById('btnCancelTimer');
      if (remainingSec > 0) {
        badge?.classList.remove('hidden');
        cancelBtn?.classList.remove('hidden');
        if (badge) badge.textContent = `⏱️ ${this._formatTime(remainingSec)}`;
      } else {
        badge?.classList.add('hidden');
        cancelBtn?.classList.add('hidden');
      }
    });

    bus.on('LIBRARY_UPDATED', () => this.refreshAllViews());
    bus.on('RECENT_UPDATED', () => this.renderHome());
    bus.on('DOWNLOADS_UPDATED', () => this.renderDownloads());
    bus.on('DOWNLOAD_PROGRESS', () => this.renderDownloads());
    bus.on('QUEUE_UPDATED', () => {
      if (!document.getElementById('modalQueue')?.classList.contains('hidden')) {
        this.openQueueModal();
      }
    });
    bus.on('TOAST', (msg) => this.showToast(msg));

    const updateNet = () => {
      state.isOnline = navigator.onLine;
      const pill = document.getElementById('networkStatus');
      const txt = document.getElementById('networkText');
      if (pill) {
        pill.classList.toggle('online', state.isOnline);
        pill.classList.toggle('offline', !state.isOnline);
      }
      if (txt) txt.textContent = state.isOnline ? 'En línea' : 'Sin internet';
    };
    window.addEventListener('online', updateNet);
    window.addEventListener('offline', updateNet);
    updateNet();
  }

  exportBackupJson() {
    const data = {
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: state.settings,
      recentIds: state.recentIds,
      likedIds: state.tracks.filter((t) => t.liked).map((t) => t.id)
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Musicadox_Respaldo_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    this.showToast('📤 Respaldo exportado');
  }

  async importBackupJson(file) {
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (data.settings) {
        state.settings = { ...state.settings, ...data.settings };
        await storage.saveMeta('settings', state.settings);
        this.applySavedVisualSettings();
      }
      if (Array.isArray(data.likedIds)) {
        const likedSet = new Set(data.likedIds);
        for (const t of state.tracks) {
          if (likedSet.has(t.id)) {
            t.liked = true;
            await storage.saveTrack(t);
          }
        }
      }
      this.refreshAllViews();
      this.showToast('✅ Respaldo restaurado');
    } catch (_) {
      this.showToast('❌ Archivo de respaldo inválido');
    }
  }

  showToast(message) {
    const el = document.getElementById('toastNotification');
    if (!el) return;
    el.textContent = message;
    el.classList.remove('hidden');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  _formatTime(sec) {
    if (!sec || isNaN(sec) || !isFinite(sec)) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  _escape(str) {
    const d = document.createElement('div');
    d.textContent = str || '';
    return d.innerHTML;
  }
}

export const ui = new UIController();
