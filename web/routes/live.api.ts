import { response } from '@reduxjs/waypoint'

import { parseRange } from '../app/ranges'
import { live } from '../server/dashboard'

export async function loader({ search }: Route.LoaderArgs) {
  const headers = { 'Cache-Control': 'no-store' }
  return response(await live(parseRange(search.range)), { headers })
}
