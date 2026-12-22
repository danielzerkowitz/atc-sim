export const AIRPORT_VIEW_BOX = "0 0 960 640";
export const PIXELS_PER_NM = 60;

// Coordinates from HungaroControl AIP LHBP AD 2.2 and 2.12.
const referenceLatitude = 47 + 26 / 60 + 22 / 3600;
const referenceLongitude = 19 + 15 / 60 + 43 / 3600;
const radiansPerDegree = Math.PI / 180;
const referenceRadians = referenceLatitude * radiansPerDegree;
const earthRadiusMetres = 6_378_137;
const eccentricitySquared = .0066943799901413165;
const curvature = 1 - eccentricitySquared * Math.sin(referenceRadians) ** 2;
const longitudeScale = earthRadiusMetres * Math.cos(referenceRadians) / Math.sqrt(curvature);
const latitudeScale = earthRadiusMetres * (1 - eccentricitySquared) / curvature ** 1.5;
const pixelsPerMetre = PIXELS_PER_NM / 1852;

export function toAirportPoint(latitude, longitude) {
  return {
    x: 480 + (longitude - referenceLongitude) * radiansPerDegree * longitudeScale * pixelsPerMetre,
    y: 320 - (latitude - referenceLatitude) * radiansPerDegree * latitudeScale * pixelsPerMetre,
  };
}

const thresholds = {
  "13R": toAirportPoint(47 + 26 / 60 + 55.34 / 3600, 19 + 13 / 60 + 14.73 / 3600),
  "31L": toAirportPoint(47 + 25 / 60 + 49.71 / 3600, 19 + 15 / 60 + 0.89 / 3600),
  "13L": toAirportPoint(47 + 26 / 60 + 43.52 / 3600, 19 + 15 / 60 + 27.18 / 3600),
  "31R": toAirportPoint(47 + 25 / 60 + 22.62 / 3600, 19 + 17 / 60 + 37.88 / 3600),
};

export const RUNWAYS = {
  "13R": { threshold: thresholds["13R"], opposite: thresholds["31L"], heading: 132.5 },
  "31L": { threshold: thresholds["31L"], opposite: thresholds["13R"], heading: 312.5 },
  "13L": { threshold: thresholds["13L"], opposite: thresholds["31R"], heading: 132.5 },
  "31R": { threshold: thresholds["31R"], opposite: thresholds["13L"], heading: 312.5 },
};

function runwayFrame(designator) {
  const { threshold, opposite } = RUNWAYS[designator];
  const dx = opposite.x - threshold.x;
  const dy = opposite.y - threshold.y;
  const angle = Math.atan2(dy, dx) * 180 / Math.PI;
  return {
    transform: `translate(${threshold.x} ${threshold.y}) rotate(${angle})`,
    length: Math.hypot(dx, dy),
  };
}

function approach(designator) {
  const { transform } = runwayFrame(designator);
  const ticks = Array.from({ length: 7 }, (_, index) => {
    const distance = (index + 1) * PIXELS_PER_NM;
    const halfWidth = index % 2 === 0 ? 3 : 5;
    return `<path d="M${-distance} ${-halfWidth}v${2 * halfWidth}"/>`;
  }).join("");

  return `<g transform="${transform}">
    <path d="M-460 -13 0 -3 0 3 -460 13Z" fill="#6d9d97" opacity=".045" stroke="none"/>
    <path d="M-460 0H0" stroke-dasharray="4 6"/>
    ${ticks}
  </g>`;
}

