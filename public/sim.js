export const RUNWAYS = {
  north: { id: 'north', ends: ['13L', '31R'], length: 3707, lengthNm: 3707 / 1852 },
  south: { id: 'south', ends: ['13R', '31L'], length: 3009, lengthNm: 3009 / 1852 },
};

export const FINAL_DECISION_DISTANCE = 0.12;
export const LANDING_VISIBILITY_MINIMUM = 250;

export const WEATHER_PRESETS = {
  clear: { id: 'clear', name: 'Clear', windDir: 300, windSpeed: 8, gust: null, visibility: 10000, ceiling: null },
  rain: { id: 'rain', name: 'Rain', windDir: 150, windSpeed: 13, gust: 19, visibility: 4200, ceiling: 1400 },
  fog: { id: 'fog', name: 'Fog', windDir: 310, windSpeed: 3, gust: null, visibility: 700, ceiling: 200 },
  gusts: { id: 'gusts', name: 'Gusty', windDir: 250, windSpeed: 22, gust: 32, visibility: 9000, ceiling: 3400 },
};

export const TRAFFIC_LEVELS = {
  light: { id: 'light', name: 'Light', interval: 175 },
  moderate: { id: 'moderate', name: 'Moderate', interval: 100 },
  busy: { id: 'busy', name: 'Busy', interval: 65 },
};

const RUNWAY_CONFIGURATION = {
  '13': { arrival: '13R', departure: '13L' },
  '31': { arrival: '31R', departure: '31L' },
};

const FLEET = [
  { prefix: 'WZZ', type: 'A21N', airport: 'LTN', speed: 144 },
  { prefix: 'RYR', type: 'B738', airport: 'STN', speed: 144 },
  { prefix: 'DLH', type: 'A320', airport: 'FRA', speed: 140 },
  { prefix: 'KLM', type: 'E195', airport: 'AMS', speed: 136 },
  { prefix: 'LOT', type: 'E190', airport: 'WAW', speed: 135 },
  { prefix: 'AUA', type: 'A320', airport: 'VIE', speed: 139 },
  { prefix: 'THY', type: 'B739', airport: 'IST', speed: 147 },
  { prefix: 'SWR', type: 'BCS3', airport: 'ZRH', speed: 138 },
  { prefix: 'QTR', type: 'B788', airport: 'DOH', speed: 152, heavy: true },
  { prefix: 'FIN', type: 'A319', airport: 'HEL', speed: 137 },
];

const OCCUPYING_PHASES = new Set(['lining-up', 'lined-up', 'takeoff-roll', 'rollout', 'vacating']);
const RUNWAY_HEADINGS = { '13': 132.5, '31': 312.5 };
const AIRPORT_ELEVATION = 495;
const MAX_LOG_ENTRIES = 150;
const SIMULATION_STEP = 0.125;
const HOLDING_CROSS = 0.12;

function runwayStrip(runway) {
  return RUNWAYS.north.ends.includes(runway) ? RUNWAYS.north : RUNWAYS.south;
}

function runwayHeading(runway) {
  return RUNWAY_HEADINGS[runway.slice(0, 2)];
}

function innerSide(runway) {
  const isNorth = runwayStrip(runway).id === 'north';
  return (runway.startsWith('13') === isNorth) ? 1 : -1;
}

function windComponent(weather, runway, useGust = false) {
  if (!Number.isFinite(weather.windDir)) return 0;
  const delta = (weather.windDir - runwayHeading(runway)) * Math.PI / 180;
  const wind = useGust ? weather.gust ?? weather.windSpeed : weather.windSpeed;
  return wind * Math.cos(delta);
}

function lowVisibility(weather) {
  return weather.visibility < 1500 || (weather.ceiling !== null && weather.ceiling < 300);
}

export function getRunwayTiming(weather, wake) {
  const reducedVisibility = lowVisibility(weather);
  const heavy = wake === 'H';
  return {
    lineUpSeconds: reducedVisibility ? 13 : 9,
    takeoffRollSeconds: heavy ? 37 : 30,
    spacingSeconds: (heavy ? 45 : 0) + (reducedVisibility ? 15 : 0),
    protectedFinalDistance: reducedVisibility ? 2.7 : 1.8,
  };
}

