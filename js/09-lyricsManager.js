import { bus } from './01-eventBus.js';
import { state } from './02-state.js';
import { storage } from './03-storage.js';
import { audioEngine } from './04-audioEngine.js';

class LyricsManager {
  constructor() {
    this.lines = [];
    this.isSynced = false;
    this.offsetSec = 0;
    this.activeTrackId = null;
    this.lastActiveIndex = -1;

    bus.on('TRACK_CHANGED', (track) => this.loadForTrack(track));
    bus.on('TIME_UPDATE', ({ current }) => this.syncToTime(current));
  }

  async loadForTrack(track) {
    if (!track) return;
    this.activeTrackId = track.id;
    this.lines = [];
    this.isSynced = false;
    this.offsetSec = 0;
    this.lastActiveIndex = -1;

    const statusEl = document.getElementById('lyricsSyncStatus');
    const container = document.getElementById('lyricsScrollContainer');
    if (statusEl) statusEl.textContent = 'Buscando letra...';
    if (container) {
      container.innerHTML = `<p class="lyric-line active">Buscando letra para "${this._escape(track.title)}"...</p>`;
    }

    const cached = await storage.getLyrics(track.id);
    if (this.activeTrackId !== track.id) return;

    if (cached && Array.isArray(cached.lines) && cached.lines.length > 0) {
      this.lines = cached.lines;
      this.isSynced = Boolean(cached.isSynced);
      this.offsetSec = Number(cached.offsetSec) || 0;
      this._renderLyrics(this.isSynced ? 'Letra sincronizada (Guardada)' : 'Letra guardada');
      return;
    }

    if (!navigator.onLine) {
      if (statusEl) statusEl.textContent = 'Sin internet';
      if (container) {
        container.innerHTML = `<p class="lyric-line">Sin conexión para buscar letra nueva.</p>`;
      }
      return;
    }

    const cleanTitle = this._cleanQuery(track.title);
    const cleanArtist = this._cleanQuery(track.artist);
    await this.searchOnline(`${cleanArtist} ${cleanTitle}`, track.id, true);
  }

