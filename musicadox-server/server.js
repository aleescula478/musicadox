const express = require('express');
const cors = require('cors');
const ytSearch = require('yt-search');
const youtubedl = require('yt-dlp-exec');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { buildSearchQueries, pickBestVerifiedMatch } = require('./matcher');
const { resolveViaInnerTube } = require('./innertube');

const app = express();
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  next();
});
app.use(cors({ origin: '*', exposedHeaders: ['Content-Length', 'Content-Range', 'Accept-Ranges'] }));

const urlCache = new Map();
const inFlightResolves = new Map();
const metaCache = new Map();
const fileReadyCache = new Map();
const searchResultCache = new Map();

const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

const AUDIUS_NODES = [
  ['https:/', 'discoveryprovider.audius.co'].join('/'),
  ['https:/', 'discoveryprovider2.audius.co'].join('/'),
  ['https:/', 'discoveryprovider3.audius.co'].join('/')
];

let activeConversion = Promise.resolve();
function runExclusiveTask(fn) {
  const next = activeConversion.then(() => fn(), () => fn());
  activeConversion = next.catch(() => {});
  return next;
}

function setBoundedCache(map, key, value, max = 300) {
  if (map.size >= max) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
  map.set(key, value);
}

// MOTOR 1: YouTube directo con yt-dlp
async function resolveFromYouTubeDirect(videoId) {
  const watchUrl = ['https:/', 'youtube.com', `watch?v=${videoId}`].join('/');
  try {
    const info = await Promise.race([
      youtubedl(watchUrl, {
        dumpSingleJson: true,
        noCheckCertificates: true,
        noWarnings: true,
        noPlaylist: true,
        socketTimeout: 5,
        retries: 0,
        extractorArgs: 'youtube:player_client=tv_embedded,mweb,ios',
        format: 'bestaudio[ext=m4a][protocol^=http]/bestaudio[protocol^=http]'
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('YT_TIMEOUT')), 5000))
    ]);
    if (info && info.url && info.url.startsWith('http') && !info.url.includes('.m3u8')) {
      return { type: 'direct', target: watchUrl, url: info.url, ua: BROWSER_UA, ts: Date.now() };
    }
  } catch (_) {}
  return null;
}

// MOTOR 2: SoundCloud con verificación estricta de artista + título + duración
async function resolveFromSoundCloudVerified(queries, expectedTitle, expectedArtist, expectedDuration) {
  for (const q of queries) {
    try {
      const info = await Promise.race([
        youtubedl(`scsearch3:${q}`, {
          dumpSingleJson: true,
          noCheckCertificates: true,
          noWarnings: true,
          socketTimeout: 10,
          retries: 0,
          format: 'http_mp3_1_0/bestaudio[protocol^=http]/bestaudio'
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('SC_TIMEOUT')), 10000))
      ]);

      const rawEntries = info && Array.isArray(info.entries) ? info.entries : info ? [info] : [];
      const candidates = rawEntries
        .filter((e) => e && (e.webpage_url || e.url))
        .map((e) => ({
          title: e.title || '',
          artist: e.uploader || e.channel || '',
          duration: Number(e.duration) || 0,
          webpage_url: e.webpage_url || '',
          url: e.url || ''
        }));

      const best = pickBestVerifiedMatch(candidates, expectedTitle, expectedArtist, expectedDuration);
      if (best) {
        const targetUrl = best.webpage_url || best.url;
        if (best.url && best.url.startsWith('http') && !best.url.includes('.m3u8')) {
          return { type: 'direct', target: targetUrl, url: best.url, ua: BROWSER_UA, ts: Date.now() };
        }
        return { type: 'temp_file', target: targetUrl, url: null, ua: BROWSER_UA, ts: Date.now() };
      }
    } catch (_) {}
  }
  return null;
}

