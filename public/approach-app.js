import {
  APPROACH_COURSE, APPROACH_RUNWAY, APPROACH_SEPARATION_FEET, APPROACH_SEPARATION_NM,
  APPROACH_STREAMS, APPROACH_VECTOR_LIMITS, advanceApproach, applyApproachClearance,
  createApproach, getApproachClearances, getApproachTracks,
} from './approach.js';
import { APPROACH_PIXELS_PER_NM, APPROACH_VIEW_BOX, approachMarkup, approachPoint } from './approach-chart.js';
import { getRunwayOccupancy, TRAFFIC_LEVELS, WEATHER_PRESETS } from './sim.js';

const byId = (id) => document.getElementById(id);
const radar = byId('radar');
const targetLayer = byId('targets');
const strips = byId('strips');
const dialog = byId('new-shift-dialog');
const setupForm = byId('new-shift-form');
const vectorForms = [...document.querySelectorAll('[data-vector]')];
const clearanceButtons = [...document.querySelectorAll('[data-command]')];
const targetNodes = new Map();
const stripNodes = new Map();
const svgNS = 'http://www.w3.org/2000/svg';
const [chartX, chartY, chartWidth, chartHeight] = APPROACH_VIEW_BOX.split(' ').map(Number);

const timeFormat = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
const utcClock = new Intl.DateTimeFormat('en-GB', { ...timeFormat, timeZone: 'UTC' });
const localClock = new Intl.DateTimeFormat('en-GB', { ...timeFormat, timeZone: 'Europe/Budapest' });
const flightPhases = { vectoring: 'Vectoring', intercepting: 'Intercepting', established: 'Established', tower: 'With Tower' };
const radioSources = { approach: 'APPROACH', pilot: 'PILOT', ai: 'AI TOWER', system: 'SYSTEM', warning: 'ALERT' };
const vectorTargets = { heading: 'targetHeading', altitude: 'targetAltitude', speed: 'targetSpeed' };

let state = createApproach();
let selectedId = getApproachTracks(state)[0]?.id;
let vectorAircraftId;
let paused = false;
let speed = 1;
let lastRadioEntry;
let zoom = 1;
let center = { x: chartX + chartWidth / 2, y: chartY + chartHeight / 2 };
let drag;
const view = { x: chartX, y: chartY, width: chartWidth, height: chartHeight, scale: 1 };

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function setText(element, value) {
  const text = String(value ?? '');
  if (element.textContent !== text) element.textContent = text;
}

function headingText(value) {
  if (!Number.isFinite(value)) return '—';
  return String(Math.round(value) % 360 || 360).padStart(3, '0');
}

function phaseText(aircraft) {
  if (aircraft.towerPhase === 'go-around') return 'Going around';
  if (aircraft.towerPhase === 'rollout') return 'Landing roll';
  if (aircraft.towerPhase === 'vacating') return 'Vacating';
  if (aircraft.towerPhase === 'clear') return 'Runway vacated';
  return flightPhases[aircraft.phase] ?? aircraft.phase;
}

function selectFlight(id) {
  selectedId = id;
  setText(byId('command-feedback'), '');
  renderPanels();
  renderTargets(getApproachTracks(state));
}

function renderStrips(tracks, conflicted) {
  const active = new Set(tracks.map(({ id }) => id));
  for (const [id, strip] of stripNodes) {
    if (active.has(id)) continue;
    strip.remove();
    stripNodes.delete(id);
  }

  byId('strips-empty').hidden = tracks.length !== 0;
  setText(byId('strip-count'), `${tracks.length} active`);
  for (const aircraft of tracks) {
    let strip = stripNodes.get(aircraft.id);
    if (!strip) {
      strip = document.createElement('button');
      strip.type = 'button';
      strip.className = 'strip';
      strip.dataset.id = aircraft.id;
      strip.innerHTML = '<span class="op-tag"></span><span class="strip-id"><strong></strong><small></small></span><span class="strip-status"><strong></strong><small></small></span>';
      strips.append(strip);
      stripNodes.set(aircraft.id, strip);
    }
    const withTower = aircraft.phase === 'tower';
    strip.dataset.owner = withTower ? 'tower' : 'approach';
    strip.dataset.phase = aircraft.phase;
    strip.dataset.conflict = String(conflicted.has(aircraft.id));
    strip.setAttribute('aria-pressed', String(aircraft.id === selectedId));
    setText(strip.querySelector('.op-tag'), withTower ? 'TWR' : 'APP');
    setText(strip.querySelector('.strip-id strong'), aircraft.callsign);
    setText(strip.querySelector('.strip-id small'), `${aircraft.type} · FROM ${aircraft.origin}`);
    setText(strip.querySelector('.strip-status strong'), phaseText(aircraft));
    setText(strip.querySelector('.strip-status small'), `${Math.round(aircraft.altitude)} FT · ${Math.round(aircraft.speed)} KT`);
  }
}