function runwayStrip(designator, innerSide, exits) {
  const { transform, length } = runwayFrame(designator);
  const taxiwayY = innerSide * 11;
  const taxiway = `M4 0Q0 ${taxiwayY} 9 ${taxiwayY}H${length - 9}Q${length} ${taxiwayY} ${length - 4} 0`;
  const exitPaths = exits.map((portion) => {
    const x = length * portion;
    return `M${x} 0Q${x + 2} ${taxiwayY * .78} ${x + 10} ${taxiwayY}`;
  }).join(" ");

  return `<g transform="${transform}">
    <rect x="-7" y="-7" width="${length + 14}" height="14" rx="4" fill="#203132"/>
    <path d="${taxiway} ${exitPaths}" fill="none" stroke="#3d575a" stroke-width="4" stroke-linecap="round"/>
    <path d="${taxiway} ${exitPaths}" fill="none" stroke="#243738" stroke-width="2.4" stroke-linecap="round"/>
    <path d="M5 ${innerSide * 6}h4 M${length - 9} ${innerSide * 6}h4" stroke="#977f51" stroke-width=".8"/>
    <rect y="-2.6" width="${length}" height="5.2" fill="#495d60" stroke="#789497" stroke-width=".8"/>
    <path d="M5 0H${length - 5}" stroke="#a1b9b8" stroke-width=".7" stroke-dasharray="3 3"/>
    <path d="M2 -1.6v3.2 M${length - 2} -1.6v3.2" stroke="#a1b9b8" stroke-width="1.1"/>
  </g>`;
}

