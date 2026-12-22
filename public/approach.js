import { RUNWAYS } from './airport.js';
import { chooseClearance } from './ai-controller.js';
import {
  TRAFFIC_LEVELS, acceptArrival, advanceSimulation, applyClearance, createSimulation, getAircraftPosition,
} from './sim.js';

export const APPROACH_RUNWAY = '31R';
export const APPROACH_COURSE = RUNWAYS[APPROACH_RUNWAY].heading;
export const APPROACH_SEPARATION_NM = 3;
export const APPROACH_SEPARATION_FEET = 1000;
export const APPROACH_VECTOR_LIMITS = { heading: [0, 360], altitude: [2000, 12000], speed: [140, 290] };
export const APPROACH_STREAMS = [
  { id: 'east', label: 'EAST', along: -18, cross: 8, heading: 277, altitude: 5000 },
  { id: 'south', label: 'SOUTH', along: -25, cross: -5, heading: 333, altitude: 7000 },
  { id: 'southwest', label: 'SOUTHWEST', along: -11, cross: -15, heading: 28, altitude: 6000 },
];

const finalHeading = APPROACH_COURSE;
const captureRange = { near: 5, far: 17 };
const handoffRange = { near: 3.5, far: 10 };
const stepSeconds = 0.25;
const towerDecisionInterval = 3;
const activeFlightLimit = 8;
const sectorLimit = 43;
const elevation = 495;
const glideFeetPerNm = 318;
const fleet = [
  { prefix: 'WZZ', type: 'A21N', origin: 'LTN' },
  { prefix: 'THY', type: 'B739', origin: 'IST' },
  { prefix: 'KLM', type: 'E195', origin: 'AMS' },
  { prefix: 'DLH', type: 'A320', origin: 'FRA' },
  { prefix: 'RYR', type: 'B738', origin: 'STN' },
  { prefix: 'LOT', type: 'E190', origin: 'WAW' },
  { prefix: 'SWR', type: 'BCS3', origin: 'ZRH' },
  { prefix: 'QTR', type: 'B788', origin: 'DOH', wake: 'H' },
];

function random(state) {
  state.randomState = (Math.imul(state.randomState, 1664525) + 1013904223) >>> 0;
  return state.randomState / 4294967296;
}

function record(state, kind, text, aircraft = null) {
  state.log.unshift({
    id: ++state.logSequence,
    elapsed: state.elapsed,
    time: state.now,
    kind,
    aircraftId: aircraft?.id ?? null,
    callsign: aircraft?.callsign ?? null,
    text,
  });
  if (state.log.length > 150) state.log.length = 150;
}

function scheduleArrival(state, additionalSeconds) {
  const interval = TRAFFIC_LEVELS[state.traffic].interval + 35;
  state.nextArrival = state.elapsed + (additionalSeconds ?? interval * (0.85 + 0.3 * random(state)));
}

function newArrival(state, stream, plane, overrides = {}) {
  const { along, cross, heading, altitude, speed = 220 } = { ...stream, ...overrides };
  const id = `approach-${++state.flightSequence}`;
  const aircraft = {
    id,
    callsign: overrides.callsign ?? `${plane.prefix}${1000 + state.flightSequence}`,
    type: plane.type,
    wake: plane.wake ?? 'M',
    origin: plane.origin,
    destination: 'BUD',
    operation: 'arrival',
    runway: APPROACH_RUNWAY,
    stream: stream.label,
    along,
    cross,
    heading,
    altitude,
    speed,
    targetHeading: heading,
    targetAltitude: altitude,
    targetSpeed: speed,
    phase: 'vectoring',
    distance: Math.hypot(along, cross),
  };
  state.aircraft.push(aircraft);
  record(state, 'pilot', `Budapest Approach, ${aircraft.callsign}, ${stream.label} arrival, ${Math.round(altitude)} feet.`, aircraft);
  return aircraft;
}