function renderClearance(aircraft) {
  byId('no-selection').hidden = Boolean(aircraft);
  byId('aircraft-clearance').hidden = !aircraft;
  if (!aircraft) {
    setText(byId('selected-owner'), '');
    vectorAircraftId = undefined;
    return;
  }
  const withTower = aircraft.phase === 'tower';
  setText(byId('selected-owner'), withTower ? 'AI TOWER' : 'APPROACH');
  setText(byId('selected-callsign'), aircraft.callsign);
  setText(byId('selected-meta'), `${aircraft.type} · ${phaseText(aircraft)}`);
  setText(byId('selected-heading'), headingText(aircraft.heading));
  setText(byId('selected-altitude'), Math.round(aircraft.altitude));
  setText(byId('selected-speed'), Math.round(aircraft.speed));
  setText(byId('selected-range'), Math.hypot(aircraft.along, aircraft.cross).toFixed(1));
  byId('vector-controls').hidden = withTower;

  const menu = withTower ? [] : getApproachClearances(state, aircraft.id);
  for (const form of vectorForms) {
    const command = form.dataset.vector;
    const input = form.elements.value;
    const option = menu.find(({ id }) => id === command);
    input.disabled = !option?.enabled;
    form.querySelector('button').disabled = input.disabled;
    if (vectorAircraftId !== aircraft.id) {
      const current = aircraft[vectorTargets[command]] ?? aircraft[command];
      input.value = command === 'heading' ? headingText(current) : Math.round(current);
    }
  }
  vectorAircraftId = aircraft.id;
  for (const button of clearanceButtons) {
    const option = menu.find(({ id }) => id === button.dataset.command);
    button.disabled = !option?.enabled;
    button.title = option?.reason ?? '';
  }
  const nextCommand = menu.find(({ id }) => id === (aircraft.phase === 'established' ? 'handoff' : 'approach'));
  const ready = aircraft.phase === 'established' ? 'Ready to transfer to AI Tower.' : 'Ready to intercept final.';
  const detail = withTower ? 'AI Tower has control of this aircraft.' : nextCommand?.enabled ? ready : nextCommand?.reason;
  setText(byId('clearance-reason'), detail);
}

function renderRadio() {
  const recent = state.log[0];
  if (recent === lastRadioEntry) return;
  lastRadioEntry = recent;
  const log = byId('radio-log');
  const previousHeight = log.scrollHeight;
  const previousScroll = log.scrollTop;
  log.innerHTML = state.log.slice(0, 70).map(({ kind, callsign, text, time, reason }) => `
    <li data-kind="${kind}">
      <time datetime="${new Date(time).toISOString()}">${utcClock.format(time)}</time>
      <span class="radio-source">${escapeHTML(kind === 'pilot' ? callsign : radioSources[kind] ?? 'SYSTEM')}</span>
      <span class="radio-text"${reason ? ` title="${escapeHTML(reason)}"` : ''}>${escapeHTML(text)}</span>
    </li>`).join('');
  if (previousScroll > 0) log.scrollTop = previousScroll + Math.max(0, log.scrollHeight - previousHeight);
}

