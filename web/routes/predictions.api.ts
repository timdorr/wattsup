import { response } from '@reduxjs/waypoint'

import { predictionHeaders } from '../server/predictions/access'
import { predictions } from '../server/predictions/page'

export async function loader() {
  return response(await predictions(), predictionHeaders)
}