export function createApproach(options = {}) {
  const tower = createSimulation({
    now: options.now,
    weather: options.weather,
    runwayDirection: '31',
    controller: 'ai',
    initialTraffic: false,
    automaticTraffic: false,
  });
  const state = {
    tower,
    aircraft: [],
    log: [],
    stats: { handoffs: 0, landed: 0, goArounds: 0, conflicts: 0 },
    traffic: Object.hasOwn(TRAFFIC_LEVELS, options.traffic) ? options.traffic : 'moderate',
    weather: tower.weather,
    elapsed: 0,
    startTime: tower.startTime,
    now: tower.now,
    stepRemainder: 0,
    flightSequence: 0,
    logSequence: 0,
    lastTowerLogId: 0,
    nextTowerDecision: 0,
    nextArrival: 0,
    nextStream: 0,
    approachGoArounds: 0,
    activeConflicts: new Set(),
    randomState: Number.isFinite(options.seed) ? options.seed >>> 0 : 71291,
  };
  record(state, 'system', `Budapest Approach. Arrivals runway ${APPROACH_RUNWAY}. Tower is controlled by AI.`);
  newArrival(state, APPROACH_STREAMS[0], fleet[0], {
    callsign: 'WZZ2141', along: -12, cross: 1.25, heading: 282, altitude: 3700, speed: 195,
  });
  newArrival(state, APPROACH_STREAMS[1], fleet[1], { callsign: 'THY1035', speed: 225 });
  newArrival(state, APPROACH_STREAMS[2], fleet[2], { callsign: 'KLM1375', speed: 215 });
  scheduleArrival(state);
  return state;
}

function headingDifference(a, b) {
  return ((a - b + 540) % 360) - 180;
}

function radians(degrees) {
  return degrees * Math.PI / 180;
}

function glideAltitude(distance) {
  return elevation + Math.max(0, distance) * glideFeetPerNm;
}

function interceptDistance(aircraft) {
  const offset = headingDifference(aircraft.heading, finalHeading);
  if (Math.abs(offset) > 45) return null;
  if (Math.abs(aircraft.cross) <= 0.15 && Math.abs(offset) <= 10) return -aircraft.along;
  if (Math.abs(offset) < 2) return null;

  const flightDistance = -aircraft.cross / Math.sin(radians(offset));
  if (flightDistance < 0) return null;
  return -(aircraft.along + flightDistance * Math.cos(radians(offset)));
}

function approachBlock(aircraft) {
  if (aircraft.phase === 'intercepting') return 'Approach clearance issued. Waiting to intercept final.';
  if (aircraft.phase === 'established') return 'Established on the runway centreline.';
  if (Math.abs(headingDifference(aircraft.targetHeading, aircraft.heading)) > 1) {
    return 'Wait for the aircraft to turn onto its assigned heading.';
  }
  const intercept = interceptDistance(aircraft);
  if (intercept === null) return 'Turn toward the runway centreline at an angle of 45° or less.';
  if (intercept < captureRange.near || intercept > captureRange.far) {
    return `Vector to intercept final between ${captureRange.near} and ${captureRange.far} NM.`;
  }
  if (aircraft.altitude > glideAltitude(intercept) + 1500) return 'Descend before joining final.';
  return '';
}

function secondsToThreshold(distance, speed) {
  return distance * 3600 / Math.max(100, speed);
}

function handoffBlock(state, aircraft) {
  if (aircraft.phase !== 'established') return 'Wait for the aircraft to establish on final.';
  if (aircraft.distance > handoffRange.far) return `Handoff opens within ${handoffRange.far} NM of the threshold.`;
  if (aircraft.distance < handoffRange.near) return 'The aircraft is too close to the runway for a handoff.';
  if (aircraft.speed > 210) return 'Reduce speed to 210 kt or less before handoff.';
  if (Math.abs(aircraft.altitude - glideAltitude(aircraft.distance)) > 900) return 'Wait for the aircraft to settle on the descent path.';

  const aircraftAhead = state.aircraft.find((other) =>
    other !== aircraft && other.phase === 'established' && other.distance < aircraft.distance,
  );
  if (aircraftAhead) return `${aircraftAhead.callsign} is ahead on final. Hand it off first.`;

  const lowVisibility = state.weather.visibility < 1500 || (state.weather.ceiling !== null && state.weather.ceiling < 300);
  const ownETA = secondsToThreshold(aircraft.distance, aircraft.speed);
  const traffic = state.tower.aircraft.find((other) => {
    if (other.phase !== 'final') return false;
    const minDistance = lowVisibility || other.wake === 'H' ? 5 : 4;
    const minTime = lowVisibility || other.wake === 'H' ? 95 : 75;
    return Math.abs(other.distance - aircraft.distance) < minDistance ||
      Math.abs(secondsToThreshold(other.distance, other.speed) - ownETA) < minTime;
  });
  return traffic ? `Increase spacing from ${traffic.callsign} on final.` : '';
}

function option(id, label, reason = '') {
  return { id, label, enabled: !reason, reason };
}

export function getApproachClearances(state, id) {
  const aircraft = state.aircraft.find((candidate) => candidate.id === id);
  if (!aircraft) return [];
  return [
    option('heading', 'Heading'),
    option('altitude', 'Altitude', aircraft.phase === 'established' ? 'The aircraft is following the glide path.' : ''),
    option('speed', 'Speed'),
    option('approach', `Cleared approach ${APPROACH_RUNWAY}`, approachBlock(aircraft)),
    option('handoff', 'Contact Tower', handoffBlock(state, aircraft)),
  ];
}

