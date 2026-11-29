// OpenMeteo — weather, air quality and pollen from Open-Meteo (open-meteo.com).
// No API key. Three sources:
//   weather/location  standard weather properties (drop-in for any weather watchface)
//                     plus wmo_code / hourly_wmo_code / daily_wmo_code / is_day,
//                     wind_gusts, hourly_wind_gusts, hourly_wind_speed_10m, hourly_wind_direction_10m,
//                     hourly_wind_speed_120m, hourly_wind_direction_120m
//   air/quality       European AQI, its level, PM2.5, PM10, NO2, O3, their sub-indices,
//                     and 48 h hourly PM2.5, PM10, NO2, O3
//   pollen/forecast   tiers (Low..Very High) for trees, grass, weeds, overall, plus a
//                     4-day daily tier series and 48 h hourly trees/grass/weeds grains/m³.
//                     Europe only, pollen season only.
//
// Each run starts fresh, so responses are cached in localStorage, not in variables.

var FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
var AIR_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';

var FORECAST_TTL_MS = 15 * 60 * 1000;
var AIR_TTL_MS = 30 * 60 * 1000;
var HOURS = 48;
var DAYS = 7;
var POLLEN_DAYS = 4;
var HOUR_SEC = 3600;
var DAY_SEC = 86400;

var LOCATIONS = { category: 'preferences', item: 'weather_location' };
var UNITS = { category: 'preferences', item: 'units' };

var POLLEN_SPECIES = ['alder_pollen', 'birch_pollen', 'olive_pollen', 'grass_pollen', 'mugwort_pollen', 'ragweed_pollen'];

// ---------------------------------------------------------------- location

function currentPosition() {
  return new Promise(function (resolve, reject) {
    navigator.geolocation.getCurrentPosition(
      function (position) { resolve(position.coords); },
      function (error) { reject(error); },
      { maximumAge: 30 * 60 * 1000, timeout: 20 * 1000 }
    );
  });
}

/** The user's weather locations in their order; the phone's position for the "current" one. */
async function places() {
  var locations;
  try {
    if (typeof Pebble.readSource !== 'function') throw { code: 'no readSource (emulator)' };
    locations = (await Pebble.readSource(LOCATIONS)).instances;
  } catch (e) {
    console.log('No weather locations (' + ((e && e.code) || e) + '); using the current position');
  }
  if (!locations || !locations.length) {
    try {
      return [{ id: 'current', name: 'Current location', coords: await currentPosition() }];
    } catch (e) {
      // Older emulators (pypkjs) have broken geolocation. Only there (no readSource) use a fixed
      // test spot in Europe, so all three sources incl. pollen can be tried. Never on a phone.
      if (typeof Pebble.readSource !== 'function') {
        console.log('Emulator geolocation failed; using test location Amsterdam');
        return [{ id: 'emulator', name: 'Emu AMS', coords: { latitude: 52.37, longitude: 4.89 } }];
      }
      throw e;
    }
  }
  var found = await Promise.all(locations.map(async function (location) {
    var p = location.properties;
    var current = !!(p.current && p.current.boolean && p.current.boolean.value);
    var coords = {
      latitude: p.latitude && p.latitude.numericValue.value,
      longitude: p.longitude && p.longitude.numericValue.value
    };
    if (current || !p.latitude) {
      try { coords = await currentPosition(); } catch (e) { return null; }
    }
    var name = (p.name && p.name.shortText && p.name.shortText.text) || 'Location';
    return { id: location.instanceId, name: name, coords: coords };
  }));
  return found.filter(function (place) { return place; });
}

// ---------------------------------------------------------------- units

async function units() {
  try {
    if (typeof Pebble.readSource !== 'function') throw new Error('no readSource');
    var p = (await Pebble.readSource(UNITS)).instances[0].properties;
    return { temperature: p.temperature.shortText.text, wind: p.wind_speed.shortText.text };
  } catch (e) {
    return { temperature: '°C', wind: 'km/h' };
  }
}

function inUnit(celsius, unit) {
  return Math.round(unit === '°F' ? celsius * 9 / 5 + 32 : celsius) + unit;
}

function windText(metresPerSecond, unit) {
  var factor = { 'km/h': 3.6, mph: 2.23694, knots: 1.94384, 'm/s': 1 }[unit];
  if (!factor) return Math.round(metresPerSecond * 3.6) + ' km/h';
  return Math.round(metresPerSecond * factor) + ' ' + unit;
}