function renderPanels() {
  const utc = utcClock.format(state.now);
  const clock = byId('clock');
  if (clock.textContent !== utc) {
    setText(clock, utc);
    clock.dateTime = new Date(state.now).toISOString();
    setText(byId('local-clock'), `${localClock.format(state.now).slice(0, 5)} LOCAL`);
  }
  const tracks = getApproachTracks(state);
  const conflicted = new Set([...state.activeConflicts].flatMap((pair) => pair.split('/')));
  renderStrips(tracks, conflicted);
  renderClearance(tracks.find(({ id }) => id === selectedId));
  renderRadio();
  setText(byId('weather-summary'), `${state.weather.name} · ${headingText(state.weather.windDir)}° / ${state.weather.windSpeed} KT`);

  const runwayTraffic = getRunwayOccupancy(state.tower, APPROACH_RUNWAY);
  byId('tower-dot').dataset.busy = String(Boolean(runwayTraffic.length));
  setText(byId('tower-runway-state'), runwayTraffic.length ? 'Runway occupied' : 'Runway clear');
  setText(byId('tower-runway-note'), runwayTraffic.map(({ callsign }) => callsign).join(', '));
  setText(byId('total-handoffs'), state.stats.handoffs);
  setText(byId('total-landed'), state.stats.landed);
  setText(byId('total-around'), state.stats.goArounds);
  setText(byId('total-conflicts'), state.stats.conflicts);
  byId('shift-alert').hidden = conflicted.size === 0;
  setText(byId('shift-alert'), conflicted.size ? 'Separation alert on radar' : '');
}

function runClearance(command, value) {
  if (!selectedId) return;
  const tracks = getApproachTracks(state);
  const callsign = tracks.find(({ id }) => id === selectedId)?.callsign;
  const result = applyApproachClearance(state, selectedId, command, value);
  setText(byId('command-feedback'), result.ok ? '' : result.reason);
  const updatedTracks = getApproachTracks(state);
  if (result.ok && command === 'handoff') {
    selectedId = updatedTracks.find((aircraft) => aircraft.callsign === callsign)?.id;
  }
  renderPanels();
  renderTargets(updatedTracks);
}

function updateView() {
  const { width, height } = radar.getBoundingClientRect();
  if (!width || !height) return;
  const compactWidth = width < 600 ? 720 : chartWidth;
  view.scale = Math.min(width / compactWidth, height / chartHeight) * zoom;
  view.width = width / view.scale;
  view.height = height / view.scale;
  view.x = center.x - view.width / 2;
  view.y = center.y - view.height / 2;
  radar.setAttribute('viewBox', `${view.x} ${view.y} ${view.width} ${view.height}`);
  const range = view.scale > 1.4 ? 2 : 5;
  setText(byId('range-label'), `${range} NM`);
  byId('scale-line').style.width = `${range * APPROACH_PIXELS_PER_NM * view.scale}px`;
  setText(byId('zoom-reset'), `${Math.round(zoom * 100)}%`);
  byId('zoom-out').disabled = zoom <= .75;
  byId('zoom-in').disabled = zoom >= 2.5;
  renderTargets(getApproachTracks(state));
}

function setZoom(next) {
  zoom = Math.min(2.5, Math.max(.75, next));
  updateView();
}

function createTarget(aircraft) {
  const node = document.createElementNS(svgNS, 'g');
  node.classList.add('target');
  node.dataset.id = aircraft.id;
  node.setAttribute('tabindex', '0');
  node.setAttribute('role', 'button');
  node.innerHTML = `
    <circle class="target-hit" r="13"/><circle class="target-halo" r="9"/>
    <path class="target-line heading-vector" d="M0 -7v-20"/>
    <path class="target-shape" d="M0 -5 5 0 0 5 -5 0Z"/>
    <path class="target-line target-leader"/>
    <g class="target-tag">
      <rect class="target-box" width="104" height="32"/>
      <text class="target-label" x="6" y="13">${escapeHTML(aircraft.callsign)}</text>
      <text class="target-meta" x="6" y="25"></text>
    </g>`;
  targetLayer.append(node);
  return {
    node, vector: node.querySelector('.heading-vector'), leader: node.querySelector('.target-leader'),
    tag: node.querySelector('.target-tag'), meta: node.querySelector('.target-meta'),
  };
}