// MOTOR 3: Audius con verificación estricta
async function resolveFromAudiusVerified(queries, expectedTitle, expectedArtist, expectedDuration) {
  for (const q of queries) {
    for (const node of AUDIUS_NODES) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3500);
        const res = await fetch(
          `${node}/v1/tracks/search?query=${encodeURIComponent(q)}&limit=8&app_name=Musicadox`,
          { signal: ctrl.signal, headers: { 'User-Agent': BROWSER_UA } }
        );
        clearTimeout(timer);
        if (!res.ok) continue;

        const json = await res.json();
        const tracks = Array.isArray(json.data) ? json.data : [];
        const candidates = tracks
          .filter((t) => t && t.id)
          .map((t) => ({
            id: t.id,
            title: t.title || '',
            artist: (t.user && t.user.name) || '',
            duration: Number(t.duration) || 0
          }));

        const best = pickBestVerifiedMatch(candidates, expectedTitle, expectedArtist, expectedDuration);
        if (best) {
          return {
            type: 'direct',
            target: `audius_${best.id}`,
            url: `${node}/v1/tracks/${best.id}/stream?app_name=Musicadox`,
            ua: BROWSER_UA,
            ts: Date.now()
          };
        }
      } catch (_) {}
    }
  }
  return null;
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
    const saved = metaCache.get(videoId) || {};
    const expectedTitle = fallbackTitle || saved.title || '';
    const expectedArtist = saved.artist || '';
    const expectedDuration = Number(saved.duration) || 0;
    const queries = buildSearchQueries(expectedTitle, expectedArtist);

    // 0. InnerTube API directo (IOS / ANDROID_VR - audio 100% original en 0.6s)
    const it = await resolveViaInnerTube(videoId);
    if (it && it.url) {
      const entry = { type: 'direct', target: videoId, url: it.url, ua: it.userAgent || BROWSER_UA, ts: Date.now() };
      setBoundedCache(urlCache, videoId, entry);
      return entry;
    }

    // 1. YouTube directo
    const yt = await resolveFromYouTubeDirect(videoId);
    if (yt) {
      setBoundedCache(urlCache, videoId, yt);
      return yt;
    }

    // 2. SoundCloud verificado
    const sc = await resolveFromSoundCloudVerified(queries, expectedTitle, expectedArtist, expectedDuration);
    if (sc) {
      setBoundedCache(urlCache, videoId, sc);
      return sc;
    }

    // 3. Audius verificado
    const audius = await resolveFromAudiusVerified(queries, expectedTitle, expectedArtist, expectedDuration);
    if (audius) {
      setBoundedCache(urlCache, videoId, audius);
      return audius;
    }

    throw new Error('Pista exacta no disponible');
  })();

  inFlightResolves.set(videoId, task);
  try {
    return await task;
  } finally {
    inFlightResolves.delete(videoId);
  }
}

async function ensurePreparedMp3(target, id) {
  const existing = fileReadyCache.get(id);
  if (existing && Date.now() - existing.ts < 300000 && fs.existsSync(existing.file)) {
    return existing.file;
  }

  return runExclusiveTask(async () => {
    const doubleCheck = fileReadyCache.get(id);
    if (doubleCheck && Date.now() - doubleCheck.ts < 300000 && fs.existsSync(doubleCheck.file)) {
      return doubleCheck.file;
    }

    for (const [oldId, info] of fileReadyCache.entries()) {
      if (Date.now() - info.ts > 300000 || fileReadyCache.size > 6) {
        try { if (fs.existsSync(info.file)) fs.unlinkSync(info.file); } catch (_) {}
        fileReadyCache.delete(oldId);
      }
    }

    const tmpFile = path.join(os.tmpdir(), `mdx_${id}_${Date.now()}.mp3`);
    await youtubedl(target, {
      output: tmpFile,
      extractAudio: true,
      audioFormat: 'mp3',
      audioQuality: '2',
      noCheckCertificates: true,
      noWarnings: true,
      noPlaylist: true,
      socketTimeout: 25,
      retries: 1
    });

    if (!fs.existsSync(tmpFile)) throw new Error('No se generó archivo');
    const stat = fs.statSync(tmpFile);
    if (stat.size < 32768) {
      try { fs.unlinkSync(tmpFile); } catch (_) {}
      throw new Error('Archivo vacío');
    }

    fileReadyCache.set(id, { file: tmpFile, ts: Date.now() });
    return tmpFile;
  });
}