// The airfield footprint, aprons, taxiways and surrounding geography are schematic.
// Only the runway thresholds are plotted from published coordinates.
export const airportMarkup = `
  <defs>
    <radialGradient id="scope-tone" gradientUnits="userSpaceOnUse" cx="480" cy="314" r="630">
      <stop offset="0" stop-color="#152123"/>
      <stop offset="1" stop-color="#0c1415"/>
    </radialGradient>
    <radialGradient id="terrain-fade">
      <stop offset=".74" stop-color="white"/>
      <stop offset="1" stop-color="black"/>
    </radialGradient>
    <mask id="terrain-bounds" maskUnits="userSpaceOnUse" x="0" y="0" width="960" height="640">
      <rect width="960" height="640" fill="url(#terrain-fade)"/>
    </mask>
    <pattern id="scope-grid" width="30" height="30" patternUnits="userSpaceOnUse" y="20">
      <path d="M30 0H0V30" fill="none" stroke="#345053" stroke-width=".65"/>
    </pattern>
    <pattern id="scope-field-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(32)">
      <path d="M0 0V6" fill="none" stroke="#395354" stroke-width=".65"/>
    </pattern>
  </defs>
  <g aria-hidden="true" pointer-events="none">
    <rect x="-1440" y="-960" width="3840" height="2560" fill="url(#scope-tone)"/>

    <!-- Outline of populated areas, woodland and agricultural blocks. -->
    <g mask="url(#terrain-bounds)">
    <g fill="#203233" fill-opacity=".29" stroke="#2a3f40" stroke-width=".8">
      <path d="M0 0H345L330 22 298 34 289 61 256 73 270 93 258 115 205 125 183 150 138 150 123 172 83 180 53 160 0 154Z"/>
      <path d="M0 237 56 216 85 221 103 243 143 257 200 257 230 280 264 281 274 302 253 326 207 332 163 309 124 317 98 296 51 300 0 287Z"/>
      <path d="M244 130 282 122 313 139 332 132 368 148 397 150 411 172 390 199 361 195 348 221 322 232 295 220 268 230 239 202 225 175Z"/>
      <path d="M337 192 357 185 373 198 411 198 440 213 450 236 432 247 416 243 390 258 356 247 347 232 322 224Z"/>
      <path d="M589 124 634 117 653 133 692 133 713 160 709 192 675 207 655 196 630 208 594 198 576 163Z"/>
      <path d="M719 177 759 165 792 180 833 181 848 203 833 231 799 243 778 232 740 244 713 220Z"/>
      <path d="M607 274 632 269 663 283 687 308 681 330 658 338 636 327 608 324 593 302Z"/>
      <path d="M678 281 718 266 747 282 762 309 751 328 717 332 694 322Z"/>
      <path d="M55 438 110 429 148 403 188 416 204 441 179 466 149 460 124 486 82 489 52 467Z"/>
      <path d="M416 417 451 395 490 406 506 421 542 426 560 461 540 481 518 476 496 502 460 498 430 469 395 464Z"/>
      <path d="M674 477 707 458 725 468 761 460 790 491 785 516 748 528 722 524 692 544 668 531 652 504Z"/>
      <path d="M184 569 210 530 240 525 269 535 282 570 262 596 267 621 236 640H150L149 606Z"/>
      <path d="M796 563 846 539 889 549 928 540 960 557V640H842L827 613 797 599Z"/>
    </g>
    <g fill="url(#scope-field-hatch)" opacity=".4">
      <path d="M0 0H345L330 22 298 34 289 61 256 73 270 93 258 115 205 125 183 150 138 150 123 172 83 180 53 160 0 154Z"/>
      <path d="M0 237 56 216 85 221 103 243 143 257 200 257 230 280 264 281 274 302 253 326 207 332 163 309 124 317 98 296 51 300 0 287Z"/>
      <path d="M607 274 632 269 663 283 687 308 681 330 658 338 636 327 608 324 593 302Z"/>
      <path d="M416 417 451 395 490 406 506 421 542 426 560 461 540 481 518 476 496 502 460 498 430 469 395 464Z"/>
    </g>
    <g fill="none" stroke="#2a3d3f" stroke-width=".9" opacity=".74">
      <path d="M0 99 108 111 164 129 222 165 283 180 335 211 357 244 406 271 437 291"/>
      <path d="M0 170 57 174 99 194 147 188 210 210 255 220 312 258 331 302 370 327 417 350 448 372 489 397 528 416 572 451 622 485 668 509 712 541 746 577 818 640"/>
      <path d="M0 364 75 342 128 352 199 379 235 391 286 420 340 426 376 447 420 459 461 456 494 449 519 462 560 483 592 508 647 524 708 558 748 586 810 607 861 640"/>
      <path d="M581 0 564 55 536 116 530 169 516 184 518 223 514 249 537 271 575 289 602 310 639 306 678 310 712 299 752 303 791 326 847 332 896 346 960 344"/>
      <path d="M705 0 683 56 683 96 654 126 643 174 633 220 639 258 638 306 617 344 605 391 614 425 642 462 668 509 665 553 678 582 666 640"/>
      <path d="M960 107 897 132 854 154 824 186 777 205 754 241 713 267 712 299 738 337 742 374 721 404 726 437 749 479 762 514 776 538 812 564 866 587 918 597 960 626"/>
      <path d="M0 512 61 503 111 472 144 457 186 429 235 391 M235 391 269 362 291 341 331 302 M99 194 108 111 115 67 96 0 M625 484 581 509 545 523 523 557 471 595 463 640 M703 558 681 575 646 599 630 640"/>
      <path d="M795 274 850 253 901 256 960 284 M795 274 791 326 818 365 876 391 919 397 960 387 M741 371 789 402 820 443 876 463 925 480 960 482 M454 0 464 63 427 103 401 143 396 178 384 215 396 249 M311 45 365 91 402 116 452 119 511 135 536 116"/>
      <path d="M0 555 52 565 109 536 162 546 211 526 260 516 310 483 350 475 376 447 M0 612 75 621 113 607 151 580 179 561 211 526 M299 640 325 607 333 565 354 519 350 475 340 426 M508 640 534 612 553 569 564 548 545 523"/>
      <path d="M495 302 525 268 561 250 594 246 638 257 666 242 706 226 728 224 M645 342 683 343 717 359 742 374 M839 522 865 496 886 467 907 432 919 397 M61 503 55 461 75 416 76 377 75 342 M193 378 197 347 217 317 221 280 238 241 255 220 M283 180 302 151 326 133 355 122 365 91"/>
    </g>
    </g>

    <rect x="-1440" y="-960" width="3840" height="2560" fill="url(#scope-grid)" opacity=".4"/>
    <g fill="none" stroke="#426269" stroke-width=".8" opacity=".53">
      <circle cx="480" cy="320" r="120"/>
      <circle cx="480" cy="320" r="240"/>
      <circle cx="480" cy="320" r="360"/>
      <path d="M480 0V640M0 320H960" stroke-dasharray="2 7" opacity=".48"/>
    </g>
    <g fill="#648281" font-family="ui-monospace, monospace" font-size="8" letter-spacing="1.2">
      <text x="605" y="315">2 NM</text>
      <text x="725" y="315">4 NM</text>
      <text x="845" y="315">6 NM</text>
    </g>

    <g class="airport-approaches" fill="none" stroke="#638786" stroke-width="1" opacity=".73">
      ${Object.keys(RUNWAYS).map(approach).join("")}
    </g>

    <g class="airport-surface">
      <path d="M355 269 372 260 385 268 423 294 449 288 463 283 480 288 516 316 535 338 568 367 576 388 557 404 538 401 517 379 501 376 482 381 468 371 451 375 435 361 409 340 389 325 364 304 355 290Z"
        fill="#1d2c2e" stroke="#3b5357" stroke-width="1" stroke-dasharray="3 3"/>
      <path d="M390 296 407 302 417 315 445 327 455 330 481 313 M433 326 449 320 465 316 480 319 497 334 509 348 530 362 543 373 M444 340 458 348 478 349 503 356 510 368 M451 347 451 334 472 321"
        fill="none" stroke="#3d575a" stroke-width="5.6" stroke-linejoin="round" stroke-linecap="round"/>
      <path d="M390 296 407 302 417 315 445 327 455 330 481 313 M433 326 449 320 465 316 480 319 497 334 509 348 530 362 543 373 M444 340 458 348 478 349 503 356 510 368 M451 347 451 334 472 321"
        fill="none" stroke="#293b3d" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>
      <g fill="#304749" stroke="#4b6768" stroke-width=".8">
        <path d="m392 308 15 11 8 -6 -11 -12z"/>
        <path d="m458 338 14 -14 14 2 17 16 -14 15z"/>
        <path d="m485 355 13 -9 14 10 5 10 -11 9z"/>
        <path d="m507 343 14 -6 15 13 -7 8z"/>
        <path d="m538 369 7 -4 10 8 -8 6z"/>
      </g>
      <g fill="#466262" stroke="#688384" stroke-width=".55">
        <path d="m396 312 5 4 -2 3 -7 -5z"/>
        <path d="m468 335 4 -4 6 5 5 -5 5 4 -4 6 6 5 -4 5 -7 -5 -5 2 -7 -7z"/>
        <path d="m493 365 8 -7 4 3 -8 7z"/>
        <path d="m515 345 6 -4 6 5 -6 4z"/>
      </g>
      <path d="m460 336 3 2 m0 -6 3 2 m4 -4 2 3 m14 1 4 -2 m0 6 4 -2 m-1 6 4 -2 m-8 9 2 3 m-7 0 2 3 m-11 -7 -2 3 m-8 -3 -2 3 m31 9 2 2 m3 -5 2 2"
        stroke="#75908a" stroke-opacity=".65" stroke-width=".6" fill="none"/>
      <circle cx="457" cy="343" r="1.9" fill="#83a6a0"/>
      ${runwayStrip("13R", -1, [.18, .35, .59, .77])}
      ${runwayStrip("13L", 1, [.17, .32, .48, .63, .78])}
    </g>

    <g font-family="ui-monospace, monospace" font-weight="600" font-size="10" letter-spacing=".6" fill="#91aca9"
       paint-order="stroke" stroke="#152123" stroke-linejoin="round" stroke-width="2.5">
      <text x="374" y="276" text-anchor="end">13R</text>
      <text x="442" y="370" text-anchor="end">31L</text>
      <text x="465" y="285" text-anchor="end">13L</text>
      <text x="565" y="390">31R</text>
    </g>
    <g font-family="ui-monospace, monospace" font-size="7" letter-spacing=".65" fill="#7e9892"
       paint-order="stroke" stroke="#19282a" stroke-width="2">
      <text x="391" y="329">T1</text>
      <text x="482" y="371">T2</text>
      <text x="446" y="349" text-anchor="end">TWR</text>
    </g>
    <g font-family="ui-monospace, monospace" font-size="9" letter-spacing="1.8" fill="#617b7a" opacity=".75">
      <text x="126" y="280">PESTSZENTLŐRINC</text>
      <text x="347" y="202">RÁKOSHEGY</text>
      <text x="618" y="290">ECSER</text>
      <text x="689" y="285">MAGLÓD</text>
      <text x="474" y="452">VECSÉS</text>
      <text x="712" y="502">ÜLLŐ</text>
    </g>
  </g>
`;
