# BUD Tower

A browser simulator for Budapest Liszt Ferenc Airport with generated arrivals and departures, an optional guided shift, and a rules-based AI controller that can take over mid-shift.

[Play BUD Tower](https://danielzerkowitz.github.io/atc-sim/)

## Run locally

With Node.js 20 or later, run `npm start` and open [the simulator](http://127.0.0.1:3000). Enable Reality mode in **Shift setup** to use the latest Budapest METAR and local time.

The local server gets METAR reports from the [Aviation Weather Center](https://aviationweather.gov/data/api/). GitHub Pages uses the [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/sites/obhistory.php?network=HU__ASOS&station=LHBP). Both display the report time and fall back to preset weather when recent observations are unavailable.
