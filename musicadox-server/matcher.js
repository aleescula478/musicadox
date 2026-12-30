function normalizeText(str) {
  return (str || '')
    .toLowerCase()
    .replace(/[【】\[\]()「」『』|•·\-_"'.,!?]/g, ' ')
    .replace(/\b(official|music|video|mv|lyric|lyrics|audio|full|ver|version|cover|sub|esp|espanol|español|hd|4k)\b/gi, ' ')
    .replace(/(歌ってみた|歌いました|公式)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSearchQueries(rawTitle, rawArtist = '') {
  const cleanTitle = normalizeText(rawTitle);
  const cleanArtist = normalizeText(rawArtist).replace(/\b(topic|vevo|official|channel)\b/g, '').trim();

  const queries = [];
  if (cleanTitle) queries.push(cleanTitle);
  if (cleanArtist && cleanTitle && !cleanTitle.includes(cleanArtist)) {
    queries.push(`${cleanArtist} ${cleanTitle}`);
  }

  // Extraer tokens latinos significativos (mínimo 2 letras) para títulos mixtos japonés/inglés
  const latinTokens = cleanTitle
    .replace(/[^\x20-\x7E]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  if (latinTokens.length > 0) {
    const latinPhrase = latinTokens.join(' ');
    if (!queries.includes(latinPhrase)) queries.push(latinPhrase);
  }

  return queries.slice(0, 3);
}

function extractRequiredTokens(rawTitle, rawArtist = '') {
  const combined = `${normalizeText(rawTitle)} ${normalizeText(rawArtist)}`;
  const stopWords = new Set(['the', 'and', 'feat', 'ft', 'with', 'remastered', 'remix', 'youtube', 'topic']);
  return combined
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !stopWords.has(t));
}

function scoreCandidate(candidate, expectedTitle, expectedArtist, expectedDuration) {
  if (!candidate) return -1;
  const candTitle = normalizeText(candidate.title || '');
  const candArtist = normalizeText(candidate.artist || '');
  const candFull = `${candTitle} ${candArtist}`.trim();
  if (!candFull) return -1;

  // Rechazar muestras cortas (< 35s) o instrumentales/karaoke si el usuario no pidió karaoke
  const reqNorm = normalizeText(expectedTitle);
  if (!reqNorm.includes('karaoke') && candTitle.includes('karaoke')) return -1;
  if (!reqNorm.includes('instrumental') && !reqNorm.includes('off vocal') && (candTitle.includes('instrumental') || candTitle.includes('off vocal'))) {
    return -1;
  }

  const candDur = Number(candidate.duration) || 0;
  if (candDur > 0 && candDur < 35) return -1;

  // Verificar coincidencia real de palabras clave del artista/título
  const tokens = extractRequiredTokens(expectedTitle, expectedArtist);
  let matchedTokens = 0;
  for (const tok of tokens) {
    if (candFull.includes(tok)) matchedTokens++;
  }

  if (tokens.length > 0 && matchedTokens === 0) {
    return -1; // No coincide ni una sola palabra con el artista o título pedido
  }

  let score = matchedTokens * 25;

  // Penalizar o descartar si la duración es muy distinta al original
  if (expectedDuration > 20 && candDur > 20) {
    const diff = Math.abs(candDur - expectedDuration);
    if (diff > 35) return -1; // Versión recortada o remix muy distinto
    if (diff <= 5) score += 40;
    else if (diff <= 12) score += 20;
    else score -= diff;
  }

  return score;
}

function pickBestVerifiedMatch(candidates, expectedTitle, expectedArtist, expectedDuration) {
  let bestItem = null;
  let bestScore = 0;

  for (const cand of candidates) {
    const s = scoreCandidate(cand, expectedTitle, expectedArtist, expectedDuration);
    if (s > bestScore) {
      bestScore = s;
      bestItem = cand;
    }
  }

  return bestItem;
}

module.exports = {
  buildSearchQueries,
  pickBestVerifiedMatch
};