async function streamViaPreparedFile(req, res, target, id) {
  try {
    const tmpFile = await ensurePreparedMp3(target, id);
    const stat = fs.statSync(tmpFile);
    const total = stat.size;

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Accept-Ranges', 'bytes');

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10) || 0;
      const end = parts[1] ? Math.min(parseInt(parts[1], 10), total - 1) : total - 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', end - start + 1);
      const stream = fs.createReadStream(tmpFile, { start, end });
      req.on('close', () => { try { stream.destroy(); } catch (_) {} });
      return stream.pipe(res);
    }

    res.setHeader('Content-Length', total);
    const stream = fs.createReadStream(tmpFile);
    req.on('close', () => { try { stream.destroy(); } catch (_) {} });
    stream.pipe(res);
  } catch (err) {
    urlCache.delete(id);
    if (!res.headersSent) res.status(404).end();
  }
}

async function pipeAudioResponse(req, res, id, title, isDownload = false) {
  const source = await resolveTargetSource(id, title);
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (source.type === 'direct' && source.url) {
    try {
      const headers = { 'User-Agent': source.ua || BROWSER_UA };
      if (!isDownload && req.headers.range) headers.Range = req.headers.range;

      const upstream = await fetch(source.url, { headers, redirect: 'follow' });
      if ((upstream.ok || upstream.status === 206) && upstream.body) {
        res.status(upstream.status);
        ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach((h) => {
          const val = upstream.headers.get(h);
          if (val) res.setHeader(h, val);
        });
        if (!upstream.headers.get('content-type')) {
          res.setHeader('Content-Type', 'audio/mpeg');
        }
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
    if (!res.headersSent) return res.status(404).end();
  }

  await streamViaPreparedFile(req, res, source.target, id);
}

app.get('/', (req, res) => {
  res.send('Musicadox Backend v6.0 InnerTube-First activo');
});

app.get('/api/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json([]);

    const cacheKey = q.toLowerCase();
    const cached = searchResultCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 900000) {
      return res.json(cached.videos);
    }

    let videos = [];
    try {
      const result = await ytSearch(q);
      videos = (result.videos || []).slice(0, 30).map((v) => {
        const artistName = v.author?.name || 'YouTube';
        setBoundedCache(metaCache, v.videoId, { title: v.title, artist: artistName, duration: v.seconds || 0 });
        return {
          id: v.videoId,
          title: v.title,
          artist: artistName,
          duration: v.seconds || 0,
          coverUrl: v.thumbnail
        };
      });
    } catch (_) {}

    if (videos.length === 0) {
      const raw = await youtubedl(`ytsearch20:${q}`, {
        dumpSingleJson: true,
        flatPlaylist: true,
        noCheckCertificates: true,
        noWarnings: true,
        socketTimeout: 12
      });
      const entries = raw && Array.isArray(raw.entries) ? raw.entries : [];
      videos = entries
        .filter((e) => e && e.id && e.title)
        .map((e) => {
          const artistName = e.uploader || e.channel || 'YouTube';
          setBoundedCache(metaCache, e.id, { title: e.title, artist: artistName, duration: Number(e.duration) || 0 });
          return {
            id: e.id,
            title: e.title,
            artist: artistName,
            duration: Number(e.duration) || 0,
            coverUrl: e.thumbnail || ['https:/', 'ytimg.com', 'vi', e.id, 'hqdefault.jpg'].join('/')
          };
        });
    }

    if (videos.length > 0) {
      setBoundedCache(searchResultCache, cacheKey, { videos, ts: Date.now() }, 150);
    }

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
    if (!res.headersSent) res.status(404).end();
  }
});

app.get('/api/download', async (req, res) => {
  const id = req.query.id;
  if (!id) return res.status(400).end();
  try {
    await pipeAudioResponse(req, res, id, req.query.title || '', true);
  } catch (_) {
    if (!res.headersSent) res.status(404).end();
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => console.log(`Musicadox Backend v6.0 InnerTube-First activo en puerto ${PORT}`));
