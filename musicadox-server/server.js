async function resolveSoundCloudBestSync(queries, expectedDuration) {
  for (const q of queries) {
    try {
      const info = await Promise.race([
        youtubedl(`scsearch2:${q}`, {
          dumpSingleJson: true,
          flatPlaylist: true,
          noCheckCertificates: true,
          noWarnings: true,
          socketTimeout: 8,
          retries: 0
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('SC_TIMEOUT')), 8000))
      ]);

      const entries = (info && Array.isArray(info.entries) ? info.entries : info ? [info] : []).filter(
        (e) => e && (e.webpage_url || e.url) && (e.duration || 0) >= 25
      );
      if (!entries.length) continue;

      if (expectedDuration > 15) {
        entries.sort(
          (a, b) =>
            Math.abs((Number(a.duration) || 0) - expectedDuration) -
            Math.abs((Number(b.duration) || 0) - expectedDuration)
        );
      }

      const bestMatch = entries[0];
      const targetUrl = bestMatch.webpage_url || bestMatch.url;
      if (bestMatch.url && bestMatch.url.startsWith('http') && !bestMatch.url.includes('.m3u8')) {
        return { type: 'direct', target: targetUrl, url: bestMatch.url, ts: Date.now() };
      }
      return { type: 'temp_file', target: targetUrl, url: null, ts: Date.now() };
    } catch (_) {}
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
    const watchUrl = ['https:/', 'youtube.com', `watch?v=${videoId}`].join('/');
    const savedMeta = metaCache.get(videoId) || {};
    const rawTitle = fallbackTitle || savedMeta.title || '';
    const expectedDuration = Number(savedMeta.duration) || 0;

    // 1. Intento ultra-rápido en YouTube (3.5s máximo)
    try {
      const info = await Promise.race([
        youtubedl(watchUrl, {
          dumpSingleJson: true,
          noCheckCertificates: true,
          noWarnings: true,
          noPlaylist: true,
          socketTimeout: 3.5,
          retries: 0,
          extractorArgs: 'youtube:player_client=ios',
          format: 'bestaudio[ext=m4a][protocol^=http]/bestaudio[protocol^=http]'
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('YT_TIMEOUT')), 3500))
      ]);
      if (info && info.url && info.url.startsWith('http') && !info.url.includes('.m3u8')) {
        const entry = { type: 'direct', target: watchUrl, url: info.url, ts: Date.now() };
        setBoundedCache(urlCache, videoId, entry);
        return entry;
      }
    } catch (_) {}

    // 2. Respaldo rápido en SoundCloud ordenado por duración exacta
    const queries = buildCleanQueries(rawTitle);
    const scEntry = await resolveSoundCloudBestSync(queries, expectedDuration);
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