function normalizeWeather(weather) {
  if (typeof weather === 'string') return { ...(WEATHER_PRESETS[weather] ?? WEATHER_PRESETS.clear) };
  if (!weather) return { ...WEATHER_PRESETS.clear };
  return {
    ...WEATHER_PRESETS.clear,
    ...weather,
    windDir: Number.isFinite(weather.windDir) ? weather.windDir : null,
    windSpeed: Number.isFinite(weather.windSpeed) ? Math.max(0, weather.windSpeed) : 0,
    gust: Number.isFinite(weather.gust) ? weather.gust : null,
    visibility: Number.isFinite(weather.visibility) ? Math.max(0, weather.visibility) : 10000,
    ceiling: Number.isFinite(weather.ceiling) ? Math.max(0, weather.ceiling) : null,
  };
}

function validDirection(direction) {
  return direction === '13' || direction === '31' ? direction : 'auto';
}

function random(state) {
  state.randomState = (Math.imul(state.randomState, 1664525) + 1013904223) >>> 0;
  return state.randomState / 4294967296;
}

function log(state, kind, text, aircraft = null, reason = '') {
  state.log.unshift({
    id: ++state.logSequence,
    elapsed: state.elapsed,
    time: state.now,
    kind,
    aircraftId: aircraft?.id ?? null,
    callsign: aircraft?.callsign ?? null,
    text,
    ...(reason ? { reason } : {}),
  });
  if (state.log.length > MAX_LOG_ENTRIES) state.log.length = MAX_LOG_ENTRIES;
}

function updateRunways(state, report = true) {
  const previous = state.activeDirection;
  const direction = state.runwayDirection === 'auto'
    ? (windComponent(state.weather, '31R', true) < -5 ? '13' : '31')
    : state.runwayDirection;
  state.activeDirection = direction;
  const normal = RUNWAY_CONFIGURATION[direction];
  state.activeRunways = state.runwayUse === 'single' ? { ...normal, departure: normal.arrival } : { ...normal };
  if (report && previous !== direction) {
    log(state, 'system', `Runway change. Arrivals ${state.activeRunways.arrival}, departures ${state.activeRunways.departure}.`);
  }
}

function scheduleTraffic(state, operation, delay) {
  const base = TRAFFIC_LEVELS[state.traffic].interval;
  state.nextTraffic[operation] = state.elapsed + (delay ?? Math.round(base * (0.82 + 0.36 * random(state))));
}

function newAircraft(state, operation, options = {}) {
  const isArrival = operation === 'arrival';
  const fleet = options.fleet ?? FLEET[Math.floor(random(state) * FLEET.length)];
  const runway = state.activeRunways[operation];
  let callsign = options.callsign;
  if (!callsign) {
    const flightNumber = options.number ?? 100 + Math.floor(random(state) * 8800);
    callsign = fleet.prefix + flightNumber;
    while (state.aircraft.some(aircraft => aircraft.callsign === callsign)) {
      callsign = fleet.prefix + (100 + Math.floor(random(state) * 8800));
    }
  }
  const distance = isArrival ? options.distance ?? 4.1 + random(state) * 0.8 : 0;
  const phase = isArrival ? 'final' : options.ready ? 'holding' : 'taxi';
  const aircraft = {
    id: `flight-${++state.flightSequence}`,
    callsign,
    type: fleet.type,
    wake: options.wake ?? (fleet.heavy ? 'H' : 'M'),
    operation,
    phase,
    runway,
    altitude: isArrival ? (options.altitude ?? Math.round((AIRPORT_ELEVATION + distance * 318) / 100) * 100) : 0,
    speed: isArrival ? (options.speed ?? fleet.speed - windComponent(state.weather, runway)) : options.ready ? 0 : 14,
    distance,
    progress: 0,
    clearance: null,
    origin: isArrival ? fleet.airport : 'BUD',
    destination: isArrival ? 'BUD' : fleet.airport,
    phaseStarted: state.elapsed,
    started: state.elapsed,
    approachSpeed: fleet.speed,
    queueIndex: 0,
    holdAcknowledged: false,
    approachAcknowledged: false,
    goArounds: 0,
  };
  state.aircraft.push(aircraft);
  if (isArrival) {
    log(state, 'pilot', `Budapest Tower, ${callsign}, final runway ${runway}.`, aircraft);
  } else if (options.ready) {
    log(state, 'pilot', `Budapest Tower, ${callsign}, holding short runway ${runway}, ready for departure.`, aircraft);
  }
  return aircraft;
}

