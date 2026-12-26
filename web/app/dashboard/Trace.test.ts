import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { expect, test } from 'vitest'

import { defaultThresholds } from '../../thresholds'

import { buildTraces } from './series'
import { Trace } from './Trace'

test('multiple server-rendered battery traces reference their own gradient', () => {
  function chart() {
    return createElement(Trace, {
      series: 'battery',
      traces: buildTraces([], 5000, 10_000, 0),
      x: (time) => time,
      y: (watts) => 100 - watts / 200,
      width: 600,
      height: 200,
      bucketMs: 5000,
      thresholds: defaultThresholds,
      showTip: false,
    })
  }

  const document = createElement('svg', null, chart(), chart())
  const markup = renderToStaticMarkup(document)
  const ids = [...markup.matchAll(/<linearGradient id="([^"]+)"/g)].map((match) => match[1])

  expect(new Set(ids).size).toBe(2)
  for (const id of ids) {
    expect(markup).toContain(`stroke="url(#${id})"`)
    expect(markup).toContain(`fill="url(#${id})"`)
  }
})
