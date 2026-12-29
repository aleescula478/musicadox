import { bus } from './01-eventBus.js';
import { state } from './02-state.js';
import { audioEngine } from './04-audioEngine.js';

class VisualizerService {
  constructor() {
    this.canvas = document.getElementById('audioVisualizer');
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.rafId = null;
    this.phase = 0;

    bus.on('PLAY_STATE_CHANGED', () => this._evaluateRunState());
    bus.on('UI_PLAYER_STATE', () => this._evaluateRunState());
    document.addEventListener('visibilitychange', () => this._evaluateRunState());
  }

  _shouldRun() {
    return (
      state.isPlaying &&
      state.ui.fullPlayerOpen &&
      !state.ui.lyricsViewOpen &&
      !document.hidden &&
      Boolean(this.ctx)
    );
  }

  _evaluateRunState() {
    if (this._shouldRun()) {
      if (!this.rafId) this._loop();
    } else if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
      this._clear();
    }
  }

  _clear() {
    if (!this.ctx || !this.canvas) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  _loop() {
    if (!this._shouldRun()) {
      this.rafId = null;
      this._clear();
      return;
    }

    this._drawFrame();
    this.rafId = requestAnimationFrame(() => this._loop());
  }

  _drawFrame() {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const ctx = this.ctx;

    ctx.clearRect(0, 0, w, h);

    // Obtener energía real del analizador si está activo, o pulso rítmico suave en streaming
    let bassEnergy = 0.25;
    let bins = null;

    if (audioEngine.analyser && audioEngine.webAudioConnected) {
      const data = new Uint8Array(audioEngine.analyser.frequencyBinCount);
      audioEngine.analyser.getByteFrequencyData(data);
      const sum = data.slice(0, 12).reduce((acc, v) => acc + v, 0);
      if (sum > 0) {
        bassEnergy = sum / (12 * 255);
        bins = data;
      }
    }

    this.phase += 0.045;
    if (!bins) {
      bassEnergy = 0.22 + Math.abs(Math.sin(this.phase)) * 0.28;
    }

    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#8b5cf6';
    const baseRadius = Math.min(w, h) * 0.43;

    // Halo pulsante exterior
    const grad = ctx.createRadialGradient(cx, cy, baseRadius * 0.85, cx, cy, baseRadius + 24 + bassEnergy * 22);
    grad.addColorStop(0, 'transparent');
    grad.addColorStop(0.6, `${accent}44`);
    grad.addColorStop(1, 'transparent');

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, baseRadius + 24 + bassEnergy * 22, 0, Math.PI * 2);
    ctx.fill();

    // Barras radiales alrededor de la carátula
    const barCount = 48;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';

    for (let i = 0; i < barCount; i++) {
      const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2;
      let val = 0;
      if (bins) {
        val = (bins[i % bins.length] / 255) * 16;
      } else {
        val = (Math.sin(this.phase * 2 + i * 0.45) * 0.5 + 0.5) * (8 + bassEnergy * 14);
      }

      const r1 = baseRadius + 4;
      const r2 = r1 + 3 + val;

      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
      ctx.lineTo(cx + Math.cos(angle) * r2, cy + Math.sin(angle) * r2);
      ctx.stroke();
    }
  }
}

export const visualizer = new VisualizerService();
