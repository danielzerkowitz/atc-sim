import { APPROACH_RUNWAY, APPROACH_STREAMS } from './approach.js';
import { PIXELS_PER_NM, RUNWAYS, toAirportPoint } from './airport.js';

export const APPROACH_VIEW_BOX = '0 0 960 640';
export const APPROACH_PIXELS_PER_NM = 17;
export const APPROACH_THRESHOLD = { x: 425, y: 267 };

const runway = RUNWAYS[APPROACH_RUNWAY];
const radians = runway.heading * Math.PI / 180;
const east = Math.sin(radians);
const north = Math.cos(radians);

export function approachPoint({ along, cross }) {
  return {
    x: APPROACH_THRESHOLD.x + (along * east + cross * north) * APPROACH_PIXELS_PER_NM,
    y: APPROACH_THRESHOLD.y - (along * north - cross * east) * APPROACH_PIXELS_PER_NM,
  };
}

function coordinates({ x, y }) {
  return `${x.toFixed(2)} ${y.toFixed(2)}`;
}

function localPoint(latitude, longitude) {
  const { x, y } = toAirportPoint(latitude, longitude);
  const scale = APPROACH_PIXELS_PER_NM / PIXELS_PER_NM;
  return {
    x: APPROACH_THRESHOLD.x + (x - runway.threshold.x) * scale,
    y: APPROACH_THRESHOLD.y + (y - runway.threshold.y) * scale,
  };
}

// Approximate settlement centers for orientation on the simulated radar scope.
const places = [
  ['SZENTENDRE', 47.668, 19.076],
  ['BUDAPEST', 47.5, 19.047],
  ['ÉRD', 47.378, 18.920],
  ['GÖDÖLLŐ', 47.596, 19.347],
  ['RÁCKEVE', 47.16, 18.943],
  ['DABAS', 47.185, 19.316],
  ['MONOR', 47.348, 19.445],
  ['CEGLÉD', 47.173, 19.798],
  ['JÁSZBERÉNY', 47.501, 19.914],
];

const placeMarks = places.map(([label, latitude, longitude]) => {
  const { x, y } = localPoint(latitude, longitude);
  return `<circle cx="${x}" cy="${y}" r="1.7" fill="currentColor"/>
    <text x="${x + 7}" y="${y - 4}" fill="currentColor">${label}</text>`;
}).join('');

const rings = [5, 10, 15, 20].map((distance) => {
  const radius = distance * APPROACH_PIXELS_PER_NM;
  const { x, y } = APPROACH_THRESHOLD;
  return `<circle cx="${x}" cy="${y}" r="${radius}" fill="none" stroke="#436461" stroke-width=".8"/>
    <text x="${x + radius + 5}" y="${y - 5}" fill="#769491">${distance} NM</text>`;
}).join('');

const finalMarkers = [5, 10, 15, 20].map((distance) => {
  const along = -distance;
  const { x, y } = approachPoint({ along, cross: .55 });
  return `<path d="M${coordinates(approachPoint({ along, cross: -.24 }))}L${coordinates(approachPoint({ along, cross: .24 }))}"/>
    <text x="${x}" y="${y - 3}" fill="#99b8b2" stroke="none">${distance}</text>`;
}).join('');

const streamMarks = APPROACH_STREAMS.map((stream) => {
  const { x, y } = approachPoint(stream);
  const course = stream.heading * Math.PI / 180;
  const dx = Math.sin(course);
  const dy = -Math.cos(course);
  return `<path d="M${x - dx * 54} ${y - dy * 54}L${x + dx * 28} ${y + dy * 28}" stroke-dasharray="3 4" opacity=".55"/>
    <path d="M${x} ${y - 6}l6 6 -6 6 -6 -6Z" fill="#132320"/>
    <text x="${x}" y="${y - 16}" text-anchor="middle" stroke="none" fill="#99c3b9">${stream.label} ENTRY</text>`;
}).join('');

const threshold = coordinates(APPROACH_THRESHOLD);
const finalEnd = coordinates(approachPoint({ along: -24, cross: 0 }));
const runwayEnd = coordinates(approachPoint({ along: 2, cross: 0 }));
const river = 'M335 -84 C316 -41 298 -24 288 16S273 61 268 96 266 148 259 187 244 236 238 268 229 304 208 319 187 335 184 368 195 411 184 442 169 485 180 518 184 559 164 591 137 642 147 690 151 736 131 769';
const riverBranch = 'M236 272 C223 297 218 326 212 351S217 402 205 439 192 481 193 511';

