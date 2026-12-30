const INNERTUBE_CLIENTS = [
  {
    name: 'TVHTML5_EMBEDDED',
    url: ['https:/', 'youtube.com', 'youtubei', 'v1', 'player?prettyPrint=false'].join('/'),
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.0 TV Safari/537.36',
      'X-YouTube-Client-Name': '85',
      'X-YouTube-Client-Version': '2.0'
    },
    context: {
      client: {
        clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
        clientVersion: '2.0',
        hl: 'es',
        gl: 'MX'
      },
      thirdParty: {
        embedUrl: ['https:/', 'youtube.com'].join('/')
      }
    }
  },
  {
    name: 'WEB_CREATOR',
    url: ['https:/', 'youtube.com', 'youtubei', 'v1', 'player?prettyPrint=false'].join('/'),
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'X-YouTube-Client-Name': '62',
      'X-YouTube-Client-Version': '1.20240724.00.00'
    },
    context: {
      client: {
        clientName: 'WEB_CREATOR',
        clientVersion: '1.20240724.00.00',
        hl: 'es',
        gl: 'MX'
      }
    }
  }
];

async function resolveViaInnerTube(videoId) {
  for (const cfg of INNERTUBE_CLIENTS) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);

      const res = await fetch(cfg.url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: cfg.headers,
        body: JSON.stringify({
          context: cfg.context,
          videoId,
          playbackContext: {
            contentPlaybackContext: {
              signatureTimestamp: 19950
            }
          },
          contentCheckOk: true,
          racyCheckOk: true
        })
      });
      clearTimeout(timer);

      if (!res.ok) continue;
      const data = await res.json();

      const streamingData = data && data.streamingData;
      if (!streamingData) continue;

      const adaptive = Array.isArray(streamingData.adaptiveFormats) ? streamingData.adaptiveFormats : [];
      const audioFormats = adaptive
        .filter((f) => f && f.url && f.mimeType && f.mimeType.startsWith('audio/'))
        .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));

      const best =
        audioFormats.find((f) => f.mimeType.includes('audio/mp4')) ||
        audioFormats[0];

      if (best && best.url && best.url.startsWith('http')) {
        return {
          url: best.url,
          userAgent: cfg.headers['User-Agent']
        };
      }
    } catch (_) {}
  }
  return null;
}

module.exports = {
  resolveViaInnerTube
};
