import {
  FINAL_DECISION_DISTANCE, LANDING_VISIBILITY_MINIMUM, RUNWAYS,
  getClearances, getRunwayOccupancy, getRunwayTiming,
} from './sim.js';

const runwayStrips = new Map(
  Object.values(RUNWAYS).flatMap(({ id, ends }) => ends.map((end) => [end, id])),
);

function secondsToFinalDecision(aircraft) {
  return Math.max(0, aircraft.distance - FINAL_DECISION_DISTANCE) * 3600 / Math.max(100, aircraft.speed);
}

function departureFits(aircraft, arrival, timing, lineUpSeparately) {
  if (!arrival) return true;

  const { lineUpSeconds, takeoffRollSeconds, spacingSeconds, protectedFinalDistance } = timing;
  const entryTime = aircraft.phase === 'holding' ? lineUpSeconds : 0;
  const clearanceGap = lineUpSeparately ? 6 : 0;
  const secondsBeforeApproachBlocks = (arrival.distance - protectedFinalDistance) * 3600 / Math.max(100, arrival.speed);
  return secondsToFinalDecision(arrival) > entryTime + takeoffRollSeconds + spacingSeconds + clearanceGap + 5 &&
    (!lineUpSeparately || secondsBeforeApproachBlocks > entryTime + clearanceGap);
}

export function chooseClearance(state) {
  const arrivals = state.aircraft.filter(({ phase }) => phase === 'final')
    .sort((a, b) => secondsToFinalDecision(a) - secondsToFinalDecision(b));
  const departures = state.aircraft.filter(({ phase }) => phase === 'lined-up' || phase === 'holding')
    .sort((a, b) => Number(b.phase === 'lined-up') - Number(a.phase === 'lined-up') || a.phaseStarted - b.phaseStarted);
  const enabled = new Map(state.aircraft.map(({ id }) => [
    id, new Set(getClearances(state, id).filter((option) => option.enabled).map((option) => option.id)),
  ]));
  const canIssue = (aircraft, command) => enabled.get(aircraft.id).has(command);
  const decide = (aircraft, command, reason) => ({ aircraftId: aircraft.id, command, reason });
  const landingPossible = state.weather.visibility >= LANDING_VISIBILITY_MINIMUM;
  const firstArrivalOnStrip = (aircraft) => arrivals.find((arrival) =>
    runwayStrips.get(arrival.runway) === runwayStrips.get(aircraft.runway),
  );

  for (const aircraft of arrivals) {
    const time = secondsToFinalDecision(aircraft);
    if (!landingPossible && time <= 8 && canIssue(aircraft, 'go-around')) {
      return decide(aircraft, 'go-around', 'Visibility below the simulated landing minimum.');
    }
    if (landingPossible && time <= 16 && canIssue(aircraft, 'land')) {
      return decide(aircraft, 'land', 'Short final with the runway clear.');
    }
    if (time <= 4 && canIssue(aircraft, 'go-around')) {
      const occupants = getRunwayOccupancy(state, aircraft.runway);
      if (occupants.length || aircraft.clearance !== 'land') {
        return decide(aircraft, 'go-around', occupants.length
          ? 'Runway occupied on short final.' : 'Runway unavailable for landing on short final.');
      }
    }
  }

  for (const aircraft of departures) {
    const arrival = firstArrivalOnStrip(aircraft);
    const timing = getRunwayTiming(state.weather, aircraft.wake);
    if (canIssue(aircraft, 'line-up') && departureFits(aircraft, arrival, timing, true)) {
      return decide(aircraft, 'line-up', 'Runway available for the next departure.');
    }
    if (canIssue(aircraft, 'takeoff') && departureFits(aircraft, arrival, timing, false)) {
      return decide(aircraft, 'takeoff', 'Runway clear for departure with spacing available.');
    }
    if (arrival && canIssue(aircraft, 'vacate')) {
      return decide(aircraft, 'vacate', 'Clear the runway for the arrival on final.');
    }
  }

  for (const aircraft of arrivals) {
    if (landingPossible && canIssue(aircraft, 'land')) {
      return decide(aircraft, 'land', 'First on final with the runway clear.');
    }
  }

  for (const aircraft of state.aircraft) {
    if (canIssue(aircraft, 'contact-ground')) {
      return decide(aircraft, 'contact-ground', 'Arrival has vacated the runway.');
    }
    if (canIssue(aircraft, 'contact-departure')) {
      return decide(aircraft, 'contact-departure', 'Departure is established in the climb.');
    }
  }

  for (const aircraft of arrivals) {
    if (canIssue(aircraft, 'continue-approach')) {
      return decide(aircraft, 'continue-approach', 'Keep the aircraft on its approach while awaiting landing clearance.');
    }
  }

  for (const aircraft of departures) {
    if (aircraft.queueIndex === 0 && canIssue(aircraft, 'hold-short')) {
      return decide(aircraft, 'hold-short', 'Wait at the holding point for the next departure slot.');
    }
  }

  return null;
}