// ---------------------------------------------------------------- fetching + cache

function num(v) {
  return typeof v === 'number' && !isNaN(v) ? v : null;
}

/** Unix seconds from either a number (timeformat=unixtime) or an ISO string. */
function toSec(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') { var ms = Date.parse(v); return isNaN(ms) ? null : Math.round(ms / 1000); }
  return null;
}

/** JSON from [url], cached under [key] for [ttl]; a stale copy if the network fails. */
async function cachedJson(key, url, ttl) {
  var saved = null;
  try { saved = JSON.parse(localStorage.getItem(key)); } catch (e) { saved = null; }
  if (saved && Date.now() < saved.expires) return saved;
  try {
    var response = await fetch(url);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    var fresh = { body: await response.json(), expires: Date.now() + ttl };
    localStorage.setItem(key, JSON.stringify(fresh));
    return fresh;
  } catch (e) {
    console.error('Fetching ' + key + ' failed: ' + e);
    if (saved) return saved;
    throw e;
  }
}

function coordKey(coords) {
  return coords.latitude.toFixed(2) + ',' + coords.longitude.toFixed(2);
}

function forecastFor(coords) {
  var url = FORECAST_URL +
    '?latitude=' + coords.latitude.toFixed(2) + '&longitude=' + coords.longitude.toFixed(2) +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,' +
    'wind_speed_10m,wind_direction_10m,wind_gusts_10m' +
    '&hourly=temperature_2m,weather_code,precipitation_probability,precipitation,uv_index,' +
    'wind_speed_10m,wind_direction_10m,wind_speed_120m,wind_direction_120m,wind_gusts_10m' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max' +
    '&wind_speed_unit=ms&timezone=auto&timeformat=unixtime&forecast_days=' + DAYS;
  return cachedJson('om:forecast:' + coordKey(coords), url, FORECAST_TTL_MS);
}

/** One air-quality request serves both air/quality and pollen/forecast. */
function airFor(coords) {
  var species = POLLEN_SPECIES.join(',');
  var url = AIR_URL +
    '?latitude=' + coords.latitude.toFixed(2) + '&longitude=' + coords.longitude.toFixed(2) +
    '&current=european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone,' +
    'european_aqi_pm2_5,european_aqi_pm10,european_aqi_nitrogen_dioxide,european_aqi_ozone,' + species +
    '&hourly=pm2_5,pm10,nitrogen_dioxide,ozone,' + species +
    '&timezone=auto&timeformat=unixtime&forecast_days=' + POLLEN_DAYS;
  return cachedJson('om:air:' + coordKey(coords), url, AIR_TTL_MS);
}

// ---------------------------------------------------------------- WMO codes

/** WMO code -> the shared 9-value condition_code vocabulary. Lossy on purpose; wmo_code keeps the rest. */
function conditionCode(code) {
  switch (code) {
    case 0: case 1:                              return 'sun';
    case 2:                                      return 'partly_cloudy';
    case 3: case 45: case 48:                    return 'cloudy';        // fog -> cloudy
    case 51: case 53: case 55: case 56: case 57: return 'light_rain';    // all drizzle
    case 61: case 80:                            return 'light_rain';
    case 63: case 65: case 81: case 82:          return 'heavy_rain';
    case 95: case 96: case 97: case 99:          return 'heavy_rain';    // thunder -> heavy_rain
    case 66: case 67:                            return 'rain_and_snow'; // freezing rain, closest match
    case 71: case 77: case 85:                   return 'light_snow';
    case 73: case 75: case 86:                   return 'heavy_snow';
    default:                                     return 'unknown';
  }
}