export function createSimulation(options = {}) {
  const startTime = new Date(options.now ?? Date.now()).getTime();
  const arrivalDistance = Number.isFinite(options.initialArrivalDistance) && options.initialArrivalDistance > 0
    ? options.initialArrivalDistance : 2.8;
  const state = {
    aircraft: [],
    log: [],
    stats: { arrivals: 0, departures: 0, goArounds: 0, incidents: 0 },
    traffic: Object.hasOwn(TRAFFIC_LEVELS, options.traffic) ? options.traffic : 'moderate',
    automaticTraffic: options.automaticTraffic !== false,
    weather: normalizeWeather(options.weather),
    elapsed: 0,
    startTime: Number.isFinite(startTime) ? startTime : Date.now(),
    now: Number.isFinite(startTime) ? startTime : Date.now(),
    mode: options.mode === 'reality' ? 'reality' : 'manual',
    controller: options.controller === 'ai' ? 'ai' : 'manual',
    runwayDirection: validDirection(options.runwayDirection),
    activeDirection: null,
    activeRunways: null,
    runwayUse: options.runwayUse === 'single' ? 'single' : 'parallel',
    runwayAvailable: { north: 0, south: 0 },
    randomState: Number.isFinite(options.seed) ? options.seed >>> 0 : 13471,
    partialStep: 0,
    nextTraffic: {},
    logSequence: 0,
    flightSequence: 0,
  };
  updateRunways(state, false);
  if (options.initialTraffic !== false || state.automaticTraffic) {
    log(state, 'system', `Budapest Tower. Arrivals runway ${state.activeRunways.arrival}, departures runway ${state.activeRunways.departure}.`);
  }
  if (options.initialTraffic !== false) {
    newAircraft(state, 'arrival', { fleet: FLEET[0], number: 2141, distance: arrivalDistance });
    newAircraft(state, 'departure', { fleet: FLEET[2], number: 1675, ready: true });
    if (state.traffic !== 'light') {
      newAircraft(state, 'arrival', { fleet: FLEET[1], number: 8385, distance: 6.4 });
      newAircraft(state, 'departure', { fleet: FLEET[3], number: 1376 });
    }
  }
  scheduleTraffic(state, 'arrival', state.traffic === 'light' ? 138 : state.traffic === 'busy' ? 34 : 58);
  scheduleTraffic(state, 'departure', state.traffic === 'light' ? 100 : state.traffic === 'busy' ? 30 : 55);
  updateQueues(state);
  return state;
}

export function acceptArrival(state, arrival) {
  const { callsign, type, wake, origin, distance, altitude, speed } = arrival ?? {};
  if (typeof callsign !== 'string' || !callsign.trim() || typeof type !== 'string' ||
      !Number.isFinite(distance) || distance <= 0 || !Number.isFinite(speed) || speed <= 0 ||
      state.aircraft.some((aircraft) => aircraft.callsign === callsign)) return null;

  const runway = state.activeRunways.arrival;
  // The Tower's final model applies the runway wind component to approach airspeed.
  return newAircraft(state, 'arrival', {
    callsign,
    distance,
    altitude: Number.isFinite(altitude) ? altitude : undefined,
    speed,
    wake: ['L', 'M', 'H'].includes(wake) ? wake : 'M',
    fleet: { type, airport: origin, speed: speed + windComponent(state.weather, runway) },
  });
}

export function setWeather(state, weather) {
  state.weather = normalizeWeather(weather);
  updateRunways(state);
}

export function setRunwayDirection(state, direction) {
  state.runwayDirection = validDirection(direction);
  updateRunways(state);
}

export function setTraffic(state, traffic) {
  if (!Object.hasOwn(TRAFFIC_LEVELS, traffic) || traffic === state.traffic) return;
  state.traffic = traffic;
  scheduleTraffic(state, 'arrival');
  scheduleTraffic(state, 'departure');
}

export function setTowerController(state, controller) {
  if ((controller !== 'manual' && controller !== 'ai') || state.controller === controller) return;
  state.controller = controller;
  log(state, 'system', controller === 'ai' ? 'AI has tower control.' : 'Manual tower control resumed.');
}