function renderTargets(tracks) {
  const active = new Set(tracks.map(({ id }) => id));
  for (const [id, target] of targetNodes) {
    if (active.has(id)) continue;
    target.node.remove();
    targetNodes.delete(id);
  }

  const screenWidth = view.width * view.scale;
  const screenHeight = view.height * view.scale;
  const clamp = (value, min, max) => Math.min(Math.max(min, max), Math.max(min, value));
  const tagWidth = 104;
  const tagHeight = 32;
  const occupiedLabels = [];
  const positions = new Map(tracks.map((aircraft) => [aircraft.id, approachPoint(aircraft)]));
  const pairs = [...state.activeConflicts].map((pair) => pair.split('/'));
  const conflictIds = new Set(pairs.flat());
  for (const aircraft of tracks) {
    const target = targetNodes.get(aircraft.id) ?? createTarget(aircraft);
    targetNodes.set(aircraft.id, target);
    const position = positions.get(aircraft.id);
    const x = (position.x - view.x) * view.scale;
    const y = (position.y - view.y) * view.scale;
    const visibleX = clamp(x, 12, screenWidth - 12);
    const visibleY = clamp(y, 15, screenHeight - 22);
    const right = visibleX < screenWidth * .66;
    const nearSide = right ? 14 : -tagWidth - 14;
    const farSide = right ? -tagWidth - 14 : 14;
    const offsets = [[nearSide, -37], [nearSide, 9], [farSide, -37], [farSide, 9], [nearSide, 47]];
    const choices = offsets.map(([dx, dy]) => ({
      x: clamp(visibleX + dx, 4, screenWidth - tagWidth - 4),
      y: clamp(visibleY + dy, 4, screenHeight - tagHeight - 12),
    }));
    const label = choices.find((candidate) => occupiedLabels.every((other) =>
      Math.abs(other.x - candidate.x) > tagWidth + 3 || Math.abs(other.y - candidate.y) > tagHeight + 3,
    )) ?? choices[0];
    occupiedLabels.push(label);

    const shiftX = label.x - visibleX;
    const shiftY = label.y - visibleY;
    const anchorX = shiftX < 0 && shiftX + tagWidth < 0 ? shiftX + tagWidth : Math.max(0, shiftX);
    target.node.setAttribute('transform', `translate(${view.x + visibleX / view.scale} ${view.y + visibleY / view.scale}) scale(${1 / view.scale})`);
    target.vector.setAttribute('d', `M0 -7v-${Math.round(8 + aircraft.speed * .06)}`);
    target.vector.setAttribute('transform', `rotate(${aircraft.heading})`);
    target.tag.setAttribute('transform', `translate(${shiftX} ${shiftY})`);
    target.leader.setAttribute('d', `M0 0L${anchorX} ${shiftY + tagHeight / 2}`);
    target.node.classList.toggle('selected', aircraft.id === selectedId);
    target.node.classList.toggle('tower', aircraft.phase === 'tower');
    target.node.classList.toggle('conflict', conflictIds.has(aircraft.id));
    target.node.classList.toggle('target-offscreen', visibleX !== x || visibleY !== y);
    target.node.setAttribute('aria-pressed', String(aircraft.id === selectedId));
    target.node.setAttribute('aria-label', `${aircraft.callsign}, ${phaseText(aircraft)}, ${Math.round(aircraft.altitude)} feet`);
    setText(target.meta, `${Math.round(aircraft.altitude)} FT · ${Math.round(aircraft.speed)} KT`);
  }
  byId('separation-alerts').innerHTML = pairs.map(([first, second]) => {
    const from = positions.get(first);
    const to = positions.get(second);
    return from && to ? `<line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}"/>` : '';
  }).join('');
}

function renderPause() {
  const button = byId('pause');
  button.setAttribute('aria-pressed', String(paused));
  button.innerHTML = paused
    ? '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="m6 4 8 5-8 5Z"/></svg>Run'
    : '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M6 4v10m6-10v10"/></svg>Pause';
}

byId('radar-chart').innerHTML = approachMarkup;
setText(byId('final-course'), `${headingText(APPROACH_COURSE)}°T`);
setText(byId('separation-minima'), `${APPROACH_SEPARATION_NM} NM / ${APPROACH_SEPARATION_FEET} FT`);
setText(byId('streams-summary'), APPROACH_STREAMS.map(({ label }) => label).join(' · '));
const empty = document.createElement('p');
empty.id = 'strips-empty';
empty.className = 'empty';
empty.textContent = 'No active arrivals';
strips.append(empty);