// Condition text per WMO code: [shortText (max 7 characters, the app's guide), longText].
var CONDITION_TEXT = {
  0: ['Clear', 'Clear sky'], 1: ['Fair', 'Mainly clear'], 2: ['Pt cldy', 'Partly cloudy'], 3: ['Cloudy', 'Overcast'],
  45: ['Fog', 'Fog'], 48: ['Fog', 'Rime fog'],
  51: ['Drizzle', 'Light drizzle'], 53: ['Drizzle', 'Drizzle'], 55: ['Drizzle', 'Dense drizzle'],
  56: ['Fz driz', 'Freezing drizzle'], 57: ['Fz driz', 'Dense freezing drizzle'],
  61: ['Lt rain', 'Light rain'], 63: ['Rain', 'Rain'], 65: ['Hv rain', 'Heavy rain'],
  66: ['Fz rain', 'Light freezing rain'], 67: ['Fz rain', 'Heavy freezing rain'],
  71: ['Lt snow', 'Light snow'], 73: ['Snow', 'Snow'], 75: ['Hv snow', 'Heavy snow'], 77: ['Snow', 'Snow grains'],
  80: ['Showers', 'Light showers'], 81: ['Showers', 'Showers'], 82: ['Hv shwr', 'Violent showers'],
  85: ['Snow sh', 'Light snow showers'], 86: ['Snow sh', 'Heavy snow showers'],
  95: ['Thunder', 'Thunderstorm'], 96: ['Hail', 'Thunderstorm with hail'], 97: ['Thunder', 'Heavy thunderstorm'],
  99: ['Hail', 'Thunderstorm with heavy hail']
};

function conditionText(code) {
  return (CONDITION_TEXT[code] || ['Unknown', 'Unknown'])[0];
}

function conditionLong(code) {
  return (CONDITION_TEXT[code] || ['Unknown', 'Unknown'])[1];
}

// ---------------------------------------------------------------- shape helpers

function temperature(celsius, unit) {
  var text = inUnit(celsius, unit);
  return { shortText: { text: text }, longText: { text: text }, numericValue: { value: celsius, unit: '°C' } };
}

function percent(value) {
  return { numericValue: { value: value, unit: '%', min: 0, max: 100 }, shortText: { text: Math.round(value) + '%' } };
}

function over(startSec, stepSec, shapes) {
  shapes.start = startSec;
  shapes.stepSec = stepSec;
  return { series: shapes };
}

function nullable(values) {
  return values.map(num);
}

/** Index of the hourly slot containing now, or -1. */
function currentHour(times) {
  var now = Date.now() / 1000;
  for (var i = 0; i < times.length; i++) {
    if (times[i] <= now && now < times[i] + HOUR_SEC) return i;
  }
  return -1;
}

function wantedFn(request) {
  return function (prefix) {
    return !request.properties || request.properties.some(function (name) { return name.indexOf(prefix) === 0; });
  };
}

// ---------------------------------------------------------------- weather/location

