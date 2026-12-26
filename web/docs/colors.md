# Current reading colors

The dashboard uses a pure black canvas with bright, saturated colors. The
[theme](../app/dashboard/theme.css) defines the palette for the whole dashboard.
The large figures use color to show the magnitude and direction of the current reading.
The headings, icons, legends and charts keep their category colors. Changes here affect
only the display. They have no effect on meters, inverter settings, alerts or the API.

## Configure a site

Existing profiles use the defaults below. To change one or more rows, add a top-level
`thresholds` object to the [site profile](measurements.md) and restart the web service.
For example, a smaller system might use these three overrides.

```json
{
  "thresholds": {
    "solarW": [1000, 2500, 5000, 8000],
    "homeW": [2000, 4000, 6000],
    "socPct": [25, 60]
  }
}
```

Each array replaces the entire row. Keep its length and use strictly increasing positive
numbers. Use watts for all power values, including charging and export. Use percentages
up to 100 for state of charge. The dashboard receives these display settings separately
from private device configuration.

| Setting        | Default thresholds        | Colors from lowest to highest            |
| -------------- | ------------------------- | ---------------------------------------- |
| `solarW`       | 5000, 10000, 20000, 30000 | Orange, yellow, light green, green, cyan |
| `homeW`        | 10000, 17500, 25000       | Green, yellow, orange, red               |
| `chargingW`    | 5000, 15000               | Light mint, green, cyan                  |
| `dischargingW` | 5000, 15000               | Yellow, orange, red                      |
| `importingW`   | 7500, 15000, 25000        | Light yellow, yellow, orange, red        |
| `exportingW`   | 7500, 15000               | Light mint, green, cyan                  |
| `socPct`       | 20, 50                    | Red, yellow, green                       |

Each threshold starts the next color band. For example, at exactly 7,500 W of import
the figure turns yellow. At 7,500 W of export it turns green. The comparison uses the
unrounded reading, even when neighboring values display the same tenth of a kW.

Zero solar, battery and grid readings are neutral. Unavailable data and confirmed outages
use their own labels and colors. If grid availability is unknown, a fresh exchange reading
still shows its power and direction.