export function getRunwayOccupancy(state, runway) {
  const strip = Object.values(RUNWAYS).find(candidate => candidate.id === runway || candidate.ends.includes(runway));
  if (!strip) return [];
  return state.aircraft.filter(aircraft => strip.ends.includes(aircraft.runway) && OCCUPYING_PHASES.has(aircraft.phase));
}

function runwayBlocked(state, aircraft) {
  const occupant = getRunwayOccupancy(state, aircraft.runway).find(other => other !== aircraft);
  if (occupant) return `Runway occupied by ${occupant.callsign}`;
  if (state.runwayAvailable[runwayStrip(aircraft.runway).id] > state.elapsed) {
    return 'Runway spacing interval';
  }
  return '';
}

function arrivalAhead(state, aircraft) {
  const strip = runwayStrip(aircraft.runway);
  const { protectedFinalDistance } = getRunwayTiming(state.weather, aircraft.wake);
  return state.aircraft.find(other =>
    other !== aircraft && other.phase === 'final' && strip.ends.includes(other.runway) &&
    (other.clearance === 'land' || other.distance < protectedFinalDistance)
  );
}

function clearance(id, label, reason = '') {
  return { id, label, enabled: !reason, reason };
}

export function getClearances(state, aircraftId) {
  const aircraft = state.aircraft.find(candidate => candidate.id === aircraftId);
  if (!aircraft) return [];
  const { phase, runway } = aircraft;
  if (phase === 'final') {
    const otherCleared = state.aircraft.find(other =>
      other !== aircraft && other.phase === 'final' && other.clearance === 'land' &&
      runwayStrip(runway).ends.includes(other.runway)
    );
    const ahead = state.aircraft.find(other =>
      other !== aircraft && other.phase === 'final' && other.runway === runway && other.distance < aircraft.distance
    );
    const landReason = aircraft.clearance === 'land' ? 'Landing clearance issued'
      : runwayBlocked(state, aircraft) || (otherCleared ? `${otherCleared.callsign} cleared to land` : '') ||
        (ahead ? `${ahead.callsign} ahead on final` : '');
    return [
      clearance('land', 'Cleared to land', landReason),
      clearance('continue-approach', 'Continue approach', aircraft.clearance === 'land' ? 'Landing clearance issued'
        : aircraft.approachAcknowledged ? 'Approach acknowledged' : ''),
      clearance('go-around', 'Go around'),
    ];
  }
  if (phase === 'holding' || phase === 'lined-up') {
    const arrival = arrivalAhead(state, aircraft);
    const reason = runwayBlocked(state, aircraft) ||
      (aircraft.queueIndex > 0 ? 'Aircraft ahead at holding point' : '') ||
      (arrival ? `${arrival.callsign} on final` : '');
    if (phase === 'lined-up') {
      return [clearance('takeoff', 'Cleared for take-off', reason), clearance('vacate', 'Vacate runway')];
    }
    return [
      clearance('takeoff', 'Cleared for take-off', reason),
      clearance('line-up', 'Line up and wait', reason),
      clearance('hold-short', 'Hold short', aircraft.holdAcknowledged ? 'Holding short acknowledged' : ''),
    ];
  }
  if (phase === 'clear') return [clearance('contact-ground', 'Contact Ground')];
  if (phase === 'climb' && aircraft.distance > 0.55) return [clearance('contact-departure', 'Contact Departure')];
  return [];
}

function enterPhase(state, aircraft, phase, duration = null) {
  if (phase === 'complete') aircraft.finalPosition = getAircraftPosition(aircraft);
  aircraft.phase = phase;
  aircraft.phaseStarted = state.elapsed;
  aircraft.phaseDuration = duration;
  aircraft.progress = 0;
}

function goAround(state, aircraft, reason = null) {
  if (reason) log(state, 'warning', `${aircraft.callsign} going around, ${reason}.`, aircraft);
  state.stats.goArounds++;
  aircraft.goArounds++;
  aircraft.clearance = null;
  aircraft.approachAcknowledged = false;
  aircraft.goAroundStart = aircraft.distance;
  aircraft.goAroundAltitude = aircraft.altitude;
  aircraft.distance = 0;
  enterPhase(state, aircraft, 'go-around', 100);
}

