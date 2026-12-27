import { waypoint } from '@reduxjs/waypoint-vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  build: { assetsDir: 'wattsup/assets' },
  plugins: [tailwindcss(), waypoint()],
})
