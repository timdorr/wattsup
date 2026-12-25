import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4319'

export default defineConfig({
  testDir: 'tests',
  use: { baseURL },
  webServer: {
    command: 'node start.server.ts',
    env: { PORT: '4319', WATTSUP_DEMO: '1', TOKEN_FILE: '' },
    wait: { stdout: /listening on loopback/ },
  },
})
