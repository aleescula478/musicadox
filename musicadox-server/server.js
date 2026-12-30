const express = require('express');
const cors = require('cors');
const ytSearch = require('yt-search');
const youtubedl = require('yt-dlp-exec');
const fs = require('fs');
const path = require('path');
const os = require('os');

const app = express();
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  next();
});
app.use(cors({ origin: '*', exposedHeaders: ['Content-Length', 'Content-Range', 'Accept-Ranges'] }));

const urlCache = new Map();
const inFlightResolves = new Map();
const titleCache = new Map();

const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

function setBoundedCache(map, key, value, max = 200) {
  if (map.size >= max) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
  map.set(key, value);
}

function normalizeSearchTitle(raw) {
  return (raw || '')
    .replace(/[【】\[\]()「」『』]/g, ' ')
    .replace(/official|music video|mv|lyric video|audio|歌ってみた|歌いました|cover/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function resolveSoundCloudDirect(query) {
  if (!query) return null;
  try {
    const info = await Promise.race([
      youtubedl(`scsearch1:${query}`, {
        dumpSingleJson: true,
        noCheckCertificates: true,
        noWarnings: true,
        noPlaylist: true,
        socketTimeout: 12,
        retries: 0,
        format: 'http_mp3_1_0/bestaudio[protocol^=http]/bestaudio'
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('SC_TIMEOUT')), 12000))
    ]);

    const item = info && Array.isArray(info.entries) ? info.entries[0] : info;
    if (item && item.url && item.url.startsWith('http') && !item.url.includes('.m3u8')) {
      return { type: 'direct', target: item.webpage_url || `scsearch1:${query}`, url: item.url, ts: Date.now() };
    }
    if (item && (item.webpage_url || item.url)) {
      return { type: 'temp_file', target: item.webpage_url || `scsearch1:${query}`, url: null, ts: Date.now() };
    }
  } catch (_) {}
  return { type: 'temp_file', target: `scsearch1:${query}`, url: null, ts: Date.now() };
}

async function resolveTargetSource(videoId, fallbackTitle = '') {
  const cached = urlCache.get(videoId);
  if (cached && Date.now() - cached.ts < 600000) {
    return cached;
  }

  if (inFlightResolves.has(videoId)) {
    return inFlightResolves.get(videoId);
  }

  const task = (async () => {
    const watchUrl = ['https:/', 'youtube.com', `watch?v=${videoId}`].join('/');

    // 1. Intento directo en YouTube (pista completa)
    try {
      const info = await Promise.race([
        youtubedl(watchUrl, {
          dumpSingleJson: true,
          noCheckCertificates: true,
          noWarnings: true,
          noPlaylist: true,
          socketTimeout: 8,
          retries: 0,
          extractorArgs: 'youtube:player_client=android,ios',
          format: 'bestaudio[ext=m4a][protocol^=http]/bestaudio[protocol^=http]'
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('YT_TIMEOUT')), 8000))
      ]);
      if (info && info.url && info.url.startsWith('http') && !info.url.includes('.m3u8')) {
        const entry = { type: 'direct', target: watchUrl, url: info.url, ts: Date.now() };
        setBoundedCache(urlCache, videoId, entry);
        return entry;
      }
    } catch (_) {}

    // 2. Respaldo completo en SoundCloud (MP3 progresivo o archivo temporal con ffmpeg)
    const rawTitle = fallbackTitle || titleCache.get(videoId) || '';
    const cleanQuery = normalizeSearchTitle(rawTitle) || rawTitle.trim();
    const scEntry = await resolveSoundCloudDirect(cleanQuery);
    if (scEntry) {
      setBoundedCache(urlCache, videoId, scEntry);
      return scEntry;
    }

    throw new Error('Sin fuente disponible');
  })();

  inFlightResolves.set(videoId, task);
  try {
    return await task;
  } finally {
    inFlightResolves.delete(videoId);
  }
}

async function streamViaTempFile(req, res, target, id) {
  const tmpFile = path.join(os.tmpdir(), `mdx_${id}_${Date.now()}.mp3`);
  try {
    await youtubedl(target, {
      output: tmpFile,
      extractAudio: true,
      audioFormat: 'mp3',
      audioQuality: '0',
      noCheckCertificates: true,
      noWarnings: true,
      noPlaylist: true,
      socketTimeout: 30,
      retries: 1
    });

    if (!fs.existsSync(tmpFile)) throw new Error('No se generó archivo');
    const stat = fs.statSync(tmpFile);
    if (stat.size < 4096) throw new Error('Archivo vacío');

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Accept-Ranges', 'bytes');

    const stream = fs.createReadStream(tmpFile);
    stream.on('close', () => { try { fs.unlinkSync(tmpFile); } catch (_) {} });
    stream.on('error', () => { try { fs.unlinkSync(tmpFile); } catch (_) {} });
    req.on('close', () => { try { stream.destroy(); fs.unlinkSync(tmpFile); } catch (_) {} });
    stream.pipe(res);
  } catch (err) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
    urlCache.delete(id);
    if (!res.headersSent) res.status(500).end();
  }
}

async function pipeAudioResponse(req, res, id, title, isDownload = false) {
  let source = await resolveTargetSource(id, title);
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (source.type === 'direct' && source.url) {
    try {
      const headers = { 'User-Agent': BROWSER_UA };
      if (!isDownload && req.headers.range) headers.Range = req.headers.range;

      const upstream = await fetch(source.url, { headers, redirect: 'follow' });
      if ((upstream.ok || upstream.status === 206) && upstream.body) {
        res.status(upstream.status);
        ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach((h) => {
          const val = upstream.headers.get(h);
          if (val) res.setHeader(h, val);
        });
        const reader = upstream.body.getReader();
        req.on('close', () => { try { reader.cancel(); } catch (_) {} });
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.writableEnded) res.write(Buffer.from(value));
        }
        if (!res.writableEnded) res.end();
        return;
      }
    } catch (_) {}

    urlCache.delete(id);
    const rawTitle = title || titleCache.get(id) || '';
    const cleanQuery = normalizeSearchTitle(rawTitle) || rawTitle.trim();
    source = { type: 'temp_file', target: `scsearch1:${cleanQuery}`, url: null, ts: Date.now() };
  }

  await streamViaTempFile(req, res, source.target, id);
}

app.get('/', (req, res) => {
  res.send('Musicadox Backend v3.1 HLS+MP3 activo');
});

app.get('/api/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json([]);
    const result = await ytSearch(q);
    const videos = (result.videos || []).slice(0, 15).map((v) => {
      setBoundedCache(titleCache, v.videoId, v.title);
      return {
        id: v.videoId,
        title: v.title,
        artist: v.author?.name || 'YouTube',
        duration: v.seconds || 0,
        coverUrl: v.thumbnail
      };
    });
    res.json(videos);
  } catch (err) {
    res.status(500).json({ error: 'Error buscando' });
  }
});

app.get('/api/stream', async (req, res) => {
  const id = req.query.id;
  if (!id) return res.status(400).end();
  try {
    await pipeAudioResponse(req, res, id, req.query.title || '', false);
  } catch (_) {
    if (!res.headersSent) res.status(500).end();
  }
});

app.get('/api/download', async (req, res) => {
  const id = req.query.id;
  if (!id) return res.status(400).end();
  try {
    await pipeAudioResponse(req, res, id, req.query.title || '', true);
  } catch (_) {
    if (!res.headersSent) res.status(500).end();
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => console.log(`Musicadox Backend v3.1 HLS+MP3 activo en puerto ${PORT}`));
