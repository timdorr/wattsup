import { createWaypointServer } from '@reduxjs/waypoint-server'

import { startRuntime } from './runtime.server.ts'

const server = await createWaypointServer()
const runtime = startRuntime()

server.listen(Number(process.env.PORT ?? 3210), '127.0.0.1', () => {
  console.info('WattsUp listening on loopback')
})

function stop() {
  server.close()
  server.closeAllConnections()
  void runtime.close()
  setTimeout(() => process.exit(1), 5000).unref()
}

process.once('SIGTERM', stop)
process.once('SIGINT', stop)
