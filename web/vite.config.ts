import { waypoint } from '@reduxjs/waypoint-vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

import { startRuntime } from './runtime.server.ts'

export default defineConfig({
  plugins: [
    {
      name: 'wattsup-sampler',
      configureServer(server) {
        const runtime = startRuntime()
        server.httpServer?.once('close', () => void runtime.close())
      },
    },
    tailwindcss(),
    waypoint(),
  ],
})
