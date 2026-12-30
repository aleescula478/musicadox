import { bus } from './01-eventBus.js';
import { state, DEFAULT_COVER } from './02-state.js';
import { storage } from './03-storage.js';

class AudioEngine {
  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'auto';

    this.audioCtx = null;
    this.sourceNode = null;
    this.bassFilter = null;
    this.midFilter = null;
    this.trebleFilter = null;
    this.compressor = null;
    this.analyser = null;
    this.webAudioConnected = false;

    this.currentObjectUrl = null;
    this.playToken = 0;
    this.sleepInterval = null;

    this._bindAudioEvents();
    this._bindMediaSession();
  }

  _initWebAudio() {
    if (this.audioCtx) {
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      return;
    }

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    try {
      this.audioCtx = new AudioContextClass();

      this.bassFilter = this.audioCtx.createBiquadFilter();
      this.bassFilter.type = 'lowshelf';
      this.bassFilter.frequency.value = 150;

      this.midFilter = this.audioCtx.createBiquadFilter();
      this.midFilter.type = 'peaking';
      this.midFilter.frequency.value = 1000;
      this.midFilter.Q.value = 1;

      this.trebleFilter = this.audioCtx.createBiquadFilter();
      this.trebleFilter.type = 'highshelf';
      this.trebleFilter.frequency.value = 3500;

      this.compressor = this.audioCtx.createDynamicsCompressor();
      this.compressor.threshold.value = -18;
      this.compressor.knee.value = 24;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.005;
      this.compressor.release.value = 0.25;

      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.82;

      this.sourceNode = this.audioCtx.createMediaElementSource(this.audio);
      this._rewireGraph();
      this.webAudioConnected = true;

      this.applyEqPreset(state.settings.eqPreset);
    } catch (err) {
      console.warn('[AudioEngine] Web Audio no disponible para este flujo:', err);
    }
  }

  _rewireGraph() {
    if (!this.sourceNode || !this.audioCtx) return;
    try {
      this.sourceNode.disconnect();
      this.bassFilter.disconnect();
      this.midFilter.disconnect();
      this.trebleFilter.disconnect();
      this.compressor.disconnect();
      this.analyser.disconnect();

      this.sourceNode.connect(this.bassFilter);
      this.bassFilter.connect(this.midFilter);
      this.midFilter.connect(this.trebleFilter);

      if (state.settings.normalizer) {
        this.trebleFilter.connect(this.compressor);
        this.compressor.connect(this.analyser);
      } else {
        this.trebleFilter.connect(this.analyser);
      }
      this.analyser.connect(this.audioCtx.destination);
    } catch (_) {}
  }

  applyEqPreset(preset) {
    state.settings.eqPreset = preset;
    storage.saveMeta('settings', state.settings);

    if (!this.bassFilter) return;
    const profiles = {
      normal: { bass: 0, mid: 0, treble: 0 },
      bass: { bass: 8.5, mid: -1.5, treble: 2 },
      vocal: { bass: -2, mid: 6, treble: 3.5 },
      electronic: { bass: 6.5, mid: -2, treble: 6 }
    };
    const p = profiles[preset] || profiles.normal;
    this.bassFilter.gain.value = p.bass;
    this.midFilter.gain.value = p.mid;
    this.trebleFilter.gain.value = p.treble;
  }

  setNormalizer(enabled) {
    state.settings.normalizer = Boolean(enabled);
    storage.saveMeta('settings', state.settings);
    this._rewireGraph();
  }

  setPlaybackSpeed(speed) {
    const valid = Number(speed) || 1;
    state.settings.playbackSpeed = valid;
    this.audio.playbackRate = valid;
    storage.saveMeta('settings', state.settings);
  }

  async playTrack(track, customQueue = null) {
    if (!track) return;
    const token = ++this.playToken;

    if (Array.isArray(customQueue) && customQueue.length > 0) {
      state.queue = [...customQueue];
      state.queueIndex = state.queue.findIndex((t) => t.id === track.id);
    } else if (!state.queue.some((t) => t.id === track.id)) {
      state.queue = [track];
      state.queueIndex = 0;
    } else {
      state.queueIndex = state.queue.findIndex((t) => t.id === track.id);
    }

    this.audio.pause();
    if (this.currentObjectUrl) {
      URL.revokeObjectURL(this.currentObjectUrl);
      this.currentObjectUrl = null;
    }

    state.currentTrack = track;
    bus.emit('TRACK_CHANGED', track);

    try {
      let playableUrl = '';
      let isLocalBlob = false;

      if (track.audioBlob instanceof Blob) {
        this.currentObjectUrl = URL.createObjectURL(track.audioBlob);
        playableUrl = this.currentObjectUrl;
        isLocalBlob = true;
      } else if (track.fileHandle) {
        const perm = await track.fileHandle.queryPermission({ mode: 'read' });
        if (perm !== 'granted') {
          const req = await track.fileHandle.requestPermission({ mode: 'read' });
          if (req !== 'granted') {
            bus.emit('TOAST', 'Permiso requerido para leer el archivo local');
            return;
          }
        }
        const file = await track.fileHandle.getFile();
        this.currentObjectUrl = URL.createObjectURL(file);
        playableUrl = this.currentObjectUrl;
        isLocalBlob = true;
      } else if (track.streamUrl) {
        playableUrl = track.streamUrl;
      }

      if (!playableUrl) {
        throw new Error('Sin fuente de audio disponible');
      }

      if (token !== this.playToken) return;

      if (isLocalBlob) {
        this.audio.crossOrigin = 'anonymous';
        this._initWebAudio();
      } else {
        if (!this.webAudioConnected) {
          this.audio.removeAttribute('crossOrigin');
        }
      }

      this.audio.src = playableUrl;
      this.audio.playbackRate = state.settings.playbackSpeed || 1;

      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume().catch(() => {});
      }

      this._updateMediaSession(track);
      await this.audio.play();
      if (token !== this.playToken) return;

      state.isPlaying = true;
      this._recordRecent(track);
      this._updateMediaSession(track);
      bus.emit('PLAY_STATE_CHANGED', true);
    } catch (err) {
      if (token !== this.playToken) return;
      console.error('[AudioEngine] Error al reproducir:', err);
      state.isPlaying = false;
      bus.emit('PLAY_STATE_CHANGED', false);
      bus.emit('TOAST', 'No se pudo reproducir esta pista. Saltando...');
      if (state.queue.length > 1) {
        setTimeout(() => this.next(), 900);
      }
    }
  }

  togglePlay() {
    if (!state.currentTrack) return;
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    if (this.audio.paused) {
      this.audio.play().then(() => {
        state.isPlaying = true;
        bus.emit('PLAY_STATE_CHANGED', true);
      }).catch(() => {});
    } else {
      this.audio.pause();
      state.isPlaying = false;
      bus.emit('PLAY_STATE_CHANGED', false);
    }
  }

  pause() {
    if (!this.audio.paused) {
      this.audio.pause();
      state.isPlaying = false;
      bus.emit('PLAY_STATE_CHANGED', false);
    }
  }

  seekToPercent(percent) {
    if (!this.audio.duration || isNaN(this.audio.duration)) return;
    const target = (Math.max(0, Math.min(100, percent)) / 100) * this.audio.duration;
    this.audio.currentTime = target;
    this._updatePositionState();
  }

  seekToSeconds(seconds) {
    if (!this.audio.duration || isNaN(this.audio.duration)) return;
    this.audio.currentTime = Math.max(0, Math.min(this.audio.duration, seconds));
    this._updatePositionState();
  }

  next() {
    if (!state.queue.length) return;
    if (state.repeatMode === 'one' && state.currentTrack) {
      this.seekToSeconds(0);
      this.audio.play().catch(() => {});
      return;
    }

    let nextIdx = state.queueIndex + 1;
    if (state.shuffle && state.queue.length > 1) {
      do {
        nextIdx = Math.floor(Math.random() * state.queue.length);
      } while (nextIdx === state.queueIndex);
    } else if (nextIdx >= state.queue.length) {
      if (state.repeatMode === 'all') {
        nextIdx = 0;
      } else {
        this.pause();
        this.seekToSeconds(0);
        return;
      }
    }

    this.playTrack(state.queue[nextIdx]);
  }

  prev() {
    if (!state.queue.length) return;
    if (this.audio.currentTime > 4) {
      this.seekToSeconds(0);
      return;
    }
    let prevIdx = state.queueIndex - 1;
    if (prevIdx < 0) {
      prevIdx = state.repeatMode === 'all' ? state.queue.length - 1 : 0;
    }
    this.playTrack(state.queue[prevIdx]);
  }

  playNextInQueue(track) {
    if (!track) return;
    if (!state.queue.length) {
      this.playTrack(track);
      return;
    }
    const existingIdx = state.queue.findIndex((t) => t.id === track.id);
    if (existingIdx !== -1 && existingIdx !== state.queueIndex) {
      state.queue.splice(existingIdx, 1);
      if (existingIdx < state.queueIndex) state.queueIndex--;
    }
    state.queue.splice(state.queueIndex + 1, 0, track);
    bus.emit('QUEUE_UPDATED');
    bus.emit('TOAST', `"${track.title}" sonará a continuación`);
  }

  startSleepTimer(minutes) {
    this.cancelSleepTimer();
    const mins = Math.max(1, Math.min(999, Math.floor(Number(minutes))));
    const totalSec = mins * 60;
    state.sleepTimer.active = true;
    state.sleepTimer.remainingSec = totalSec;
    bus.emit('SLEEP_TIMER_TICK', totalSec);

    this.sleepInterval = setInterval(() => {
      state.sleepTimer.remainingSec -= 1;
      if (state.sleepTimer.remainingSec <= 0) {
        this.cancelSleepTimer();
        this.pause();
        bus.emit('TOAST', 'Temporizador finalizado: música pausada');
      } else {
        bus.emit('SLEEP_TIMER_TICK', state.sleepTimer.remainingSec);
      }
    }, 1000);
  }

  cancelSleepTimer() {
    if (this.sleepInterval) {
      clearInterval(this.sleepInterval);
      this.sleepInterval = null;
    }
    state.sleepTimer.active = false;
    state.sleepTimer.remainingSec = 0;
    bus.emit('SLEEP_TIMER_TICK', 0);
  }

  _recordRecent(track) {
    state.recentIds = [track.id, ...state.recentIds.filter((id) => id !== track.id)].slice(0, 15);
    storage.saveMeta('recentIds', state.recentIds);
    bus.emit('RECENT_UPDATED');
  }

  _bindAudioEvents() {
    this.audio.addEventListener('timeupdate', () => {
      const current = this.audio.currentTime || 0;
      const duration = this.audio.duration || 0;
      const percent = duration > 0 ? (current / duration) * 100 : 0;
      bus.emit('TIME_UPDATE', { current, duration, percent });
    });

    this.audio.addEventListener('loadedmetadata', () => {
      this._updatePositionState();
    });

    this.audio.addEventListener('ended', () => {
      this.next();
    });

    this.audio.addEventListener('pause', () => {
      state.isPlaying = false;
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'paused';
      }
      bus.emit('PLAY_STATE_CHANGED', false);
    });

    this.audio.addEventListener('play', () => {
      state.isPlaying = true;
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'playing';
      }
      bus.emit('PLAY_STATE_CHANGED', true);
    });
  }

  _bindMediaSession() {
    if (!('mediaSession' in navigator)) return;

    navigator.mediaSession.setActionHandler('play', () => this.togglePlay());
    navigator.mediaSession.setActionHandler('pause', () => this.pause());
    navigator.mediaSession.setActionHandler('previoustrack', () => this.prev());
    navigator.mediaSession.setActionHandler('nexttrack', () => this.next());
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (details.seekTime !== undefined) this.seekToSeconds(details.seekTime);
    });
  }

  _updateMediaSession(track) {
    if (!('mediaSession' in navigator) || !track) return;
    const fallbackIcon = new URL('./icons/icon-512.png', window.location.href).href;
    const rawCover = track.coverUrl || '';
    const artworkList = [{ src: fallbackIcon, sizes: '512x512', type: 'image/png' }];
    if (rawCover.startsWith('http') || rawCover.startsWith('blob:')) {
      artworkList.unshift({ src: rawCover, sizes: '512x512', type: 'image/png' });
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || 'Musicadox',
      artist: track.artist || 'Artista desconocido',
      album: 'Musicadox',
      artwork: artworkList
    });
    navigator.mediaSession.playbackState = this.audio.paused ? 'paused' : 'playing';
    this._updatePositionState();
  }

  _updatePositionState() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    if (this.audio.duration && !isNaN(this.audio.duration) && isFinite(this.audio.duration)) {
      try {
        navigator.mediaSession.setPositionState({
          duration: this.audio.duration,
          playbackRate: this.audio.playbackRate || 1,
          position: Math.min(this.audio.currentTime || 0, this.audio.duration)
        });
      } catch (_) {}
    }
  }
}

export const audioEngine = new AudioEngine();
