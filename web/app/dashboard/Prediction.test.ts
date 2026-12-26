import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { expect, test } from 'vitest'

import { compareWithWindow } from '../../server/chargingWindow'
import { fixture } from '../../tests/fixtures'

import { Prediction } from './Prediction'

const at = Date.parse('2026-01-15T22:30:00-05:00')
const cutoff = Date.parse('2026-01-15T23:00:00-05:00')
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  timeStyle: 'short',
})

function render(hoursRemaining: number, now = at) {
  const reading = { ...fixture('evening').reading!, at, soc: 20 + hoursRemaining * 10 }
  const prediction = compareWithWindow(
    {
      state: 'discharging',
      averagePowerKw: 10,
      remainingKwh: hoursRemaining * 10,
      hoursRemaining,
      targetSoc: 20,
    },
    reading,
    cutoff,
  )

  return renderToStaticMarkup(
    createElement(Prediction, { prediction, now, range: '1h', sidebar: false, clock }),
  )
}

test('at 10:30 PM a 2h 45m discharge estimate leaves 2h 15m at 11 PM', () => {
  const html = render(2.75)
  expect(html).toContain('2:45 to 20%')
  expect(html).toContain('43% at 11p (2:15 left)')
  expect(html).toContain('43% at 11 PM. 2h 15m left above reserve')
})

test('the estimate distinguishes reaching reserve early, exactly on time and inside the window', () => {
  expect(render(0.25)).toContain('20% at 11p (0:15 short)')
  expect(render(0.5)).toContain('20% at 11p (0:00 left)')
  expect(render(2.75, cutoff)).not.toContain('11p')
})
