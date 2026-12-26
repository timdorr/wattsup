import { expect, test } from 'vitest'

import { parseSite, readSite, weatherUrl } from './site.ts'

const site = readSite('site.example.json')

test('omitting weather leaves the map disabled', () => {
  const profile = { ...site }
  delete profile.weather

  expect(weatherUrl(parseSite(profile).weather)).toBeUndefined()
})

test('the default satellite embed exposes just its public map parameters', () => {
  const weather = { latitude: -12.5, longitude: 0 }
  const url = new URL(weatherUrl(parseSite({ ...site, weather }).weather)!)

  expect(url.origin).toBe('https://embed.windy.com')
  expect(url.pathname).toBe('/embed.html')
  expect(Object.fromEntries(url.searchParams)).toEqual({
    type: 'map',
    location: 'coordinates',
    metricRain: 'default',
    metricTemp: 'default',
    metricWind: 'default',
    zoom: '9',
    overlay: 'satellite',
    level: 'surface',
    lat: '-12.5',
    lon: '0',
  })
})

test.each([
  { latitude: -90, longitude: 180, zoom: 1 },
  { latitude: 90, longitude: -180, zoom: 11 },
  { latitude: 0, longitude: -12.5, zoom: 6 },
])('accepts a configured center and zoom %o', (weather) => {
  const center = parseSite({ ...site, weather }).weather

  expect(center).toEqual(weather)
  expect(new URL(weatherUrl(center)!).searchParams.get('zoom')).toBe(String(weather.zoom))
})

test.each([
  { latitude: -90.01 },
  { latitude: 90.01 },
  { longitude: -180.01 },
  { longitude: 180.01 },
  { latitude: '0&overlay=wind' },
  { longitude: undefined },
  { zoom: 0 },
  { zoom: 12 },
  { zoom: 9.5 },
  { url: 'https://example.com' },
  { html: '<iframe>' },
])('rejects invalid weather settings %o', (settings) => {
  const weather = { latitude: 0, longitude: 0, ...settings }

  expect(() => parseSite({ ...site, weather })).toThrow()
})
