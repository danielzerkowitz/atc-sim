import { createSimulation } from './sim.js';

export const TUTORIAL_TOTAL_STEPS = 5;

export function createTutorialSimulation(now = Date.now()) {
  return createSimulation({
    now,
    mode: 'manual',
    traffic: 'light',
    weather: 'clear',
    runwayDirection: '31',
    automaticTraffic: false,
    initialArrivalDistance: 1.15,
  });
}

export function createTutorial(simulation) {
  function initialFlight(operation) {
    const { id, callsign, runway } = simulation.aircraft.find((aircraft) => aircraft.operation === operation);
    return { id, callsign, runway };
  }

  return {
    arrival: initialFlight('arrival'),
    departure: initialFlight('departure'),
    lineUpIssued: false,
    takeoffIssued: false,
  };
}

// Landing progress is observable in the engine. Record the line-up separately
// because Tower can also clear a holding departure directly for take-off.
export function recordTutorialClearance(tutorial, aircraftId, command) {
  if (aircraftId !== tutorial.departure.id) return;
  if (command === 'line-up') tutorial.lineUpIssued = true;
  if (command === 'vacate') tutorial.lineUpIssued = false;
  if (command === 'takeoff') tutorial.takeoffIssued = true;
}

function prompt(id, step, title, body, { aircraftId = null, command = null, status = 'action' } = {}) {
  return { id, step, title, body, aircraftId, command, status, running: status === 'waiting' };
}

export function getTutorialGuide(tutorial, simulation, selectedId) {
  const { arrival, departure, lineUpIssued, takeoffIssued } = tutorial;
  const inbound = simulation.aircraft.find(({ id }) => id === arrival.id);
  const outbound = simulation.aircraft.find(({ id }) => id === departure.id);
  const landed = simulation.stats.arrivals > 0;
  const departed = simulation.stats.departures > 0;

  if (takeoffIssued && !lineUpIssued) {
    return prompt('retry', 4, 'Try the departure again',
      'Restart the tutorial to practise lining up separately before issuing take-off clearance.', { status: 'retry' });
  }
  if (landed && departed && takeoffIssued) {
    return prompt('complete', TUTORIAL_TOTAL_STEPS, 'Tutorial complete',
      `${arrival.callsign} landed and vacated ${arrival.runway}. ${departure.callsign} departed ${departure.runway}.`,
      { status: 'complete' });
  }
  if (!landed && (!inbound || inbound.phase === 'complete' || inbound.goArounds >= 2)) {
    return prompt('retry', 2, 'Try the arrival again',
      'The arrival is leaving the sector. Restart the tutorial for a fresh approach.', { status: 'retry' });
  }
  if (!departed && !outbound) {
    return prompt('retry', 4, 'Try the departure again',
      'The departure has left the exercise. Restart the tutorial to try again.', { status: 'retry' });
  }
  if (inbound?.phase === 'go-around') {
    return prompt('wait-for-final', 2, 'Wait for the arrival to rejoin',
      `${arrival.callsign} is going around. Watch the radio log for its next call on final.`,
      { aircraftId: arrival.id, status: 'waiting' });
  }

  const landingUnderway = landed || inbound?.clearance === 'land' ||
    inbound?.phase === 'rollout' || inbound?.phase === 'vacating';
  if (!landingUnderway) {
    if (selectedId !== arrival.id) {
      return prompt('select-arrival', 1, 'Select the arrival',
        `Select ${arrival.callsign} on the scope or in Flight strips. It is established on final for ${arrival.runway}.`,
        { aircraftId: arrival.id });
    }
    return prompt('clear-landing', 2, 'Clear the arrival to land',
      `Check ${arrival.runway} in Runway status, then choose Cleared to land. The pilot reads it back in the radio log.`,
      { aircraftId: arrival.id, command: 'land' });
  }

  if (takeoffIssued) {
    return prompt('watch-movements', TUTORIAL_TOTAL_STEPS, 'Watch both movements',
      'Watch for the arrival to report runway vacated and the departure to begin its climb.', { status: 'waiting' });
  }
  if (outbound?.phase === 'lining-up') {
    return prompt('wait-for-lineup', 4, 'Wait for line-up',
      `${departure.callsign} is entering ${departure.runway}. Wait until its strip shows Lined up.`,
      { aircraftId: departure.id, status: 'waiting' });
  }
  if (outbound?.phase === 'vacating') {
    return prompt('wait-for-hold', 4, 'Wait for the holding point',
      `${departure.callsign} is vacating ${departure.runway}. Watch for its report that it is holding short.`,
      { aircraftId: departure.id, status: 'waiting' });
  }
  if (selectedId !== departure.id) {
    if (outbound?.phase === 'lined-up') {
      return prompt('select-lined-up-departure', TUTORIAL_TOTAL_STEPS, 'Select the departure',
        `Select ${departure.callsign} again. It is lined up on ${departure.runway}.`, { aircraftId: departure.id });
    }
    return prompt('select-departure', 3, 'Select the departure',
      `Select ${departure.callsign}. It is holding short of ${departure.runway}.`, { aircraftId: departure.id });
  }
  if (outbound?.phase === 'lined-up') {
    return prompt('clear-takeoff', TUTORIAL_TOTAL_STEPS, 'Clear the departure for take-off',
      `${departure.callsign} is lined up on ${departure.runway}. Choose Cleared for take-off.`,
      { aircraftId: departure.id, command: 'takeoff' });
  }
  return prompt('line-up', 4, 'Line up the departure',
    `Choose Line up and wait. ${departure.callsign} will enter ${departure.runway} and hold in position.`,
    { aircraftId: departure.id, command: 'line-up' });
}