function transmit(state, aircraft, command, readback = command) {
  record(state, 'approach', `${aircraft.callsign}, ${command}.`, aircraft);
  record(state, 'pilot', `${readback}, ${aircraft.callsign}.`, aircraft);
}

function normalizeHeading(value) {
  return (value + 360) % 360;
}

function headingText(value) {
  return String(value || 360).padStart(3, '0');
}

export function applyApproachClearance(state, id, command, value) {
  const aircraft = state.aircraft.find((candidate) => candidate.id === id);
  const choice = aircraft && getApproachClearances(state, id).find(({ id }) => id === command);
  if (!choice?.enabled) return { ok: false, reason: choice?.reason || 'Select an arrival under Approach control.' };

  let setting;
  if (Object.hasOwn(APPROACH_VECTOR_LIMITS, command)) {
    const [min, max] = APPROACH_VECTOR_LIMITS[command];
    setting = typeof value === 'string' && value.trim() ? Number(value) : value;
    if (!Number.isInteger(setting) || setting < min || setting > max) {
      return { ok: false, reason: `Enter a whole number from ${min} to ${max}.` };
    }
  }

  switch (command) {
    case 'heading':
      aircraft.targetHeading = normalizeHeading(setting);
      aircraft.phase = 'vectoring';
      transmit(state, aircraft, `fly heading ${headingText(aircraft.targetHeading)}`, `heading ${headingText(aircraft.targetHeading)}`);
      break;
    case 'altitude':
      transmit(state, aircraft, `${setting < aircraft.altitude ? 'descend' : 'climb'} to ${setting} feet`, `${setting} feet`);
      aircraft.targetAltitude = setting;
      break;
    case 'speed':
      transmit(state, aircraft, `maintain ${setting} knots`, `${setting} knots`);
      aircraft.targetSpeed = setting;
      break;
    case 'approach':
      aircraft.phase = 'intercepting';
      aircraft.targetHeading = aircraft.heading;
      transmit(state, aircraft, `cleared ILS approach runway ${APPROACH_RUNWAY}`);
      break;
    case 'handoff': {
      const transfer = acceptArrival(state.tower, aircraft);
      if (!transfer) return { ok: false, reason: 'Tower could not accept this flight.' };
      transmit(state, aircraft, 'contact Budapest Tower', 'Budapest Tower');
      state.stats.handoffs++;
      state.aircraft = state.aircraft.filter((candidate) => candidate !== aircraft);
      copyTowerLog(state);
      break;
    }
  }
  return { ok: true, reason: '' };
}

function moveToward(current, target, step) {
  const distance = target - current;
  return Math.abs(distance) <= step ? target : current + Math.sign(distance) * step;
}

function captureFinal(state, aircraft, along) {
  aircraft.phase = 'established';
  aircraft.along = along;
  aircraft.cross = 0;
  aircraft.heading = finalHeading;
  aircraft.targetHeading = finalHeading;
  record(state, 'pilot', `Established runway ${APPROACH_RUNWAY}, ${aircraft.callsign}.`, aircraft);
}

function stepAircraft(state, aircraft) {
  const oldCross = aircraft.cross;
  const oldAlong = aircraft.along;
  const turn = headingDifference(aircraft.targetHeading, aircraft.heading);
  aircraft.heading = normalizeHeading(aircraft.heading + moveToward(0, turn, 2.5 * stepSeconds));
  aircraft.speed = moveToward(aircraft.speed, aircraft.targetSpeed, 1.8 * stepSeconds);
  const movement = aircraft.speed * stepSeconds / 3600;
  const course = radians(headingDifference(aircraft.heading, finalHeading));
  aircraft.along += movement * Math.cos(course);
  aircraft.cross += movement * Math.sin(course);

  if (aircraft.phase === 'intercepting' && (oldCross * aircraft.cross <= 0 ||
      (Math.abs(aircraft.cross) <= 0.15 && Math.abs(headingDifference(aircraft.heading, finalHeading)) <= 10))) {
    const throughCentreline = oldCross * aircraft.cross <= 0 && oldCross !== aircraft.cross;
    const portion = throughCentreline ? oldCross / (oldCross - aircraft.cross) : 1;
    captureFinal(state, aircraft, oldAlong + portion * (aircraft.along - oldAlong));
  }
  aircraft.distance = Math.hypot(aircraft.along, aircraft.cross);
  if (aircraft.phase === 'established') {
    aircraft.targetAltitude = Math.min(aircraft.altitude, glideAltitude(aircraft.distance));
    if (aircraft.distance < handoffRange.near) {
      aircraft.phase = 'vectoring';
      aircraft.targetAltitude = 5000;
      aircraft.targetSpeed = Math.max(190, aircraft.targetSpeed);
      state.approachGoArounds++;
      record(state, 'warning', `${aircraft.callsign} going around. Tower handoff was not completed.`, aircraft);
    }
  }
  aircraft.altitude = moveToward(aircraft.altitude, aircraft.targetAltitude, 29 * stepSeconds);
}