export function applyClearance(state, aircraftId, command, { controller = 'manual', reason = '' } = {}) {
  if (state.controller !== controller) return { ok: false, reason: 'Controller no longer has tower control' };
  const aircraft = state.aircraft.find(candidate => candidate.id === aircraftId);
  const option = getClearances(state, aircraftId).find(candidate => candidate.id === command);
  if (!aircraft || !option?.enabled) return { ok: false, reason: option?.reason || 'Clearance unavailable' };
  const runway = aircraft.runway;
  const towerSource = controller === 'ai' ? 'ai' : 'tower';
  function readback(instruction, response) {
    log(state, towerSource, `${aircraft.callsign}, ${instruction}.`, aircraft, reason);
    log(state, 'pilot', `${response}, ${aircraft.callsign}.`, aircraft);
  }
  switch (command) {
    case 'land':
      aircraft.clearance = 'land';
      readback(`runway ${runway}, cleared to land`, `cleared to land runway ${runway}`);
      break;
    case 'continue-approach':
      aircraft.approachAcknowledged = true;
      readback('continue approach', 'continuing approach');
      break;
    case 'go-around':
      readback('go around', 'going around');
      goAround(state, aircraft);
      break;
    case 'hold-short':
      aircraft.holdAcknowledged = true;
      readback(`hold short of runway ${runway}`, `holding short runway ${runway}`);
      break;
    case 'line-up':
      aircraft.clearance = 'line-up';
      readback(`runway ${runway}, line up and wait`, `lining up and waiting runway ${runway}`);
      enterPhase(state, aircraft, 'lining-up', getRunwayTiming(state.weather, aircraft.wake).lineUpSeconds);
      break;
    case 'takeoff':
      aircraft.clearance = 'takeoff';
      readback(`runway ${runway}, cleared for take-off`, `cleared for take-off runway ${runway}`);
      if (aircraft.phase === 'lined-up') {
        startTakeoffRoll(state, aircraft);
      } else {
        enterPhase(state, aircraft, 'lining-up', getRunwayTiming(state.weather, aircraft.wake).lineUpSeconds);
      }
      break;
    case 'vacate':
      readback(`vacate runway ${runway}`, `vacating runway ${runway}`);
      aircraft.clearance = null;
      aircraft.canReturnToHold = true;
      aircraft.exitAlong = 0.08;
      enterPhase(state, aircraft, 'vacating', 12);
      break;
    case 'contact-ground':
      readback('contact Budapest Ground', 'Budapest Ground');
      enterPhase(state, aircraft, 'complete', 12);
      break;
    case 'contact-departure':
      readback('contact Budapest Departure', 'Budapest Departure');
      enterPhase(state, aircraft, 'complete', 12);
      break;
  }
  updateQueues(state);
  return { ok: true, reason: '' };
}

function updateQueues(state) {
  for (const strip of Object.values(RUNWAYS)) {
    for (const end of strip.ends) {
      const queues = state.aircraft
        .filter(aircraft => aircraft.runway === end && (aircraft.phase === 'holding' || aircraft.phase === 'taxi'))
        .sort((a, b) => Number(b.phase === 'holding') - Number(a.phase === 'holding') || a.phaseStarted - b.phaseStarted);
      queues.forEach((aircraft, index) => {
        aircraft.queueIndex = index;
      });
    }
  }
}

function startTakeoffRoll(state, aircraft) {
  aircraft.speed = 0;
  aircraft.distance = 0;
  enterPhase(state, aircraft, 'takeoff-roll', getRunwayTiming(state.weather, aircraft.wake).takeoffRollSeconds);
}

function releaseRunway(state, aircraft) {
  const { spacingSeconds } = getRunwayTiming(state.weather, aircraft.wake);
  state.runwayAvailable[runwayStrip(aircraft.runway).id] = state.elapsed + spacingSeconds;
}

