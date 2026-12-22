const endpoint = 'https://mesonet.agron.iastate.edu/json/current.py?station=LHBP&network=HU__ASOS';
const staleAfter = 90 * 60_000;
const expiresAfter = 6 * 60 * 60_000;

function nonnegative(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function prevailingVisibility(observation, conditions, wind) {
  // Use the original metric value when the report provides it.
  const afterWind = wind && conditions.slice(wind.index + wind[0].length);
  const group = afterWind && afterWind.match(/^\s+(?:\d{3}V\d{3}\s+)?(CAVOK|\d{4}(?:NDV)?)(?:\s|$)/)?.[1];
  if (group === 'CAVOK' || group?.startsWith('9999')) return 10_000;
  if (group) return Number(group.slice(0, 4));

  const miles = nonnegative(observation['visibility[mile]']);
  return miles === null ? null : Math.round(miles * 1_609.344);
}

function ceilingHeight(observation, conditions) {
  const coverage = observation['skycover[code]'];
  const heights = observation['skylevel[ft]'];
  const layers = Array.isArray(coverage) && Array.isArray(heights)
    ? heights.filter((height, index) => nonnegative(height) !== null && ['BKN', 'OVC', 'VV'].includes(coverage[index]))
    : [];
  const codeHeights = [...conditions.matchAll(/\b(?:BKN|OVC|VV)(\d{3})(?:CB|TCU)?\b/g)];
  const allHeights = layers.concat(codeHeights.map(([, height]) => Number(height) * 100));
  return allHeights.length ? Math.min(...allHeights) : null;
}

export async function fetchHostedWeather({ signal } = {}) {
  const response = await fetch(endpoint, { signal });
  if (!response.ok) throw new Error('Budapest METAR is unavailable');

  const report = await response.json();
  const observation = report?.last_ob;
  const observedAt = Date.parse(observation?.utc_valid);
  const now = Date.now();
  const raw = typeof observation?.raw === 'string' ? observation.raw.trim() : '';
  if (report?.id !== 'LHBP' || !raw || !Number.isFinite(observedAt) || now - observedAt > expiresAfter) {
    throw new Error('No recent, usable LHBP METAR');
  }

  const conditions = raw.split(/\s+(?:BECMG|TEMPO|PROB\d{2}|NOSIG|RMK)\b/, 1)[0];
  const wind = conditions.match(/\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)\b/);
  const knotsPerUnit = wind?.[4] === 'MPS' ? 1.943844 : 1;
  const windSpeed = nonnegative(observation['windspeed[kt]']) ?? (wind ? Number(wind[2]) * knotsPerUnit : null);
  if (windSpeed === null) throw new Error('LHBP METAR is missing wind speed');

  const direction = wind ? Number(wind[1]) : observation['winddirection[deg]'];
  return {
    source: 'Iowa Environmental Mesonet',
    station: 'LHBP',
    observedAt: new Date(observedAt).toISOString(),
    fetchedAt: new Date(now).toISOString(),
    windDirection: nonnegative(direction) !== null && direction <= 360 ? direction : null,
    windSpeed,
    windGust: wind?.[3] ? Number(wind[3]) * knotsPerUnit : null,
    visibility: prevailingVisibility(observation, conditions, wind),
    ceiling: ceilingHeight(observation, conditions),
    raw,
    stale: now - observedAt > staleAfter,
  };
}