for (const form of vectorForms) {
  const command = form.dataset.vector;
  const input = form.elements.value;
  [input.min, input.max] = APPROACH_VECTOR_LIMITS[command];
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    runClearance(command, input.valueAsNumber);
  });
}
for (const button of clearanceButtons) {
  button.addEventListener('click', () => runClearance(button.dataset.command));
}
strips.addEventListener('click', (event) => {
  const strip = event.target.closest('.strip');
  if (strip) selectFlight(strip.dataset.id);
});
targetLayer.addEventListener('click', (event) => {
  const target = event.target.closest('.target');
  if (target) selectFlight(target.dataset.id);
});
targetLayer.addEventListener('keydown', (event) => {
  const target = event.target.closest('.target');
  if (!target || (event.code !== 'Space' && event.key !== 'Enter')) return;
  event.preventDefault();
  event.stopPropagation();
  selectFlight(target.dataset.id);
});

byId('pause').addEventListener('click', () => {
  paused = !paused;
  renderPause();
});
document.addEventListener('keydown', (event) => {
  if (dialog.open || event.repeat || event.code !== 'Space' || event.target.closest('button, a, input, select')) return;
  event.preventDefault();
  byId('pause').click();
});
document.querySelector('.speed-control').addEventListener('click', (event) => {
  const button = event.target.closest('[data-speed]');
  if (!button) return;
  speed = Number(button.dataset.speed);
  document.querySelectorAll('[data-speed]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
});
setupForm.elements.traffic.replaceChildren(...Object.values(TRAFFIC_LEVELS).map(({ id, name }) => new Option(name, id)));
setupForm.elements.weather.replaceChildren(...Object.values(WEATHER_PRESETS).map(({ id, name }) => new Option(name, id)));
byId('new-shift').addEventListener('click', () => {
  setupForm.elements.traffic.value = state.traffic;
  setupForm.elements.weather.value = state.weather.id;
  dialog.showModal();
});
byId('close-setup').addEventListener('click', () => dialog.close());
setupForm.addEventListener('submit', (event) => {
  event.preventDefault();
  state = createApproach({ traffic: setupForm.elements.traffic.value, weather: setupForm.elements.weather.value, seed: Date.now() });
  selectedId = getApproachTracks(state)[0]?.id;
  vectorAircraftId = undefined;
  paused = false;
  setText(byId('command-feedback'), '');
  dialog.close();
  renderPause();
  renderPanels();
  renderTargets(getApproachTracks(state));
});

byId('zoom-out').addEventListener('click', () => setZoom(zoom / 1.25));
byId('zoom-in').addEventListener('click', () => setZoom(zoom * 1.25));
byId('zoom-reset').addEventListener('click', () => {
  center = { x: chartX + chartWidth / 2, y: chartY + chartHeight / 2 };
  setZoom(1);
});
radar.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || event.target.closest('.target')) return;
  radar.setPointerCapture(event.pointerId);
  radar.classList.add('dragging');
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
});
radar.addEventListener('pointermove', (event) => {
  if (!drag || drag.id !== event.pointerId) return;
  center.x = Math.min(chartWidth * 1.3, Math.max(-chartWidth * .3, center.x - (event.clientX - drag.x) / view.scale));
  center.y = Math.min(chartHeight * 1.3, Math.max(-chartHeight * .3, center.y - (event.clientY - drag.y) / view.scale));
  drag.x = event.clientX;
  drag.y = event.clientY;
  updateView();
});
radar.addEventListener('lostpointercapture', () => {
  drag = undefined;
  radar.classList.remove('dragging');
});

let lastFrame = performance.now();
let lastTrackUpdate = 0;
let lastPanelUpdate = 0;
function animate(frame) {
  const seconds = Math.min((frame - lastFrame) / 1000, .25);
  lastFrame = frame;
  if (!paused && !dialog.open && seconds > 0) {
    advanceApproach(state, seconds * speed);
    if (frame - lastTrackUpdate >= 40) {
      renderTargets(getApproachTracks(state));
      lastTrackUpdate = frame;
    }
  }
  if (frame - lastPanelUpdate >= 200) {
    renderPanels();
    lastPanelUpdate = frame;
  }
  requestAnimationFrame(animate);
}

renderPause();
renderPanels();
new ResizeObserver(updateView).observe(radar);
updateView();
requestAnimationFrame(animate);