function stepAircraft(state, aircraft, seconds) {
  const phaseTime = state.elapsed - aircraft.phaseStarted;
  const { runway } = aircraft;
  const lowVis = lowVisibility(state.weather);
  if (aircraft.phaseDuration) {
    aircraft.progress = Math.min(1, phaseTime / aircraft.phaseDuration);
  }
  const progress = aircraft.progress;

  switch (aircraft.phase) {
    case 'final': {
      aircraft.speed = Math.round(Math.max(100, aircraft.approachSpeed - windComponent(state.weather, runway)));
      aircraft.distance = Math.max(0, aircraft.distance - aircraft.speed * seconds / 3600);
      aircraft.altitude = Math.round((AIRPORT_ELEVATION + aircraft.distance * 318) / 100) * 100;
      if (aircraft.distance > FINAL_DECISION_DISTANCE) return;
      const occupant = getRunwayOccupancy(state, runway).find(other => other !== aircraft);
      if (occupant) {
        if (aircraft.clearance === 'land') state.stats.incidents++;
        goAround(state, aircraft, 'runway occupied');
      } else if (aircraft.clearance !== 'land') {
        goAround(state, aircraft, 'landing clearance not received');
      } else if (state.weather.visibility < LANDING_VISIBILITY_MINIMUM) {
        goAround(state, aircraft, 'visual reference not established');
      } else if (aircraft.distance === 0) {
        aircraft.clearance = null;
        aircraft.altitude = 0;
        enterPhase(state, aircraft, 'rollout', (aircraft.wake === 'H' ? 43 : 32) + (lowVis ? 8 : 0));
      }
      return;
    }
    case 'rollout':
      aircraft.speed = Math.round(aircraft.approachSpeed * (1 - progress) ** 2 + 12);
      if (progress === 1) {
        aircraft.exitAlong = runwayStrip(runway).lengthNm * 0.68;
        enterPhase(state, aircraft, 'vacating', lowVis ? 16 : 10);
      }
      return;
    case 'vacating':
      if (progress !== 1) return;
      releaseRunway(state, aircraft);
      aircraft.speed = 0;
      if (aircraft.canReturnToHold) {
        delete aircraft.canReturnToHold;
        aircraft.holdAcknowledged = false;
        enterPhase(state, aircraft, 'holding');
      } else {
        state.stats.arrivals++;
        enterPhase(state, aircraft, 'clear', 55);
      }
      log(state, 'pilot', `${aircraft.callsign}, runway ${runway} vacated.`, aircraft);
      return;
    case 'clear':
      if (progress === 1) enterPhase(state, aircraft, 'complete', 8);
      return;
    case 'go-around': {
      aircraft.speed = Math.min(185, Math.round(aircraft.approachSpeed + phaseTime * 2));
      aircraft.altitude = Math.min(3000, Math.round((aircraft.goAroundAltitude + phaseTime * 23) / 100) * 100);
      if (progress !== 1) return;
      if (aircraft.goArounds >= 2) {
        log(state, 'pilot', `${aircraft.callsign}, leaving the sector.`, aircraft);
        enterPhase(state, aircraft, 'complete', 12);
        return;
      }
      if (state.aircraft.some(other => other !== aircraft && other.phase === 'final' &&
        other.runway === state.activeRunways.arrival && other.distance > 2.5)) return;
      aircraft.runway = state.activeRunways.arrival;
      aircraft.distance = 5.1;
      aircraft.altitude = Math.round((AIRPORT_ELEVATION + aircraft.distance * 318) / 100) * 100;
      enterPhase(state, aircraft, 'final');
      log(state, 'pilot', `Budapest Tower, ${aircraft.callsign}, final runway ${aircraft.runway}.`, aircraft);
      return;
    }
    case 'taxi':
      aircraft.progress = Math.min(1, phaseTime / 38);
      if (aircraft.progress === 1) {
        aircraft.speed = 0;
        enterPhase(state, aircraft, 'holding');
        log(state, 'pilot', `Budapest Tower, ${aircraft.callsign}, holding short runway ${runway}, ready for departure.`, aircraft);
      }
      return;
    case 'lining-up':
      aircraft.speed = 8;
      if (progress === 1) {
        if (aircraft.clearance === 'takeoff') {
          startTakeoffRoll(state, aircraft);
        } else {
          aircraft.speed = 0;
          enterPhase(state, aircraft, 'lined-up');
        }
      }
      return;
    case 'takeoff-roll':
      aircraft.speed = Math.round(152 * progress);
      if (progress === 1) {
        aircraft.altitude = 600;
        aircraft.distance = runwayStrip(runway).lengthNm * 0.57;
        aircraft.clearance = null;
        releaseRunway(state, aircraft);
        state.stats.departures++;
        enterPhase(state, aircraft, 'climb');
      }
      return;
    case 'climb':
      aircraft.speed = Math.min(230, Math.round(152 + 1.75 * phaseTime));
      aircraft.altitude = Math.round((600 + 25 * phaseTime) / 100) * 100;
      aircraft.distance += aircraft.speed * seconds / 3600;
      if (aircraft.distance > 3.5) enterPhase(state, aircraft, 'complete', 8);
      return;
  }
}

