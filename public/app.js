import { AIRPORT_VIEW_BOX, PIXELS_PER_NM, RUNWAYS as CHART_RUNWAYS, airportMarkup } from './airport.js';
import { chooseClearance } from './ai-controller.js';
import { fetchHostedWeather } from './hosted-weather.js';
import {
  RUNWAYS, TRAFFIC_LEVELS, WEATHER_PRESETS, advanceSimulation, applyClearance, createSimulation,
  getAircraftPosition, getClearances, getRunwayOccupancy, setRunwayDirection, setTowerController, setTraffic, setWeather,
} from './sim.js';
import { TUTORIAL_TOTAL_STEPS, createTutorial, createTutorialSimulation, getTutorialGuide, recordTutorialClearance } from './tutorial.js';

const byId = (id) => document.getElementById(id);
const scope = byId('scope');
const targetLayer = byId('targets');
const dialog = byId('setup-dialog');
const form = byId('setup-form');
const controls = form.elements;
const strips = byId('strips');
const clearancePanel = byId('clearance');
const controllerToggle = byId('controller-toggle');
const openSetup = byId('settings');
const tutorialPanel = byId('tutorial-panel');
const tutorialStart = byId('tutorial-start');
const tutorialExit = byId('tutorial-exit');

const pilotPhases = {
  final: 'Established', rollout: 'Landing roll', vacating: 'Vacating', clear: 'Runway vacated',
  'go-around': 'Going around', taxi: 'Taxiing', holding: 'Holding short', 'lining-up': 'Lining up',
  'lined-up': 'Lined up', 'takeoff-roll': 'Take-off roll', climb: 'Climbing',
};

const timeOptions = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
const utcClock = new Intl.DateTimeFormat('en-GB', { ...timeOptions, timeZone: 'UTC' });
const localClock = new Intl.DateTimeFormat('en-GB', { ...timeOptions, timeZone: 'Europe/Budapest' });
const civilTime = new Intl.DateTimeFormat('en-GB', {
  ...timeOptions, year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Budapest',
});
const svgNS = 'http://www.w3.org/2000/svg';
const [chartX, chartY, chartWidth, chartHeight] = AIRPORT_VIEW_BOX.split(' ').map(Number);
const AI_DECISION_INTERVAL = 3;

let settings = { mode: 'manual', traffic: 'moderate', preset: 'clear', runwayDirection: 'auto', localTime: '14:30' };
let simulation = createSimulation({ ...settings, weather: settings.preset, now: shiftTime(settings.localTime) });
let selectedId = simulation.aircraft[0]?.id;
let filter = 'all';
let paused = false;
let speed = 1;
let nextAiDecisionAt = 0;
let latestReport;
let weatherStatus = 'pending';
let weatherRequest = 0;
let weatherTimer;
let clearanceSignature = '';
let lastLogId;
let lastStatsSignature = '';
let lastWeatherSignature = '';
let lastRunwaySignature = '';
let lastPanelUpdate = 0;
let previousShift;
let tutorial;
let guide;

const trackNodes = new Map();
const view = { x: chartX, y: chartY, width: chartWidth, height: chartHeight, scale: 1 };
let zoom = 1;
let center = { x: chartX + chartWidth / 2, y: chartY + chartHeight / 2 };
let drag;

byId('airfield').innerHTML = airportMarkup;

