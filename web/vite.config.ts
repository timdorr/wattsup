import { waypoint } from '@reduxjs/waypoint-vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

import { startRuntime } from './runtime.server.ts'

export default defineConfig({
  // Keep all built assets inside the nginx location, including the fonts.
  build: { assetsDir: 'wattsup/assets' },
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