function generateTraffic(state) {
  if (state.elapsed >= state.nextTraffic.arrival) {
    const busyFinal = state.aircraft.some(aircraft =>
      aircraft.phase === 'final' && aircraft.runway === state.activeRunways.arrival && aircraft.distance > 2.4
    );
    if (busyFinal) {
      scheduleTraffic(state, 'arrival', 10);
    } else {
      newAircraft(state, 'arrival');
      scheduleTraffic(state, 'arrival');
    }
  }
  if (state.elapsed >= state.nextTraffic.departure) {
    const queued = state.aircraft.filter(aircraft =>
      aircraft.operation === 'departure' && ['taxi', 'holding', 'lined-up'].includes(aircraft.phase)
    ).length;
    if (queued >= 5) {
      scheduleTraffic(state, 'departure', 20);
    } else {
      newAircraft(state, 'departure');
      scheduleTraffic(state, 'departure');
    }
  }
}

export function advanceSimulation(state, seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return state;
  state.partialStep += seconds;
  while (state.partialStep >= SIMULATION_STEP - 1e-9) {
    state.partialStep = Math.max(0, state.partialStep - SIMULATION_STEP);
    state.elapsed += SIMULATION_STEP;
    state.now = state.startTime + Math.round(state.elapsed * 1000);
    for (const aircraft of state.aircraft) stepAircraft(state, aircraft, SIMULATION_STEP);
    state.aircraft = state.aircraft.filter(aircraft => aircraft.phase !== 'complete' || aircraft.progress < 1);
    if (state.automaticTraffic) generateTraffic(state);
    updateQueues(state);
  }
  if (state.partialStep < 1e-9) state.partialStep = 0;
  return state;
}

// Coordinates in nautical miles, with the assigned runway threshold as the origin.
export function getAircraftPosition(aircraft) {
  const { runway, phase, progress, distance, queueIndex } = aircraft;
  const length = runwayStrip(runway).lengthNm;
  const inside = innerSide(runway);
  const heading = runwayHeading(runway);
  switch (phase) {
    case 'final':
      return { along: -distance, cross: 0, heading };
    case 'rollout':
      return { along: length * 0.68 * (1 - (1 - progress) ** 2), cross: 0, heading };
    case 'vacating':
      return { along: aircraft.exitAlong + 0.04 * progress, cross: inside * HOLDING_CROSS * progress, heading: heading + inside * 65 };
    case 'clear':
      return { along: aircraft.exitAlong + 0.04, cross: inside * HOLDING_CROSS, heading: heading + inside * 65 };
    case 'taxi':
      return {
        along: 0.08 + queueIndex * 0.1 + (1 - progress) * 0.45,
        cross: inside * (HOLDING_CROSS + queueIndex * 0.065 + (1 - progress) * 0.26),
        heading: heading - inside * 145,
      };
    case 'holding':
      return { along: 0.08 + queueIndex * 0.1, cross: inside * (HOLDING_CROSS + queueIndex * 0.065), heading: heading - inside * 65 };
    case 'lining-up':
      return { along: 0.08 * (1 - progress), cross: inside * HOLDING_CROSS * (1 - progress), heading: heading - inside * 65 * (1 - progress) };
    case 'lined-up':
      return { along: 0, cross: 0, heading };
    case 'takeoff-roll':
      return { along: length * 0.57 * progress ** 2, cross: 0, heading };
    case 'go-around': {
      const turn = Math.max(0, progress - 0.25);
      return { along: -aircraft.goAroundStart + progress * 4.15, cross: -inside * 2.2 * turn, heading: heading - inside * turn * 115 };
    }
    case 'complete':
      return aircraft.finalPosition;
    default:
      return { along: distance, cross: 0, heading };
  }
}