function weatherInstance(place, body, request, userUnits) {
  var c = body.current || {};
  var h = body.hourly || {};
  var d = body.daily || {};
  var unit = userUnits.temperature;
  var wanted = wantedFn(request);
  var code = num(c.weather_code);
  var offsetMin = Math.round((body.utc_offset_seconds || 0) / 60);

  var p = {
    name: { shortText: { text: place.name } },
    utc_offset: { numericValue: { value: offsetMin, unit: 'min' } }
  };

  if (num(c.temperature_2m) !== null) p.temperature = temperature(c.temperature_2m, unit);
  var feels = num(c.apparent_temperature) !== null ? c.apparent_temperature : num(c.temperature_2m);
  if (feels !== null) p.feels_like = temperature(feels, unit);

  if (code !== null) {
    p.condition = { shortText: { text: conditionText(code) }, longText: { text: conditionLong(code) } };
    p.condition_code = { longText: { text: conditionCode(code) } };
    p.wmo_code = { numericValue: { value: code } };
  }
  if (c.is_day === 0 || c.is_day === 1) p.is_day = { boolean: { value: c.is_day === 1 } };

  if (num(c.relative_humidity_2m) !== null) p.humidity = percent(c.relative_humidity_2m);
  if (num(c.wind_speed_10m) !== null) {
    p.wind_speed = { numericValue: { value: c.wind_speed_10m, unit: 'm/s' }, shortText: { text: windText(c.wind_speed_10m, userUnits.wind) } };
  }
  if (num(c.wind_direction_10m) !== null) {
    p.wind_direction = { numericValue: { value: c.wind_direction_10m, unit: '°', min: 0, max: 360 } };
  }
  if (num(c.wind_gusts_10m) !== null) {
    p.wind_gusts = { numericValue: { value: c.wind_gusts_10m, unit: 'm/s' }, shortText: { text: windText(c.wind_gusts_10m, userUnits.wind) } };
  }

  // Values Open-Meteo only gives hourly: take the slot we're in now.
  var hourTimes = (h.time || []).map(toSec);
  var idx = currentHour(hourTimes);
  if (idx >= 0) {
    var uv = num(h.uv_index && h.uv_index[idx]);
    if (uv !== null) p.uv_index = { numericValue: { value: uv, min: 0, max: 11 }, shortText: { text: String(Math.round(uv)) } };
    var pop = num(h.precipitation_probability && h.precipitation_probability[idx]);
    if (pop !== null) p.precipitation = percent(pop);
  }

  // Today from the daily block.
  var dayTimes = (d.time || []).map(toSec);
  if (dayTimes.length) {
    if (num(d.temperature_2m_max && d.temperature_2m_max[0]) !== null) p.high = temperature(d.temperature_2m_max[0], unit);
    if (num(d.temperature_2m_min && d.temperature_2m_min[0]) !== null) p.low = temperature(d.temperature_2m_min[0], unit);
    var rise = toSec(d.sunrise && d.sunrise[0]);
    var set = toSec(d.sunset && d.sunset[0]);
    if (rise !== null) p.sunrise = { timestamp: { value: rise } };
    if (set !== null) p.sunset = { timestamp: { value: set } };
  }

  // Hourly series: from local midnight today (timezone=auto), HOURS long.
  if (wanted('hourly_') && hourTimes.length) {
    var hStart = hourTimes[0];
    var n = Math.min(HOURS, hourTimes.length);
    var temps = nullable((h.temperature_2m || []).slice(0, n));
    var codes = nullable((h.weather_code || []).slice(0, n));
    var pops = nullable((h.precipitation_probability || []).slice(0, n));
    var amounts = nullable((h.precipitation || []).slice(0, n));
    var gusts = nullable((h.wind_gusts_10m || []).slice(0, n));
    var wind10 = nullable((h.wind_speed_10m || []).slice(0, n));
    var dir10 = nullable((h.wind_direction_10m || []).slice(0, n));
    var wind120 = nullable((h.wind_speed_120m || []).slice(0, n));
    var dir120 = nullable((h.wind_direction_120m || []).slice(0, n));
    var windTexts = function (values) {
      return values.map(function (v) { return v === null ? null : windText(v, userUnits.wind); });
    };
    var hourly = {
      hourly_temperature: over(hStart, HOUR_SEC, {
        numericValue: { values: temps, unit: '°C' },
        shortText: { values: temps.map(function (t) { return t === null ? null : inUnit(t, unit); }) }
      }),
      hourly_condition: over(hStart, HOUR_SEC, {
        shortText: { values: codes.map(function (k) { return k === null ? null : conditionText(k); }) },
        longText: { values: codes.map(function (k) { return k === null ? null : conditionLong(k); }) }
      }),
      hourly_condition_code: over(hStart, HOUR_SEC, {
        longText: { values: codes.map(function (k) { return k === null ? null : conditionCode(k); }) }
      }),
      hourly_wmo_code: over(hStart, HOUR_SEC, { numericValue: { values: codes } }),
      hourly_precipitation: over(hStart, HOUR_SEC, {
        numericValue: { values: pops, unit: '%', min: 0, max: 100 },
        shortText: { values: pops.map(function (v) { return v === null ? null : Math.round(v) + '%'; }) }
      }),
      hourly_precipitation_amount: over(hStart, HOUR_SEC, {
        numericValue: { values: amounts, unit: 'mm', min: 0, max: 1000 },
        shortText: { values: amounts.map(function (v) { return v === null ? null : (Math.round(v * 10) / 10) + ' mm'; }) }
      }),
      // Wind at 10 m (speed + direction), gusts at 10 m, and wind at 120 m (drone flying height), in m/s.
      hourly_wind_speed_10m: over(hStart, HOUR_SEC, {
        numericValue: { values: wind10, unit: 'm/s' },
        shortText: { values: windTexts(wind10) }
      }),
      hourly_wind_direction_10m: over(hStart, HOUR_SEC, {
        numericValue: { values: dir10, unit: '°', min: 0, max: 360 }
      }),
      hourly_wind_gusts: over(hStart, HOUR_SEC, {
        numericValue: { values: gusts, unit: 'm/s' },
        shortText: { values: windTexts(gusts) }
      }),
      hourly_wind_speed_120m: over(hStart, HOUR_SEC, {
        numericValue: { values: wind120, unit: 'm/s' },
        shortText: { values: windTexts(wind120) }
      }),
      hourly_wind_direction_120m: over(hStart, HOUR_SEC, {
        numericValue: { values: dir120, unit: '°', min: 0, max: 360 }
      })
    };
    Object.keys(hourly).forEach(function (k) { if (wanted(k)) p[k] = hourly[k]; });
  }

  // Daily series.
  if (wanted('daily_') && dayTimes.length) {
    var dStart = dayTimes[0];
    var highs = nullable(d.temperature_2m_max || []);
    var lows = nullable(d.temperature_2m_min || []);
    var dcodes = nullable(d.weather_code || []);
    var dpops = nullable(d.precipitation_probability_max || []);
    var daily = {
      daily_high: over(dStart, DAY_SEC, {
        numericValue: { values: highs, unit: '°C' },
        shortText: { values: highs.map(function (t) { return t === null ? null : inUnit(t, unit); }) }
      }),
      daily_low: over(dStart, DAY_SEC, {
        numericValue: { values: lows, unit: '°C' },
        shortText: { values: lows.map(function (t) { return t === null ? null : inUnit(t, unit); }) }
      }),
      daily_condition: over(dStart, DAY_SEC, {
        shortText: { values: dcodes.map(function (k) { return k === null ? null : conditionText(k); }) },
        longText: { values: dcodes.map(function (k) { return k === null ? null : conditionLong(k); }) }
      }),
      daily_condition_code: over(dStart, DAY_SEC, {
        longText: { values: dcodes.map(function (k) { return k === null ? null : conditionCode(k); }) }
      }),
      daily_wmo_code: over(dStart, DAY_SEC, { numericValue: { values: dcodes } }),
      daily_precipitation: over(dStart, DAY_SEC, {
        numericValue: { values: dpops, unit: '%', min: 0, max: 100 }
      }),
      daily_sunrise: over(dStart, DAY_SEC, { timestamp: { values: (d.sunrise || []).map(toSec) } }),
      daily_sunset: over(dStart, DAY_SEC, { timestamp: { values: (d.sunset || []).map(toSec) } })
    };
    Object.keys(daily).forEach(function (k) { if (wanted(k)) p[k] = daily[k]; });
  }

  return { instanceId: place.id, properties: p };
}

