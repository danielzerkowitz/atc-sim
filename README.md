# BUD Tower

A browser simulator for Budapest Liszt Ferenc Airport with two controller positions and generated traffic.

[Play BUD Tower](https://danielzerkowitz.github.io/atc-sim/)

- **Tower** lets you issue landing and take-off clearances, run a guided shift, or hand the position to the AI mid-shift.
- **Approach** lets you sequence three inbound streams onto 31R with heading, altitude, and speed clearances. Transfer established arrivals to AI Tower and follow their landing clearances in the radio log. Start a new Approach shift to change traffic density or preset weather.

## Run locally

With Node.js 20 or later, run `npm start` and open [the simulator](http://127.0.0.1:3000). Enable Reality mode in Tower’s **Shift setup** to use the latest Budapest METAR and local time.

The local server gets METAR reports from the [Aviation Weather Center](https://aviationweather.gov/data/api/). GitHub Pages uses the [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/sites/obhistory.php?network=HU__ASOS&station=LHBP). Both display the report time and fall back to preset weather when recent observations are unavailable.
