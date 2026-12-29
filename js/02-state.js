export const DEFAULT_COVER =
  "data:image/svg+xml,%3Csvg xmlns='http://w3.org' viewBox='0 0 300 300'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0%25' stop-color='%234c1d95'/%3E%3Cstop offset='100%25' stop-color='%231e1b4b'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='300' height='300' fill='url(%23g)'/%3E%3Ccircle cx='150' cy='150' r='68' fill='none' stroke='%23a78bfa' stroke-width='4' opacity='0.5'/%3E%3Cpath d='M175 95v82c-5-3-11-4.5-17-4.5-19 0-34 15-34 34s15 34 34 34 34-15 34-34V128l30-8V95h-47z' fill='%23ffffff'/%3E%3C/svg%3E";

export const THEMES = [
  { id: 'nebulosa', name: 'Nebulosa', color: '#8b5cf6' },
  { id: 'esmeralda', name: 'Esmeralda', color: '#10b981' },
  { id: 'carmesi', name: 'Carmesí', color: '#f43f5e' },
  { id: 'oceano', name: 'Océano', color: '#3b82f6' },
  { id: 'ambar', name: 'Ámbar', color: '#f59e0b' },
  { id: 'ciberrosa', name: 'Ciber Rosa', color: '#ec4899' },
  { id: 'obsidiana', name: 'Obsidiana', color: '#a855f7' },
  { id: 'menta', name: 'Menta', color: '#06b6d4' }
];

export const PRESET_WALLPAPERS = [
  {
    id: 'none',
    name: 'Sin fondo',
    css: 'none'
  },
  {
    id: 'aurora',
    name: 'Aurora',
    css: 'radial-gradient(circle at 20% 20%, #7c3aed 0%, transparent 50%), radial-gradient(circle at 80% 75%, #06b6d4 0%, #090910 75%)'
  },
  {
    id: 'sunset',
    name: 'Atardecer',
    css: 'radial-gradient(circle at 80% 15%, #f43f5e 0%, transparent 50%), radial-gradient(circle at 15% 85%, #f59e0b 0%, #11070a 75%)'
  },
  {
    id: 'cyber',
    name: 'Neón',
    css: 'linear-gradient(135deg, #ec4899 0%, #3b82f6 50%, #090910 100%)'
  },
  {
    id: 'forest',
    name: 'Bosque',
    css: 'radial-gradient(circle at 30% 25%, #10b981 0%, transparent 55%), linear-gradient(180deg, #064e3b 0%, #06100d 100%)'
  },
  {
    id: 'midnight',
    name: 'Galaxia',
    css: 'radial-gradient(ellipse at top, #312e81 0%, #090910 70%)'
  }
];

export const state = {
  isOnline: navigator.onLine,
  activeTab: 'home',
  libraryFilter: 'all',

  tracks: [],          // Todas las pistas guardadas/importadas en biblioteca
  recentIds: [],       // Últimas 15 reproducidas
  searchResults: [],   // Resultados actuales de búsqueda web
  activeDownloads: new Map(), // trackId -> { track, progress }

  queue: [],           // Lista de IDs o tracks en cola actual
  queueIndex: -1,
  currentTrack: null,
  isPlaying: false,
  shuffle: false,
  repeatMode: 'off',   // 'off' | 'all' | 'one'

  settings: {
    theme: 'nebulosa',
    wallpaperType: 'preset', // 'preset' | 'custom'
    wallpaperValue: 'aurora',
    wallpaperOpacity: 45,
    eqPreset: 'normal',
    normalizer: false,
    playbackSpeed: 1
  },

  sleepTimer: {
    active: false,
    endTime: 0,
    remainingSec: 0
  },

  ui: {
    fullPlayerOpen: false,
    lyricsViewOpen: false,
    pocketModeOpen: false,
    selectedTrackForAction: null,
    pendingDeleteId: null
  }
};