// ---------------------------------------------------------------- air/quality

/** European AQI bands, same as PebbleAIQmonitor: 0 Good .. 5 Extremely poor. */
function aqiLevel(aqi) {
  if (aqi < 20) return 0;
  if (aqi < 40) return 1;
  if (aqi < 60) return 2;
  if (aqi < 80) return 3;
  if (aqi < 100) return 4;
  return 5;
}
var AQI_SHORT = ['Good', 'Fair', 'Mod', 'Poor', 'V poor', 'Extreme'];
var AQI_LONG = ['Good', 'Fair', 'Moderate', 'Poor', 'Very poor', 'Extremely poor'];

function micrograms(value) {
  // shortText is just the number (the unit wouldn't fit in 7 characters); longText has the unit.
  return { numericValue: { value: value, unit: 'µg/m³' }, shortText: { text: String(Math.round(value)) }, longText: { text: Math.round(value) + ' µg/m³' } };
}

/** A 48-hour series from local midnight (same start and length as the weather series), or
 *  null when every hour is missing, so the property is left out ("no data"). */
function hourlySeries(times, values, unit) {
  if (!times.length) return null;
  var n = Math.min(HOURS, times.length);
  var v = nullable((values || []).slice(0, n));
  while (v.length < n) v.push(null);
  if (!v.some(function (x) { return x !== null; })) return null;
  return over(times[0], HOUR_SEC, { numericValue: { values: v, unit: unit } });
}

