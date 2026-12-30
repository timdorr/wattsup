import { response } from '@reduxjs/waypoint'

import { predictionHeaders } from '../server/shadow/access'
import { predictions } from '../server/shadow/page'

export async function loader() {
  return response(await predictions(), predictionHeaders)
}