export const approachMarkup = `
  <defs>
    <radialGradient id="approach-tone" gradientUnits="userSpaceOnUse" cx="487" cy="342" r="645">
      <stop offset="0" stop-color="#152425"/>
      <stop offset="1" stop-color="#0c1415"/>
    </radialGradient>
    <pattern id="approach-grid" width="85" height="85" patternUnits="userSpaceOnUse" x="0" y="12">
      <path d="M85 0H0V85" fill="none" stroke="#30494a" stroke-width=".7"/>
      <path d="M13 0v3M27 0v3M41 0v3M55 0v3M70 0v3M0 13h3M0 27h3M0 41h3M0 55h3M0 70h3" fill="none" stroke="#30494a" stroke-width=".5"/>
    </pattern>
  </defs>
  <g aria-hidden="true" pointer-events="none" font-family="ui-monospace, monospace">
    <rect x="-1440" y="-960" width="3840" height="2560" fill="url(#approach-tone)"/>
    <rect x="-1440" y="-960" width="3840" height="2560" fill="url(#approach-grid)" opacity=".46"/>

    <g fill="#1c2c2d" stroke="#344b48" stroke-width=".75" opacity=".49">
      <path d="M0 2 65 15 108 4 136 29 123 61 158 93 141 130 111 164 69 151 45 169 0 158"/>
      <path d="M42 216 85 186 123 194 155 167 181 179 226 157 238 179 225 201 238 236 219 263 183 261 152 288 123 279 102 303 68 281 32 293 12 258Z"/>
      <path d="M282 154 309 140 332 156 382 155 394 176 427 186 416 216 389 238 360 224 347 246 304 233 281 250 259 236 269 209 260 182Z"/>
      <path d="M478 26 522 15 563 50 595 53 600 81 625 111 599 133 557 116 522 126 497 106 461 91 455 55Z"/>
      <path d="M688 88 729 75 766 89 794 75 830 88 821 119 851 135 832 172 785 164 761 181 742 153 704 166 680 132Z"/>
      <path d="M849 321 884 300 909 318 961 311 960 394 930 379 904 394 882 373 844 379 821 346Z"/>
      <path d="M77 425 111 415 131 438 118 461 146 481 124 519 94 511 72 544 43 518 11 521 0 479 31 463 42 435Z"/>
      <path d="M318 489 354 464 387 478 413 458 441 485 420 508 433 536 386 554 359 525 331 537 308 513Z"/>
      <path d="M539 536 581 556 619 547 653 587 645 615 674 642 588 647 566 621 537 617 520 580Z"/>
    </g>
    <g fill="none" stroke="#375254" stroke-width=".8" opacity=".48">
      <path d="M96 0 115 56 148 102 187 132 239 174 288 207 331 223 371 252 412 266 462 297 504 322 559 350 616 389 658 411 696 450 739 463 798 482 858 515 960 544"/>
      <path d="M722 0 683 48 630 73 587 88 552 112 497 139 443 150 390 163 340 187 288 207 282 244 295 281 328 330 365 359 418 401 478 438 527 498 571 540 630 576 684 640"/>
      <path d="M0 347 65 331 125 329 171 311 223 306 264 335 328 330 381 313 436 299 483 273 554 268 636 242 709 230 782 223 861 205 960 207"/>
      <path d="M0 204 79 218 141 216 187 228 240 237 290 225 331 204 374 182 443 174 513 188 561 168 626 171 681 155 749 166 822 152 894 172 960 160"/>
    </g>

    <g fill="none" stroke-linecap="round">
      <path d="${river}" stroke="#37595a" stroke-width="5.1" opacity=".47"/>
      <path d="${river}" stroke="#214044" stroke-width="3.4" opacity=".86"/>
      <path d="${riverBranch}" stroke="#305154" stroke-width="1.4" opacity=".72"/>
    </g>
    <g color="#64837e" font-size="8.5" letter-spacing="1.15" opacity=".84">${placeMarks}</g>

    <g font-size="9" letter-spacing=".7" opacity=".79">${rings}</g>
    <g stroke="#6a9c92" stroke-width="1" font-size="9" letter-spacing=".6"
       paint-order="stroke" stroke-linecap="round">
      <path d="M${threshold}L${finalEnd}" stroke-dasharray="6 6" opacity=".78"/>
      ${finalMarkers}
    </g>
    <g fill="none" stroke="#8ab5a8" stroke-width="1.1" font-size="10" letter-spacing="1.15">${streamMarks}</g>

    <path d="M${threshold}L${runwayEnd}" stroke="#2d4646" stroke-width="10" stroke-linecap="round"/>
    <path d="M${threshold}L${runwayEnd}" stroke="#8aa9a5" stroke-width="4.2" stroke-linecap="square"/>
    <path d="M${threshold}L${runwayEnd}" stroke="#203b3a" stroke-width=".8" stroke-dasharray="3 3"/>
    <text x="${APPROACH_THRESHOLD.x - 12}" y="${APPROACH_THRESHOLD.y + 16}" text-anchor="end"
          fill="#b2cec6" stroke="#132322" stroke-width="2.5" paint-order="stroke"
          font-size="11" font-weight="600" letter-spacing=".7">BUD 31R</text>
  </g>
`;
