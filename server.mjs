import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDirectory = fileURLToPath(new URL('./public', import.meta.url));
const station = 'LHBP';
const weatherSource = 'Aviation Weather Center';
const weatherCacheMs = 5 * 60_000;
const weatherRetryMs = 60_000;
const staleObservationMs = 90 * 60_000;
const expiredObservationMs = 6 * 60 * 60_000;
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

let cachedWeather;
let weatherRequest;
let retryWeatherAt = 0;

function numberOrNull(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function visibilityInMeters(report, raw) {
  // LHBP reports prevailing visibility in meters. Preserve it when NOAA also
  // supplies the original code, since the decoded field uses statute miles.
  const group = raw.match(/\b(?:\d{3}|VRB)\d{2,3}(?:G\d{2,3})?(?:KT|MPS)\s+(?:\d{3}V\d{3}\s+)?(CAVOK|\d{4}(?:NDV)?)(?:\s|$)/)?.[1];
  if (group === 'CAVOK' || group?.startsWith('9999')) return 10_000;
  if (group) return Number(group.slice(0, 4));

  const miles = numberOrNull(String(report.visib ?? '').replace(/\+$/, ''));
  return miles === null ? null : Math.round(miles * 1_609.344);
}

function normalizeWeather(report) {
  const observationSeconds = numberOrNull(report.obsTime);
  const observedAt = observationSeconds === null ? Date.parse(report.reportTime) : observationSeconds * 1_000;
  const raw = typeof report.rawOb === 'string' ? report.rawOb.trim() : '';
  const windSpeed = numberOrNull(report.wspd);
  if (!raw || windSpeed === null || !Number.isFinite(observedAt) || Date.now() - observedAt > expiredObservationMs) {
    throw new Error('No recent, usable LHBP METAR');
  }

  const ceilingLayers = (Array.isArray(report.clouds) ? report.clouds : [])
    .filter((layer) => ['BKN', 'OVC', 'VV'].includes(layer.cover))
    .map((layer) => numberOrNull(layer.base));
  const ceilingHeights = [...ceilingLayers, numberOrNull(report.vertVis)].filter((height) => height !== null);

  return {
    source: weatherSource,
    station,
    observedAt: new Date(observedAt).toISOString(),
    fetchedAt: new Date().toISOString(),
    windDirection: numberOrNull(report.wdir),
    windSpeed,
    windGust: numberOrNull(report.wgst),
    visibility: visibilityInMeters(report, raw),
    ceiling: ceilingHeights.length ? Math.min(...ceilingHeights) : null,
    qnh: numberOrNull(report.altim),
    temperature: numberOrNull(report.temp),
    conditions: typeof report.wxString === 'string' ? report.wxString : null,
    raw,
  };
}

async function fetchWeather() {
  const query = `metar?ids=${station}&format=json`;
  const options = {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'BUD-Tower-Simulator/1.0',
    },
    signal: AbortSignal.timeout(6_000),
  };
  let upstream = await fetch(`https://aviationweather.gov/api/site/${query}`, options);
  if ([404, 405, 410].includes(upstream.status)) {
    await upstream.body?.cancel();
    upstream = await fetch(`https://aviationweather.gov/api/data/${query}`, options);
  }
  if (!upstream.ok || upstream.status === 204) {
    await upstream.body?.cancel();
    throw new Error(`Weather provider returned ${upstream.status}`);
  }

  const reports = await upstream.json();
  const report = Array.isArray(reports) && reports.find((entry) => entry?.icaoId === station);
  if (!report) throw new Error('LHBP METAR missing from provider response');
  return normalizeWeather(report);
}

async function getWeather() {
  const now = Date.now();
  const needsRefresh = !cachedWeather || now - Date.parse(cachedWeather.fetchedAt) >= weatherCacheMs;
  if (needsRefresh && now >= retryWeatherAt) {
    weatherRequest ??= fetchWeather()
      .then((report) => {
        cachedWeather = report;
        retryWeatherAt = 0;
      })
      .catch(() => {
        retryWeatherAt = Date.now() + weatherRetryMs;
      })
      .finally(() => {
        weatherRequest = undefined;
      });
    await weatherRequest;
  }

  if (!cachedWeather) return null;
  const age = Date.now() - Date.parse(cachedWeather.observedAt);
  if (age > expiredObservationMs) return null;
  return { ...cachedWeather, stale: retryWeatherAt > 0 || age > staleObservationMs };
}

function send(request, response, status, type, body) {
  response.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}

const server = createServer(async (request, response) => {
  const text = 'text/plain; charset=utf-8';
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    send(request, response, 405, text, 'Method not allowed');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
  } catch {
    send(request, response, 400, text, 'Invalid request path');
    return;
  }

  if (pathname === '/api/weather') {
    const weather = await getWeather();
    const body = weather ?? { error: 'Budapest METAR is currently unavailable. Try again in a minute.' };
    send(request, response, weather ? 200 : 503, 'application/json; charset=utf-8', JSON.stringify(body));
    return;
  }

  const file = resolve(publicDirectory, pathname === '/' ? 'index.html' : `.${pathname}`);
  if (!file.startsWith(`${publicDirectory}${sep}`) || pathname.includes('\0')) {
    send(request, response, 404, text, 'Not found');
    return;
  }

  try {
    const body = await readFile(file);
    send(request, response, 200, contentTypes[extname(file)] ?? 'application/octet-stream', body);
  } catch (error) {
    const missing = ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code);
    send(request, response, missing ? 404 : 500, text, missing ? 'Not found' : 'Unable to read file');
  }
});

server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => {
  console.log(`BUD Tower is available at http://127.0.0.1:${server.address().port}`);
});