function towerId(id) {
  return id === null ? null : `tower-${id}`;
}

function copyTowerLog(state) {
  const fresh = [];
  for (const entry of state.tower.log) {
    if (entry.id <= state.lastTowerLogId) break;
    fresh.push(entry);
  }
  for (const entry of fresh.reverse()) {
    state.log.unshift({ ...entry, id: ++state.logSequence, aircraftId: towerId(entry.aircraftId) });
  }
  state.lastTowerLogId = state.tower.log[0]?.id ?? state.lastTowerLogId;
  if (state.log.length > 150) state.log.length = 150;
}

function runTower(state) {
  if (state.elapsed < state.nextTowerDecision) return;
  state.nextTowerDecision = state.elapsed + towerDecisionInterval;
  const choice = chooseClearance(state.tower);
  if (choice) applyClearance(state.tower, choice.aircraftId, choice.command, { controller: 'ai', reason: choice.reason });
}

export function getApproachTracks(state) {
  const towerTracks = state.tower.aircraft.filter(({ phase }) => phase !== 'complete').map((aircraft) => ({
    ...aircraft,
    ...getAircraftPosition(aircraft),
    id: towerId(aircraft.id),
    stream: 'TOWER',
    targetHeading: null,
    targetAltitude: null,
    targetSpeed: null,
    phase: 'tower',
    towerPhase: aircraft.phase,
  }));
  return [...state.aircraft, ...towerTracks];
}

function countConflicts(state) {
  const airborne = getApproachTracks(state).filter((aircraft) => aircraft.altitude > elevation + 200);
  const active = new Set();
  for (let first = 0; first < airborne.length; first++) {
    for (let second = first + 1; second < airborne.length; second++) {
      const a = airborne[first];
      const b = airborne[second];
      if (a.phase === 'tower' && b.phase === 'tower') continue;
      if (Math.abs(a.altitude - b.altitude) >= APPROACH_SEPARATION_FEET ||
          Math.hypot(a.along - b.along, a.cross - b.cross) >= APPROACH_SEPARATION_NM) continue;
      const key = [a.id, b.id].sort().join('/');
      active.add(key);
      if (state.activeConflicts.has(key)) continue;
      state.stats.conflicts++;
      record(state, 'warning', `Loss of simulated separation between ${a.callsign} and ${b.callsign}.`, a);
    }
  }
  state.activeConflicts = active;
}

function addInboundTraffic(state) {
  if (state.elapsed < state.nextArrival) return;
  if (state.aircraft.length >= activeFlightLimit) {
    scheduleArrival(state, 20);
    return;
  }
  const stream = APPROACH_STREAMS[state.nextStream];
  state.nextStream = (state.nextStream + 1) % APPROACH_STREAMS.length;
  const occupied = state.aircraft.some((aircraft) =>
    Math.hypot(aircraft.along - stream.along, aircraft.cross - stream.cross) < 5,
  );
  if (occupied) {
    scheduleArrival(state, 18);
    return;
  }
  newArrival(state, stream, fleet[Math.floor(random(state) * fleet.length)], { speed: 205 + Math.floor(random(state) * 28) });
  scheduleArrival(state);
}

export function advanceApproach(state, seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return state;
  state.stepRemainder += seconds;
  while (state.stepRemainder >= stepSeconds - 1e-9) {
    state.stepRemainder = Math.max(0, state.stepRemainder - stepSeconds);
    state.elapsed += stepSeconds;
    state.now = state.startTime + Math.round(state.elapsed * 1000);
    state.tower.startTime = state.startTime;
    for (const aircraft of state.aircraft) stepAircraft(state, aircraft);
    state.aircraft = state.aircraft.filter((aircraft) => {
      if (aircraft.distance <= sectorLimit) return true;
      record(state, 'system', `${aircraft.callsign} left the approach sector.`, aircraft);
      return false;
    });
    advanceSimulation(state.tower, stepSeconds);
    runTower(state);
    copyTowerLog(state);
    state.stats.landed = state.tower.stats.arrivals;
    state.stats.goArounds = state.approachGoArounds + state.tower.stats.goArounds;
    countConflicts(state);
    addInboundTraffic(state);
  }
  return state;
}
