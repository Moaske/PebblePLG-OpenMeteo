# OpenMeteo

Weather, air quality and pollen for your Pebble, from [Open-Meteo](https://open-meteo.com). No account or API key needed.

OpenMeteo works as a **drop-in weather provider**: it serves every standard `weather/location` property, so any watchface that uses plugin weather can use it. It also offers extra data that watchfaces can ask for.

Uses your weather locations from the Pebble app (and the phone's position for "current location").

## Sources

| Source | What it gives |
|---|---|
| `weather/location` | Standard weather properties, plus raw WMO codes and day/night |
| `air/quality` | European Air Quality Index, its level, PM2.5, PM10, NO₂, O₃, their AQI sub-indices, and a 48-hour hourly forecast |
| `pollen/forecast` | Pollen tiers for trees, grass and weeds, a 4-day outlook, and 48 hours of hourly counts (**Europe only**) |

All sources need the **Location** permission in the calling app (the same as the built-in weather plugin).

## Using it from your watchface

Pass this plugin's UUID to always get OpenMeteo, regardless of the user's default weather source:

```js
Pebble.subscribeToSource({
  plugin: '25dadbd3-f061-44c3-b6c2-5d657aa9d2d0',
  category: 'weather',
  item: 'location',
  properties: ['temperature', 'condition_code', 'wmo_code', 'is_day', 'daily_wmo_code'],
  onData: function (data) { /* data.instances[0].properties */ },
  onError: function (err) { console.log(err.code + ': ' + err.message); }
});
```

Without `plugin`, users can pick OpenMeteo as their preferred weather source in the Pebble app.

**A missing property means "no data"**. Check before you draw it.

**Hourly series** (`hourly_*`) all start at local midnight today and cover 48 hours, one value per hour (`start` + `stepSec` 3600). Hours without data are `null`.

**Text shapes:** `shortText` is kept to 7 characters, the Pebble app's guide (for example `Pt cldy`, `Mod`, `V high`, or a bare number without its unit). `longText` has the full wording (`Partly cloudy`, `Moderate`, `Very High`, `12 µg/m³`). `numericValue` always carries the number and its unit.

## weather/location

All standard properties: `name`, `temperature`, `feels_like`, `high`, `low`, `condition`, `condition_code`, `uv_index`, `precipitation`, `humidity`, `wind_speed`, `wind_direction`, `utc_offset`, `sunrise`, `sunset`, `hourly_temperature`, `hourly_condition`, `hourly_condition_code`, `hourly_precipitation`, `hourly_precipitation_amount`, `daily_high`, `daily_low`, `daily_condition`, `daily_condition_code`, `daily_precipitation`, `daily_sunrise`, `daily_sunset`.

`condition_code` uses the shared 9-value set (`sun`, `partly_cloudy`, `cloudy`, `light_rain`, `heavy_rain`, `light_snow`, `heavy_snow`, `rain_and_snow`, `unknown`).

### Extra properties — only sent when you request them

| Property | Shape | Description |
|---|---|---|
| `wmo_code` | `numericValue` | Raw WMO weather code (0–99) for now |
| `hourly_wmo_code` | `series.numericValue` | Raw WMO code per hour, 48 hours from local midnight |
| `daily_wmo_code` | `series.numericValue` | Raw WMO code per day, 7 days |
| `is_day` | `boolean` | `true` in daylight, for night icon variants |
| `wind_gusts` | `numericValue`, `shortText` | Wind gusts at 10 m now (m/s; `shortText` in the user's wind unit) |
| `hourly_wind_gusts` | `series.numericValue`, `series.shortText` | Wind gusts at 10 m per hour, 48 hours from local midnight |
| `hourly_wind_speed_10m` | `series.numericValue`, `series.shortText` | Wind speed at 10 m per hour, 48 hours from local midnight (m/s; `shortText` in the user's wind unit) |
| `hourly_wind_direction_10m` | `series.numericValue` | Wind direction at 10 m per hour (degrees, 0–360) |
| `hourly_wind_speed_120m` | `series.numericValue`, `series.shortText` | Wind speed at 120 m per hour (m/s), e.g. for drone flying |
| `hourly_wind_direction_120m` | `series.numericValue` | Wind direction at 120 m per hour (degrees, 0–360) |

The WMO codes are richer than `condition_code`: they tell apart fog (45, 48), drizzle (51–57), freezing rain (66, 67), showers (80–86) and thunderstorms (95–99). See the "WMO Weather interpretation codes" table at [open-meteo.com/en/docs](https://open-meteo.com/en/docs).

How each WMO code compares to `condition_code`:

| WMO | WMO condition | `condition_code` |
|---|---|---|
| 0 | Clear sky | `sun` |
| 1 | Mainly clear | `sun` |
| 2 | Partly cloudy | `partly_cloudy` |
| 3 | Overcast | `cloudy` |
| 45 | Fog | |
| 48 | Depositing rime fog | |
| 51 | Drizzle: light | `light_rain` |
| 53 | Drizzle: moderate | `light_rain` |
| 55 | Drizzle: dense | `light_rain` |
| 56 | Freezing drizzle: light | |
| 57 | Freezing drizzle: dense | |
| 61 | Rain: slight | `light_rain` |
| 63 | Rain: moderate | `heavy_rain` |
| 65 | Rain: heavy | `heavy_rain` |
| 66 | Freezing rain: light | |
| 67 | Freezing rain: heavy | |
| 71 | Snow fall: slight | `light_snow` |
| 73 | Snow fall: moderate | `heavy_snow` |
| 75 | Snow fall: heavy | `heavy_snow` |
| 77 | Snow grains | |
| 80 | Rain showers: slight | `light_rain` |
| 81 | Rain showers: moderate | `heavy_rain` |
| 82 | Rain showers: violent | `heavy_rain` |
| 85 | Snow showers: slight | `light_snow` |
| 86 | Snow showers: heavy | `heavy_snow` |
| 95 | Thunderstorm: slight or moderate | |
| 96 | Thunderstorm with slight hail | |
| 97 | Heavy thunderstorm | |
| 99 | Thunderstorm with heavy hail | |

A blank `condition_code` means the shared 9-value set has no matching condition. For those codes the plugin still sends the nearest fallback so standard watchfaces show something: fog → `cloudy`, freezing drizzle → `light_rain`, freezing rain → `rain_and_snow`, snow grains → `light_snow`, thunderstorms → `heavy_rain`. Request `wmo_code` if your watchface needs to tell these apart.

## air/quality

| Property | Shape | Description |
|---|---|---|
| `european_aqi` | `numericValue`, `shortText` | European AQI |
| `aqi_level` | `numericValue` (0–5), `shortText`, `longText` | 0 Good, 1 Fair, 2 Moderate, 3 Poor, 4 Very poor, 5 Extremely poor |
| `pm2_5`, `pm10`, `nitrogen_dioxide`, `ozone` | `numericValue`, `shortText`, `longText` | µg/m³ |
| `european_aqi_pm2_5`, `european_aqi_pm10`, `european_aqi_nitrogen_dioxide`, `european_aqi_ozone` | `numericValue`, `shortText` | European AQI sub-index per pollutant, now. Same scale and bands as `european_aqi` (below 20 Good, 20–39 Fair, 40–59 Moderate, 60–79 Poor, 80–99 Very poor, 100+ Extremely poor) |
| `hourly_pm2_5`, `hourly_pm10`, `hourly_nitrogen_dioxide`, `hourly_ozone` | `series.numericValue` | µg/m³ per hour, 48 hours from local midnight. Missing hours are `null` |

## pollen/forecast (Europe only)

Pollen data comes from the CAMS European forecast and is **only available in Europe, during pollen season**. Outside Europe or out of season, `available` is `false` and the tier properties are missing.

| Property | Shape | Description |
|---|---|---|
| `available` | `boolean` | `true` if there's any pollen data |
| `tier` | `numericValue` (0–3), `shortText`, `longText` | Overall level: the worst of trees, grass and weeds |
| `trees_tier` | same | Alder + birch + olive |
| `grass_tier` | same | Grass |
| `weeds_tier` | same | Mugwort + ragweed |
| `trees`, `grass`, `weeds` | `numericValue`, `shortText`, `longText` | Raw grains/m³ |
| `daily_tier` | `series.numericValue`, `series.shortText`, `series.longText` | Worst tier per day, up to 4 days |
| `hourly_trees`, `hourly_grass`, `hourly_weeds` | `series.numericValue` | Raw grains/m³ per hour, 48 hours from local midnight, summed per category like `trees`, `grass` and `weeds`. An hour with no data is `null`; the whole property is missing out of season or outside Europe |

Tiers: 0 Low, 1 Moderate, 2 High, 3 Very High. Thresholds (grains/m³) follow the Kleenex/Ambee pollen risk table:

| | Low | Moderate | High | Very High |
|---|---|---|---|---|
| Trees | ≤ 95 | ≤ 207 | ≤ 703 | > 703 |
| Grass | ≤ 29 | ≤ 60 | ≤ 341 | > 341 |
| Weeds | ≤ 20 | ≤ 77 | ≤ 266 | > 266 |

## Credits

Weather and air quality data by [Open-Meteo.com](https://open-meteo.com) (CC BY 4.0). Air quality and pollen from CAMS (Copernicus Atmosphere Monitoring Service).