function shiftTime(hhmm) {
  const localParts = (ms) => Object.fromEntries(civilTime.formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
  const partsAsUTC = ({ year, month, day, hour, minute, second }) => Date.UTC(year, month - 1, day, hour, minute, second);
  const [hour, minute] = hhmm.split(':').map(Number);
  const today = localParts(Date.now());
  const desired = partsAsUTC({ ...today, hour, minute, second: 0 });
  const firstGuess = desired - (partsAsUTC(localParts(desired)) - desired);
  return firstGuess;
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function displayPhase(aircraft) {
  return aircraft.clearance === 'land' && aircraft.phase === 'final' ? 'Cleared to land' : pilotPhases[aircraft.phase];
}

function trafficInPattern() {
  return simulation.aircraft.filter((aircraft) => aircraft.phase !== 'complete');
}

function getSelected() {
  return trafficInPattern().find(({ id }) => id === selectedId);
}

function clearanceOptions(aircraft) {
  if (!aircraft) return [];
  const options = getClearances(simulation, aircraft.id);
  if (simulation.controller === 'ai') return options.map((option) => ({ ...option, enabled: false, reason: '' }));
  if (!guide) return options;
  return options.map((option) => aircraft.id === guide.aircraftId && option.id === guide.command
    ? { ...option, guided: true } : { ...option, enabled: false, reason: '' });
}

function selectFlight(id) {
  selectedId = id;
  renderPanels();
  renderTargets();
}

function renderStrips() {
  const active = trafficInPattern();
  const shown = active.filter(({ operation }) => filter === 'all' || filter === operation);
  byId('strip-count').textContent = `${active.length} active`;
  const availableIds = new Set(shown.map(({ id }) => id));

  for (const child of [...strips.children]) {
    if (child.dataset.id ? !availableIds.has(child.dataset.id) : shown.length) child.remove();
  }
  if (!shown.length) {
    const empty = strips.firstElementChild ?? document.createElement('p');
    empty.className = 'empty';
    const message = filter === 'all' ? 'No active traffic' : `No active ${filter}s`;
    if (empty.textContent !== message) empty.textContent = message;
    if (!empty.isConnected) strips.append(empty);
    return;
  }

  for (const aircraft of shown) {
    let strip = strips.querySelector(`[data-id="${aircraft.id}"]`);
    if (!strip) {
      strip = document.createElement('button');
      strip.type = 'button';
      strip.className = 'strip';
      strip.dataset.id = aircraft.id;
      strip.dataset.operation = aircraft.operation;
      strips.append(strip);
    }
    const phase = displayPhase(aircraft);
    strip.setAttribute('aria-pressed', String(aircraft.id === selectedId));
    strip.classList.toggle('guided', guide?.aircraftId === aircraft.id);
    if (strip.dataset.phase === phase && strip.dataset.runway === aircraft.runway) continue;
    strip.dataset.phase = phase;
    strip.dataset.runway = aircraft.runway;
    const inbound = aircraft.operation === 'arrival';
    strip.innerHTML = `
      <span class="op-tag">${inbound ? 'ARR' : 'DEP'}</span>
      <span class="strip-id"><strong>${escapeHTML(aircraft.callsign)}</strong>
        <small>${escapeHTML(aircraft.type)} · ${inbound ? 'FROM' : 'TO'} ${escapeHTML(inbound ? aircraft.origin : aircraft.destination)}</small></span>
      <span class="strip-status"><strong>${escapeHTML(phase)}</strong><small>RWY ${escapeHTML(aircraft.runway)}</small></span>`;
  }
}

function renderClearance() {
  const aircraft = getSelected();
  const options = clearanceOptions(aircraft);
  const signature = JSON.stringify([aircraft?.id, aircraft?.phase, aircraft?.runway, options]);
  if (signature === clearanceSignature) return;

  const focusedCommand = clearancePanel.contains(document.activeElement) ? document.activeElement.dataset.command : null;
  clearanceSignature = signature;
  byId('clearance-runway').textContent = aircraft ? `RWY ${aircraft.runway}` : '';
  if (!aircraft) {
    clearancePanel.innerHTML = '<p class="empty">Select an aircraft on the scope or a flight strip.</p>';
    return;
  }

  const reasons = [...new Set(options.filter(({ enabled, reason }) => !enabled && reason).map(({ reason }) => reason))];
  const actions = options.map(({ id, label, enabled, reason, guided }, index) => `
    <button class="clearance-action${guided ? ' guided' : ''}" type="button" data-command="${id}" title="${escapeHTML(reason || label)}"
      ${enabled ? `aria-keyshortcuts="${index + 1}"` : 'disabled'}>
      <span>${escapeHTML(label)}</span><kbd>${index + 1}</kbd>
    </button>`).join('');
  clearancePanel.innerHTML = `
    <div class="clearance-aircraft">
      <strong>${escapeHTML(aircraft.callsign)}</strong><span>${escapeHTML(aircraft.type)} · ${escapeHTML(displayPhase(aircraft))}</span>
    </div>
    <div class="clearance-actions">${actions}</div>
    ${reasons.length ? `<p class="clearance-note">${escapeHTML(reasons.join(' · '))}</p>` : ''}
    ${!options.length ? '<p class="clearance-note">No clearance available in this phase.</p>' : ''}`;

  if (focusedCommand) {
    const next = clearancePanel.querySelector(`[data-command="${focusedCommand}"]:not(:disabled)`);
    if (next) next.focus({ preventScroll: true });
  }
}

function renderRadio() {
  const recent = simulation.log[0]?.id;
  if (recent === lastLogId) return;
  lastLogId = recent;
  const labels = { pilot: 'PILOT', tower: 'TOWER', ai: 'AI TOWER', system: 'SYSTEM', warning: 'ALERT' };
  const log = byId('radio-log');
  const previousHeight = log.scrollHeight;
  const previousScroll = log.scrollTop;
  log.innerHTML = simulation.log.slice(0, 70).map(({ kind, callsign, text, time, reason }) => `
    <li data-kind="${kind}">
      <time datetime="${new Date(time).toISOString()}">${utcClock.format(time)}</time>
      <span class="radio-source">${escapeHTML(kind === 'pilot' ? callsign : labels[kind])}</span>
      <span class="radio-text"${reason ? ` title="${escapeHTML(reason)}"` : ''}>${escapeHTML(text)}</span>
    </li>`).join('');
  if (previousScroll > 0) log.scrollTop = previousScroll + Math.max(0, log.scrollHeight - previousHeight);
}

function renderRunways() {
  const strips = Object.values(RUNWAYS).map(({ id, ends }) => {
    const occupants = getRunwayOccupancy(simulation, ends[0]);
    const interval = simulation.runwayAvailable[id] > simulation.elapsed;
    const busy = occupants.length > 0 || interval;
    const text = occupants.length ? occupants.map(({ callsign }) => callsign).join(', ')
      : interval ? 'SPACING' : 'CLEAR';
    return `<div data-busy="${busy}">
      <span class="status-dot" data-busy="${busy}"></span>
      <strong>${ends.join(' / ')}</strong><span class="runway-state">${escapeHTML(text)}</span>
    </div>`;
  }).join('');
  if (lastRunwaySignature !== strips) {
    byId('runway-status').innerHTML = strips;
    lastRunwaySignature = strips;
  }

  const { arrivals, departures, goArounds, incidents } = simulation.stats;
  const statsSignature = [arrivals, departures, goArounds, incidents].join(',');
  if (lastStatsSignature === statsSignature) return;
  lastStatsSignature = statsSignature;
  byId('total-arrivals').textContent = arrivals;
  byId('total-departures').textContent = departures;
  byId('total-around').textContent = goArounds;
  byId('total-incidents').textContent = incidents;
}

function renderConditions() {
  const { weather, activeRunways } = simulation;
  const clockStopped = guide ? !guide.running : paused;
  const signature = JSON.stringify([weather, weatherStatus, latestReport?.fetchedAt, settings.mode, clockStopped, Boolean(tutorial), activeRunways]);
  if (lastWeatherSignature === signature) return;
  lastWeatherSignature = signature;

  const usingLive = settings.mode === 'reality';
  byId('session-mode').textContent = tutorial ? 'Guided shift' : usingLive ? 'Reality' : 'Manual';
  byId('session-dot').dataset.paused = String(clockStopped);
  byId('weather-name').textContent = weather.name;
  const detail = byId('weather-detail');
  if (usingLive) {
    if (latestReport) {
      const label = weatherStatus === 'live' ? 'METAR' : 'Stale METAR';
      detail.textContent = `${label} · ${utcClock.format(Date.parse(latestReport.observedAt)).slice(0, 5)}Z`;
      detail.title = `${latestReport.source} · ${latestReport.raw}`;
    } else {
      detail.textContent = weatherStatus === 'pending' ? 'Awaiting METAR · preset' : 'METAR unavailable · preset';
      detail.removeAttribute('title');
    }
  } else {
    detail.textContent = '';
    detail.removeAttribute('title');
  }

  const direction = Number.isFinite(weather.windDir) ? String(Math.round(weather.windDir)).padStart(3, '0') + '°' : 'VRB';
  const baseWind = weather.windSpeed ? `${direction} / ${Math.round(weather.windSpeed)}` : 'CALM';
  const gust = Number.isFinite(weather.gust) ? `G${Math.round(weather.gust)}` : '';
  byId('wind').textContent = weather.windSpeed ? `${baseWind}${gust} KT` : baseWind;
  const visibility = weather.visibility;
  byId('visibility').textContent = latestReport && latestReport.visibility === null
    ? '—' : visibility >= 10000 ? '10+ KM' : visibility < 1000 ? `${visibility} M` : `${(visibility / 1000).toFixed(1)} KM`;
  byId('ceiling').textContent = weather.ceiling === null ? '—' : `${Math.round(weather.ceiling)} FT`;
  byId('arrival-runway').textContent = activeRunways.arrival;
  byId('departure-runway').textContent = activeRunways.departure;
}

function renderClock() {
  const now = settings.mode === 'reality' ? Date.now() : simulation.now;
  const clock = byId('clock');
  const value = utcClock.format(now);
  if (clock.textContent !== value) {
    clock.textContent = value;
    clock.dateTime = new Date(now).toISOString();
    byId('local-clock').textContent = `${localClock.format(now).slice(0, 5)} LOCAL`;
  }
}

function renderPanels() {
  if (tutorial) {
    guide = getTutorialGuide(tutorial, simulation, selectedId);
    renderTutorial();
  }
  renderClock();
  renderConditions();
  renderController();
  renderStrips();
  renderClearance();
  renderRadio();
  renderRunways();
}

function issueClearance(command) {
  const aircraft = getSelected();
  if (!aircraft) return;
  const option = clearanceOptions(aircraft).find(({ id }) => id === command);
  if (!option?.enabled) return;
  if (settings.mode === 'reality') simulation.now = Date.now();
  const result = applyClearance(simulation, aircraft.id, command);
  if (result.ok && tutorial) recordTutorialClearance(tutorial, aircraft.id, command);
  byId('command-feedback').textContent = result.ok ? `${aircraft.callsign}, ${option.label}.` : result.reason;
  renderPanels();
  renderTargets();
}

function renderController() {
  const { controller, log } = simulation;
  const status = byId('controller-status');
  const aiActive = controller === 'ai';
  if (status.dataset.mode !== controller) {
    status.dataset.mode = controller;
    status.textContent = aiActive ? 'AI control' : 'Manual control';
    controllerToggle.dataset.mode = controller;
    controllerToggle.textContent = aiActive ? 'Take control' : 'Hand over to AI';
    byId('ai-clearance').hidden = !aiActive;
  }
  if (!aiActive) return;
  const last = log.find(({ kind }) => kind === 'ai');
  const text = last?.text ?? (paused ? 'The AI will begin when the shift resumes.' : 'Monitoring traffic and runway status.');
  const reason = last?.reason ?? '';
  const label = last ? 'Last AI clearance' : 'AI controller';
  if (byId('ai-clearance-label').textContent !== label) byId('ai-clearance-label').textContent = label;
  if (byId('ai-clearance-text').textContent !== text) byId('ai-clearance-text').textContent = text;
  if (byId('ai-clearance-reason').textContent !== reason) byId('ai-clearance-reason').textContent = reason;
}

function toggleController() {
  if (tutorial) return;
  if (settings.mode === 'reality') simulation.now = Date.now();
  setTowerController(simulation, simulation.controller === 'ai' ? 'manual' : 'ai');
  nextAiDecisionAt = simulation.elapsed;
  renderPanels();
}

function runAiController() {
  if (simulation.controller !== 'ai' || simulation.elapsed < nextAiDecisionAt) return;
  nextAiDecisionAt = simulation.elapsed + AI_DECISION_INTERVAL;
  const choice = chooseClearance(simulation);
  if (choice) applyClearance(simulation, choice.aircraftId, choice.command, { controller: 'ai', reason: choice.reason });
}

function updateView() {
  const { width, height } = scope.getBoundingClientRect();
  if (!width || !height) return;
  const minimumWidth = width < 600 ? 720 : chartWidth;
  const baseScale = Math.min(width / minimumWidth, height / chartHeight);
  view.scale = baseScale * zoom;
  view.width = width / view.scale;
  view.height = height / view.scale;
  view.x = center.x - view.width / 2;
  view.y = center.y - view.height / 2;
  scope.setAttribute('viewBox', `${view.x} ${view.y} ${view.width} ${view.height}`);
  const barLength = PIXELS_PER_NM * view.scale;
  byId('range-label').textContent = barLength > 110 ? '0.5 NM' : '1 NM';
  byId('scale-line').style.width = `${barLength > 110 ? barLength / 2 : barLength}px`;
  byId('zoom-reset').textContent = `${Math.round(zoom * 100)}%`;
  byId('zoom-out').disabled = zoom <= .75;
  byId('zoom-in').disabled = zoom >= 3;
  renderTargets();
}

function setZoom(next) {
  zoom = Math.min(3, Math.max(.75, next));
  updateView();
}

function createTarget(aircraft) {
  const node = document.createElementNS(svgNS, 'g');
  const isArrival = aircraft.operation === 'arrival';
  node.classList.add('target', aircraft.operation);
  node.setAttribute('tabindex', '0');
  node.setAttribute('role', 'button');
  node.dataset.id = aircraft.id;
  node.innerHTML = `
    <title></title><circle class="target-hit" r="13"/>
    <circle class="target-halo" r="8"/>
    <path class="target-line target-heading" d="M0 -7v-8"/>
    ${isArrival ? '<path class="target-shape" d="M0 -5 5 0 0 5 -5 0Z"/>' : '<rect class="target-shape" x="-4" y="-4" width="8" height="8" rx="1"/>'}
    <path class="target-line target-leader"/>
    <g class="target-tag">
      <rect class="target-box" width="76" height="32"/>
      <text class="target-label" x="6" y="13">${escapeHTML(aircraft.callsign)}</text>
      <text class="target-meta" x="6" y="25"></text>
    </g>`;
  targetLayer.append(node);
  return {
    node, title: node.querySelector('title'), heading: node.querySelector('.target-heading'),
    leader: node.querySelector('.target-leader'), tag: node.querySelector('.target-tag'), meta: node.querySelector('.target-meta'),
  };
}

function worldPosition(aircraft) {
  const { threshold, opposite } = CHART_RUNWAYS[aircraft.runway];
  const { along, cross, heading } = getAircraftPosition(aircraft);
  const dx = opposite.x - threshold.x;
  const dy = opposite.y - threshold.y;
  const length = Math.hypot(dx, dy);
  return {
    x: threshold.x + (along * dx - cross * dy) / length * PIXELS_PER_NM,
    y: threshold.y + (along * dy + cross * dx) / length * PIXELS_PER_NM,
    heading,
  };
}

function renderTargets() {
  const active = trafficInPattern();
  const activeIds = new Set(active.map(({ id }) => id));
  const tagWidth = 76;
  const tagHeight = 32;
  const offsets = [[14, -38], [14, 8], [-90, -38], [-90, 8], [28, 38], [-104, 38], [34, -72], [-110, -72]];
  const labels = [];

  for (const [id, target] of trackNodes) {
    if (!activeIds.has(id)) {
      target.node.remove();
      trackNodes.delete(id);
    }
  }

  const fullWidth = view.width * view.scale;
  const fullHeight = view.height * view.scale;
  const constrain = (value, min, max) => Math.min(Math.max(min, max), Math.max(min, value));
  for (const aircraft of active) {
    const target = trackNodes.get(aircraft.id) ?? createTarget(aircraft);
    trackNodes.set(aircraft.id, target);
    const position = worldPosition(aircraft);
    const x = (position.x - view.x) * view.scale;
    const y = (position.y - view.y) * view.scale;
    const targetX = constrain(x, 12, fullWidth - 12);
    const targetY = constrain(y, 18, fullHeight - 24);
    const offscreen = Math.abs(x - targetX) > 1 || Math.abs(y - targetY) > 1;
    const defaultOffset = targetX > fullWidth * .72 ? offsets[2] : offsets[0];
    const makeLabel = ([dx, dy]) => ({
      x: constrain(targetX + dx, 5, fullWidth - tagWidth - 5),
      y: constrain(targetY + dy, 5, fullHeight - tagHeight - 17),
    });
    const label = [defaultOffset, ...offsets].map(makeLabel).find((candidate) =>
      labels.every((other) => Math.abs(candidate.x - other.x) > tagWidth + 4 || Math.abs(candidate.y - other.y) > tagHeight + 4),
    ) ?? makeLabel(defaultOffset);
    labels.push(label);

    const shiftX = label.x - targetX;
    const shiftY = label.y - targetY;
    const anchorX = shiftX < 0 && shiftX + tagWidth < 0 ? shiftX + tagWidth : Math.max(0, shiftX);
    target.node.setAttribute('transform', `translate(${view.x + targetX / view.scale} ${view.y + targetY / view.scale}) scale(${1 / view.scale})`);
    target.heading.setAttribute('transform', `rotate(${position.heading})`);
    target.tag.setAttribute('transform', `translate(${shiftX} ${shiftY})`);
    target.leader.setAttribute('d', `M0 0L${anchorX} ${shiftY + tagHeight / 2}`);
    const selected = aircraft.id === selectedId;
    target.node.classList.toggle('selected', selected);
    target.node.classList.toggle('guided', guide?.aircraftId === aircraft.id);
    target.node.classList.toggle('target-offscreen', offscreen);
    target.node.setAttribute('aria-pressed', String(selected));
    const labelText = `${aircraft.callsign}, ${displayPhase(aircraft)}, runway ${aircraft.runway}`;
    if (target.title.textContent !== labelText) {
      target.title.textContent = labelText;
      target.node.setAttribute('aria-label', labelText);
    }
    const telemetry = aircraft.phase === 'final' ? `${aircraft.distance.toFixed(1)} NM`
      : aircraft.altitude > 0 ? `${aircraft.altitude} FT` : `RWY ${aircraft.runway}`;
    if (target.meta.textContent !== telemetry) target.meta.textContent = telemetry;
  }
}

function renderPause() {
  const button = byId('pause');
  button.setAttribute('aria-pressed', String(paused));
  button.innerHTML = paused
    ? '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="m6 4 8 5-8 5Z"/></svg>Run'
    : '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M6 4v10m6-10v10"/></svg>Pause';
  renderConditions();
}

function renderTutorial() {
  if (tutorialPanel.dataset.guide === guide.id) return;
  tutorialPanel.dataset.guide = guide.id;
  tutorialPanel.dataset.step = guide.step;
  tutorialPanel.dataset.status = guide.status;
  byId('tutorial-step').textContent = `Step ${guide.step} of ${TUTORIAL_TOTAL_STEPS}`;
  const progress = byId('tutorial-progress');
  progress.max = TUTORIAL_TOTAL_STEPS;
  progress.value = guide.status === 'complete' ? TUTORIAL_TOTAL_STEPS : guide.step - 1;
  byId('tutorial-title').textContent = guide.title;
  byId('tutorial-description').textContent = guide.body;
  byId('tutorial-announcement').textContent = `${guide.title}. ${guide.body}`;
  byId('tutorial-restart').hidden = guide.status !== 'retry';
  tutorialExit.textContent = guide.status === 'complete' ? 'Return to Tower' : 'Exit tutorial';
}

function syncStripFilter() {
  document.querySelectorAll('[data-filter]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  });
}

function setTutorialControls(active) {
  tutorialPanel.hidden = !active;
  tutorialStart.hidden = active;
  tutorialStart.setAttribute('aria-expanded', String(active));
  document.querySelectorAll('#pause, #settings, #controller-toggle, [data-speed], [data-filter]').forEach((button) => {
    button.disabled = active;
  });
}

function startTutorial() {
  previousShift ??= { simulation, settings, selectedId, filter, latestReport, weatherStatus, zoom, center: { ...center } };
  settings = { ...settings, mode: 'manual' };
  updateLiveWeather();
  simulation = createTutorialSimulation(simulation.now);
  tutorial = createTutorial(simulation);
  selectedId = undefined;
  filter = 'all';
  lastLogId = undefined;
  delete tutorialPanel.dataset.guide;
  center = { x: chartX + chartWidth / 2, y: chartY + chartHeight / 2 };
  zoom = 1;
  setTutorialControls(true);
  syncStripFilter();
  renderPanels();
  updateView();
  byId('tutorial-title').focus();
}

function exitTutorial() {
  if (!previousShift) return;
  ({ simulation, settings, selectedId, filter, latestReport, weatherStatus, zoom, center } = previousShift);
  previousShift = undefined;
  tutorial = undefined;
  guide = undefined;
  lastLogId = undefined;
  setTutorialControls(false);
  syncStripFilter();
  renderPanels();
  updateView();
  updateLiveWeather();
  tutorialStart.focus({ preventScroll: true });
}

async function fetchWeatherReport() {
  const signal = AbortSignal.timeout(8500);
  if (location.hostname.endsWith('.github.io')) return fetchHostedWeather({ signal });
  const response = await fetch('/api/weather', { signal });
  if (!response.ok) throw new Error('METAR unavailable');
  return response.json();
}

function updateLiveWeather() {
  clearTimeout(weatherTimer);
  const requestId = ++weatherRequest;
  if (settings.mode !== 'reality') {
    latestReport = undefined;
    weatherStatus = 'pending';
    return;
  }
  fetchWeatherReport()
    .then((report) => {
      if (requestId !== weatherRequest) return;
      latestReport = report;
      weatherStatus = report.stale ? 'stale' : 'live';
      setWeather(simulation, weatherFromReport(report));
    })
    .catch(() => {
      if (requestId !== weatherRequest) return;
      if (latestReport && Date.now() - Date.parse(latestReport.observedAt) > 6 * 60 * 60_000) {
        latestReport = undefined;
        setWeather(simulation, settings.preset);
      }
      weatherStatus = latestReport ? 'stale' : 'unavailable';
    })
    .finally(() => {
      if (requestId !== weatherRequest) return;
      renderPanels();
      weatherTimer = setTimeout(updateLiveWeather, weatherStatus === 'live' ? 300_000 : 60_000);
    });
}

function weatherFromReport(report) {
  return {
    id: 'metar', name: 'LHBP observation', windDir: report.windDirection, windSpeed: report.windSpeed,
    gust: report.windGust, visibility: report.visibility, ceiling: report.ceiling,
  };
}

function renderSetupMode() {
  const live = controls.mode.value === 'reality';
  byId('preset-field').hidden = live;
  byId('time-field').hidden = live;
  controls.localTime.disabled = live;
  byId('live-note').hidden = !live;
}

function readSetup() {
  return {
    mode: controls.mode.value, traffic: controls.traffic.value, runwayDirection: controls.runwayDirection.value,
    preset: controls.preset.value, localTime: controls.localTime.value || settings.localTime,
  };
}

function saveSetup(startNew) {
  if (!form.reportValidity()) return;
  const previous = settings;
  settings = readSetup();
  const live = settings.mode === 'reality';
  const changedTime = previous.mode !== settings.mode || (!live && previous.localTime !== settings.localTime);
  const now = live ? Date.now() : shiftTime(settings.localTime);
  const weather = live && latestReport ? weatherFromReport(latestReport) : settings.preset;
  if (startNew) {
    simulation = createSimulation({ ...settings, weather, now, seed: Date.now(), controller: simulation.controller });
    nextAiDecisionAt = 0;
    clearanceSignature = '';
    lastLogId = undefined;
    selectedId = simulation.aircraft[0]?.id;
    paused = false;
  } else {
    simulation.mode = settings.mode;
    setTraffic(simulation, settings.traffic);
    if (changedTime) {
      simulation.startTime = now - Math.round(simulation.elapsed * 1000);
      simulation.now = now;
    }
    if (settings.runwayDirection !== previous.runwayDirection) setRunwayDirection(simulation, settings.runwayDirection);
    if (settings.mode !== previous.mode || (!live && settings.preset !== previous.preset)) setWeather(simulation, weather);
  }
  updateLiveWeather();
  dialog.close();
  renderPause();
  renderPanels();
  renderTargets();
}

byId('traffic-options').replaceChildren(...Object.values(TRAFFIC_LEVELS).map(({ id, name }) => new Option(name, id)));
byId('weather-options').replaceChildren(...Object.values(WEATHER_PRESETS).map(({ id, name }) => new Option(name, id)));

tutorialStart.addEventListener('click', startTutorial);
byId('tutorial-restart').addEventListener('click', startTutorial);
tutorialExit.addEventListener('click', exitTutorial);
controllerToggle.addEventListener('click', toggleController);
openSetup.addEventListener('click', () => {
  for (const [key, value] of Object.entries(settings)) controls[key].value = value;
  renderSetupMode();
  dialog.showModal();
});
form.addEventListener('change', renderSetupMode);
form.addEventListener('submit', (event) => {
  event.preventDefault();
  saveSetup(true);
});
byId('apply-setup').addEventListener('click', () => saveSetup(false));
byId('close-setup').addEventListener('click', () => dialog.close());
byId('pause').addEventListener('click', () => {
  paused = !paused;
  renderPause();
});
document.querySelector('.speed-control').addEventListener('click', (event) => {
  const button = event.target.closest('[data-speed]');
  if (!button) return;
  speed = Number(button.dataset.speed);
  document.querySelectorAll('[data-speed]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
});
document.querySelector('.strip-filters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  filter = button.dataset.filter;
  syncStripFilter();
  renderStrips();
});
strips.addEventListener('click', (event) => {
  const strip = event.target.closest('.strip');
  if (strip) selectFlight(strip.dataset.id);
});
clearancePanel.addEventListener('click', (event) => {
  const button = event.target.closest('[data-command]');
  if (button && !button.disabled) issueClearance(button.dataset.command);
});
targetLayer.addEventListener('click', (event) => {
  const target = event.target.closest('.target');
  if (target) selectFlight(target.dataset.id);
});
targetLayer.addEventListener('keydown', (event) => {
  const target = event.target.closest('.target');
  if (target && (event.key === 'Enter' || event.code === 'Space')) {
    event.preventDefault();
    event.stopPropagation();
    selectFlight(target.dataset.id);
  }
});
document.addEventListener('keydown', (event) => {
  if (dialog.open || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.closest('input, select, textarea, [contenteditable="true"]')) return;
  if (!tutorial && event.code === 'Space' && !event.target.closest('button')) {
    event.preventDefault();
    paused = !paused;
    renderPause();
  }
  if (/^[123]$/.test(event.key)) {
    const aircraft = getSelected();
    const option = clearanceOptions(aircraft)[Number(event.key) - 1];
    if (option?.enabled) issueClearance(option.id);
  }
});

byId('zoom-out').addEventListener('click', () => setZoom(zoom / 1.25));
byId('zoom-in').addEventListener('click', () => setZoom(zoom * 1.25));
byId('zoom-reset').addEventListener('click', () => {
  center = { x: chartX + chartWidth / 2, y: chartY + chartHeight / 2 };
  setZoom(1);
});
scope.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || event.target.closest('.target')) return;
  scope.setPointerCapture(event.pointerId);
  scope.classList.add('dragging');
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
});
scope.addEventListener('pointermove', (event) => {
  if (!drag || drag.id !== event.pointerId) return;
  center.x = Math.min(chartWidth * 1.4, Math.max(-chartWidth * .4, center.x - (event.clientX - drag.x) / view.scale));
  center.y = Math.min(chartHeight * 1.4, Math.max(-chartHeight * .4, center.y - (event.clientY - drag.y) / view.scale));
  drag.x = event.clientX;
  drag.y = event.clientY;
  updateView();
});
scope.addEventListener('lostpointercapture', () => {
  drag = undefined;
  scope.classList.remove('dragging');
});
new ResizeObserver(updateView).observe(scope);

let lastFrame = performance.now();
let lastTrackUpdate = 0;
function animate(frame) {
  const delta = Math.min((frame - lastFrame) / 1000, .25);
  lastFrame = frame;
  const running = guide ? guide.running : !paused && !dialog.open;
  if (running && delta > 0) {
    const seconds = delta * (tutorial ? 8 : speed);
    if (settings.mode === 'reality') simulation.startTime = Date.now() - (simulation.elapsed + seconds) * 1000;
    advanceSimulation(simulation, seconds);
    runAiController();
    if (tutorial && getTutorialGuide(tutorial, simulation, selectedId).id !== guide.id) renderPanels();
    if (frame - lastTrackUpdate >= 40) {
      renderTargets();
      lastTrackUpdate = frame;
    }
  }
  if (frame - lastPanelUpdate >= 250) {
    renderPanels();
    lastPanelUpdate = frame;
  }
  requestAnimationFrame(animate);
}

renderPause();
renderPanels();
updateView();
requestAnimationFrame(animate);
