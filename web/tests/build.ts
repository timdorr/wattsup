import { createBuilder } from 'vite'

// Only the test bundle shares the Playwright worker's in-memory feed.
export default async function build() {
  const alias = {
    '../server/telemetry.server': new URL('./feed.ts', import.meta.url).href,
    '../server/events': new URL('../server/events.ts', import.meta.url).href,
  }

  const builder = await createBuilder({
    resolve: { alias },
    build: { outDir: 'test-results/app', rolldownOptions: { external: Object.values(alias) } },
    logLevel: 'warn',
  })

  await builder.buildApp()
}