  _cleanQuery(str) {
    return (str || '')
      .replace(/\[.*?\]|\(.*?\)|【.*?】/g, '')
      .replace(/official|video|audio|lyrics|letra|cover|ft\.|feat\./gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  async searchOnline(query, targetTrackId = this.activeTrackId, silentFallback = false) {
    const q = (query || '').trim();
    if (!q) return;

    const statusEl = document.getElementById('lyricsSyncStatus');
    const container = document.getElementById('lyricsScrollContainer');
    if (statusEl) statusEl.textContent = 'Buscando letra...';

    try {
      const lrcBase = ['https:/', 'lrclib.net', 'api', 'search'].join('/');
      const url = `${lrcBase}?q=${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        headers: { 'Lrclib-Client': 'Musicadox/1.0' }
      });

      const results = res.ok ? await res.json() : [];
      if (this.activeTrackId !== targetTrackId) return;

      const best = Array.isArray(results)
        ? results.find((r) => r.syncedLyrics) || results.find((r) => r.plainLyrics)
        : null;

      if (best) {
        if (best.syncedLyrics) {
          this.lines = this._parseLRC(best.syncedLyrics);
          this.isSynced = true;
        } else {
          this.lines = best.plainLyrics
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .map((text) => ({ time: null, text }));
          this.isSynced = false;
        }
      } else {
        const track = state.currentTrack;
        if (track && track.artist && track.title) {
          const ovhBase = ['https:/', 'api.lyrics.ovh', 'v1'].join('/');
          const ovhUrl = `${ovhBase}/${encodeURIComponent(this._cleanQuery(track.artist))}/${encodeURIComponent(this._cleanQuery(track.title))}`;
          const ovhRes = await fetch(ovhUrl);
          if (ovhRes.ok) {
            const ovhData = await ovhRes.json();
            if (ovhData && ovhData.lyrics) {
              this.lines = ovhData.lyrics
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean)
                .map((text) => ({ time: null, text }));
              this.isSynced = false;
            }
          }
        }
      }

      if (this.activeTrackId !== targetTrackId) return;

      if (!this.lines.length) {
        if (statusEl) statusEl.textContent = 'No encontrada';
        if (container) {
          container.innerHTML = `<p class="lyric-line">No se encontró letra. Toca ⚙️ arriba para buscar con otro nombre.</p>`;
        }
        return;
      }

      this.offsetSec = 0;
      this.lastActiveIndex = -1;

      if (targetTrackId) {
        await storage.saveLyrics(targetTrackId, {
          lines: this.lines,
          isSynced: this.isSynced,
          offsetSec: 0
        });
      }

      this._renderLyrics(this.isSynced ? 'Sincronizada en tiempo real' : 'Letra estándar');
    } catch (_) {
      if (this.activeTrackId !== targetTrackId) return;
      if (statusEl) statusEl.textContent = silentFallback ? 'Sin letra automática' : 'Sin resultados';
      if (container) {
        container.innerHTML = `<p class="lyric-line">No se encontró letra para esta pista. Prueba buscarla en ⚙️.</p>`;
      }
    }
  }

  _parseLRC(lrcText) {
    const parsed = [];
    const regex = /\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/;
    for (const rawLine of lrcText.split('\n')) {
      const match = rawLine.match(regex);
      if (match) {
        const mins = parseInt(match[1], 10);
        const secs = parseInt(match[2], 10);
        const msStr = match[3].padEnd(3, '0');
        const ms = parseInt(msStr, 10);
        const time = mins * 60 + secs + ms / 1000;
        const text = match[4].trim();
        if (text) parsed.push({ time, text });
      }
    }
    return parsed.sort((a, b) => a.time - b.time);
  }

  _renderLyrics(statusText) {
    const statusEl = document.getElementById('lyricsSyncStatus');
    const offsetEl = document.getElementById('lyricsOffsetVal');
    const container = document.getElementById('lyricsScrollContainer');

    if (statusEl) statusEl.textContent = statusText;
    if (offsetEl) offsetEl.textContent = `${this.offsetSec >= 0 ? '+' : ''}${this.offsetSec.toFixed(1)}s`;
    if (!container) return;

    container.innerHTML = '';
    this.lines.forEach((line, idx) => {
      const p = document.createElement('p');
      p.className = 'lyric-line';
      p.dataset.index = idx;
      p.textContent = line.text;
      if (!this.isSynced && idx === 0) p.classList.add('active');

      if (line.time !== null) {
        p.addEventListener('click', () => {
          audioEngine.seekToSeconds(Math.max(0, line.time - this.offsetSec));
        });
      }
      container.appendChild(p);
    });
  }

  syncToTime(currentSeconds) {
    if (!this.isSynced || !this.lines.length || !state.ui.lyricsViewOpen) return;

    const adjustedTime = currentSeconds + this.offsetSec;
    let activeIdx = -1;

    for (let i = 0; i < this.lines.length; i++) {
      if (adjustedTime >= this.lines[i].time) {
        activeIdx = i;
      } else {
        break;
      }
    }

    if (activeIdx !== -1 && activeIdx !== this.lastActiveIndex) {
      this.lastActiveIndex = activeIdx;
      const container = document.getElementById('lyricsScrollContainer');
      if (!container) return;

      const prev = container.querySelector('.lyric-line.active');
      if (prev) prev.classList.remove('active');

      const currentEl = container.querySelector(`.lyric-line[data-index="${activeIdx}"]`);
      if (currentEl) {
        currentEl.classList.add('active');
        currentEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }

  async adjustOffset(delta) {
    this.offsetSec = Math.round((this.offsetSec + delta) * 10) / 10;
    const offsetEl = document.getElementById('lyricsOffsetVal');
    if (offsetEl) offsetEl.textContent = `${this.offsetSec >= 0 ? '+' : ''}${this.offsetSec.toFixed(1)}s`;

    if (this.activeTrackId && this.lines.length) {
      await storage.saveLyrics(this.activeTrackId, {
        lines: this.lines,
        isSynced: this.isSynced,
        offsetSec: this.offsetSec
      });
    }
  }

  _escape(str) {
    const d = document.createElement('div');
    d.textContent = str || '';
    return d.innerHTML;
  }
}

export const lyricsManager = new LyricsManager();
