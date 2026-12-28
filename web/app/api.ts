import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react'
import { createContextKey, requestContext } from '@reduxjs/waypoint'

import type { Chart, Live } from '../server/dashboard'

import type { RangeKey } from './ranges'

interface Readings {
  live(range: RangeKey): Promise<Live>
  chart(range: RangeKey): Promise<Chart>
}

export const readings = createContextKey<Readings>('readings')

const fetchReadings = fetchBaseQuery({ baseUrl: '/wattsup/', timeout: 5000 })

export const dashboardApi = createApi({
  reducerPath: 'dashboard',
  keepUnusedDataFor: 0,
  async baseQuery(query: { url: keyof Readings; range: RangeKey }, api, options) {
    const server = requestContext(api)?.get(readings)
    if (!server) {
      return fetchReadings({ url: query.url, params: { range: query.range } }, api, options)
    }

    try {
      return { data: await server[query.url](query.range) }
    } catch (error) {
      console.error(error)
      return { error: { status: 'CUSTOM_ERROR', error: 'Readings unavailable' } }
    }
  },
  endpoints: (build) => ({
    live: build.query<Live, RangeKey>({ query: (range) => ({ url: 'live', range }) }),
    chart: build.query<Chart, RangeKey>({ query: (range) => ({ url: 'chart', range }) }),
  }),
})

export const { useLiveQuery } = dashboardApi