function airInstance(place, body, request) {
  var wanted = wantedFn(request);
  var c = body.current || {};
  var p = { name: { shortText: { text: place.name } } };
  var aqi = num(c.european_aqi);
  if (aqi !== null) {
    var level = aqiLevel(aqi);
    p.european_aqi = { numericValue: { value: aqi }, shortText: { text: String(Math.round(aqi)) } };
    p.aqi_level = { numericValue: { value: level, min: 0, max: 5 }, shortText: { text: AQI_SHORT[level] }, longText: { text: AQI_LONG[level] } };
  }
  if (num(c.pm2_5) !== null) p.pm2_5 = micrograms(c.pm2_5);
  if (num(c.pm10) !== null) p.pm10 = micrograms(c.pm10);
  if (num(c.nitrogen_dioxide) !== null) p.nitrogen_dioxide = micrograms(c.nitrogen_dioxide);
  if (num(c.ozone) !== null) p.ozone = micrograms(c.ozone);

  // European AQI sub-index per pollutant (same 0..100+ scale and bands as european_aqi).
  ['pm2_5', 'pm10', 'nitrogen_dioxide', 'ozone'].forEach(function (k) {
    var sub = num(c['european_aqi_' + k]);
    if (sub !== null) p['european_aqi_' + k] = { numericValue: { value: sub }, shortText: { text: String(Math.round(sub)) } };
  });

  // Hourly pollutant concentrations, µg/m³.
  var h = body.hourly || {};
  var times = (h.time || []).map(toSec);
  if (wanted('hourly_')) {
    ['pm2_5', 'pm10', 'nitrogen_dioxide', 'ozone'].forEach(function (k) {
      if (!wanted('hourly_' + k)) return;
      var series = hourlySeries(times, h[k], 'µg/m³');
      if (series) p['hourly_' + k] = series;
    });
  }
  return { instanceId: place.id, properties: p };
}

// ---------------------------------------------------------------- pollen/forecast

// Kleenex/Ambee risk table, grains/m³ — same cutoffs as PebbleAIQmonitor.
var POLLEN_THRESHOLDS = {
  trees: [95, 207, 703],
  grass: [29, 60, 341],
  weeds: [20, 77, 266]
};
var TIER_SHORT = ['Low', 'Mod', 'High', 'V high'];
var TIER_LONG = ['Low', 'Moderate', 'High', 'Very High'];

/** Sum of the non-null values; null (not 0) if all are missing, so "no data" stays distinct from "none". */
function sumSpecies(values) {
  var anyData = false, total = 0;
  for (var i = 0; i < values.length; i++) {
    var v = values[i];
    if (v !== null && v !== undefined) { anyData = true; total += v; }
  }
  return anyData ? Math.round(total) : null;
}

/** 0=Low, 1=Moderate, 2=High, 3=Very High, null=no data. */
function pollenTier(value, cat) {
  if (value === null) return null;
  var t = POLLEN_THRESHOLDS[cat];
  if (value <= t[0]) return 0;
  if (value <= t[1]) return 1;
  if (value <= t[2]) return 2;
  return 3;
}

/** Trees/grass/weeds sums from one reading (an object keyed by species). */
function categories(get) {
  return {
    trees: sumSpecies([get('alder_pollen'), get('birch_pollen'), get('olive_pollen')]),
    grass: sumSpecies([get('grass_pollen')]),
    weeds: sumSpecies([get('mugwort_pollen'), get('ragweed_pollen')])
  };
}

/** Worst of the tiers that have data; null if none do. */
function worst(tiers) {
  var best = null;
  tiers.forEach(function (t) { if (t !== null && (best === null || t > best)) best = t; });
  return best;
}

function tierShapes(tier) {
  return { numericValue: { value: tier, min: 0, max: 3 }, shortText: { text: TIER_SHORT[tier] }, longText: { text: TIER_LONG[tier] } };
}

function grains(value) {
  return { numericValue: { value: value, unit: 'grains/m³' }, shortText: { text: String(value) }, longText: { text: value + ' grains/m³' } };
}

