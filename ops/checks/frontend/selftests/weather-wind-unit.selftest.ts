/** 天气风速：实体没声明单位时按 HA 缺省 km/h，而不是 m/s。 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { normalizeWindSpeedMs } from '../../../../homeos/frontend/src/modules/weather/model/metrics'
import { weatherWindSpeed } from '../../../../homeos/frontend/src/studio/platform/weather-settings'

const root = path.resolve(import.meta.dirname, '../../../..')
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8')

assert.equal(normalizeWindSpeedMs(36), 10)
assert.equal(normalizeWindSpeedMs(36, 'km/h'), 10)
assert.equal(weatherWindSpeed({ attributes: { wind_speed: 36 } }), 10)

assert.match(read('homeos/frontend/src/modules/weather/components/Widget.vue'), /wind_speed_unit \|\| 'km\/h'/)
assert.match(
  read('homeos/frontend/src/modules/dashboard/model/screensaver/model.ts'),
  /wind_speed_unit as string\) \|\| 'km\/h'/,
)
assert.match(
  read('homeos/backend/api/modules/home_assistant/ha/integration/weather_forecast.py'),
  /wind_speed_unit'\), 16\) or 'km\/h'/,
)
assert.match(read('homeos/frontend/src/modules/weather/components/Forecast.vue'), /temperature_unit/)
assert.match(read('homeos/frontend/src/modules/weather/components/Forecast.vue'), /\{\{ tempUnit \}\}/)

console.log('weather-wind-unit: 缺省风速按 km/h')