function pollenInstance(place, body, request) {
  var wanted = wantedFn(request);
  var c = body.current || {};
  var cats = categories(function (s) { return c[s]; });
  var tiers = {
    trees: pollenTier(cats.trees, 'trees'),
    grass: pollenTier(cats.grass, 'grass'),
    weeds: pollenTier(cats.weeds, 'weeds')
  };
  var overall = worst([tiers.trees, tiers.grass, tiers.weeds]);

  var p = {
    name: { shortText: { text: place.name } },
    available: { boolean: { value: overall !== null } }
  };
  // A missing property means "no data" (N/A) — never a fake 0.
  if (overall !== null) p.tier = tierShapes(overall);
  ['trees', 'grass', 'weeds'].forEach(function (k) {
    if (tiers[k] !== null) p[k + '_tier'] = tierShapes(tiers[k]);
    if (cats[k] !== null) p[k] = grains(cats[k]);
  });

  var h = body.hourly || {};
  var times = (h.time || []).map(toSec);

  // Hourly grains/m³ per category, summed exactly like trees/grass/weeds above.
  if (wanted('hourly_') && times.length) {
    var n = Math.min(HOURS, times.length);
    var perHour = { trees: [], grass: [], weeds: [] };
    for (var j = 0; j < n; j++) {
      var hcat = categories(function (s) { return h[s] ? h[s][j] : null; });
      perHour.trees.push(hcat.trees);
      perHour.grass.push(hcat.grass);
      perHour.weeds.push(hcat.weeds);
    }
    ['trees', 'grass', 'weeds'].forEach(function (k) {
      if (!wanted('hourly_' + k)) return;
      var series = hourlySeries(times, perHour[k], 'grains/m³');
      if (series) p['hourly_' + k] = series;
    });
  }

  // Daily worst tier for the coming days, from the hourly forecast.
  if (wanted('daily_') && times.length) {
    var days = Math.min(POLLEN_DAYS, Math.ceil(times.length / 24));
    var dayTiers = [];
    for (var d = 0; d < days; d++) {
      var tiersToday = [];
      for (var i = d * 24; i < Math.min((d + 1) * 24, times.length); i++) {
        var hc = categories(function (s) { return h[s] ? h[s][i] : null; });
        tiersToday.push(worst([pollenTier(hc.trees, 'trees'), pollenTier(hc.grass, 'grass'), pollenTier(hc.weeds, 'weeds')]));
      }
      dayTiers.push(worst(tiersToday));
    }
    if (dayTiers.some(function (t) { return t !== null; }) && wanted('daily_tier')) {
      p.daily_tier = over(times[0], DAY_SEC, {
        numericValue: { values: dayTiers, min: 0, max: 3 },
        shortText: { values: dayTiers.map(function (t) { return t === null ? null : TIER_SHORT[t]; }) },
        longText: { values: dayTiers.map(function (t) { return t === null ? null : TIER_LONG[t]; }) }
      });
    }
  }

  return { instanceId: place.id, properties: p };
}

// ---------------------------------------------------------------- handler

Pebble.registerSourceHandler(async function (request, respond) {
  var key = request.category + '/' + request.item;
  if (key !== 'weather/location' && key !== 'air/quality' && key !== 'pollen/forecast') {
    console.error('Unsupported source: ' + key);
    respond.error('PLUGIN_UNAVAILABLE', 'OpenMeteo has no source ' + key);
    return;
  }

  // Run again when the user changes their locations (and units, for weather).
  // The emulator's plugin host has no subscribeSource; the phone app does.
  if (typeof Pebble.subscribeSource === 'function') {
    Pebble.subscribeSource(LOCATIONS);
    if (key === 'weather/location') Pebble.subscribeSource(UNITS);
  }

  var where;
  try {
    where = await places();
  } catch (e) {
    console.error('No location: ' + ((e && e.message) || e));
    respond.error('PERMISSION_DENIED', (e && e.message) || 'no location');
    return;
  }
  var userUnits = key === 'weather/location' ? await units() : null;

  var validUntil = Infinity;
  // A place that can't be fetched is left out rather than failing the others.
  var instances = (await Promise.all(where.map(async function (place) {
    try {
      if (key === 'weather/location') {
        var f = await forecastFor(place.coords);
        validUntil = Math.min(validUntil, f.expires);
        return weatherInstance(place, f.body, request, userUnits);
      }
      var a = await airFor(place.coords);
      validUntil = Math.min(validUntil, a.expires);
      return key === 'air/quality' ? airInstance(place, a.body, request) : pollenInstance(place, a.body, request);
    } catch (e) {
      console.error('OpenMeteo ' + key + ' for ' + place.name + ' failed: ' + e);
      return null;
    }
  }))).filter(function (instance) { return instance; });

  if (!instances.length) {
    respond.error('PLUGIN_UNAVAILABLE', 'Could not reach Open-Meteo.');
    return;
  }
  respond.data({ validUntilMs: validUntil === Infinity ? Date.now() + FORECAST_TTL_MS : validUntil, instances: instances });
});