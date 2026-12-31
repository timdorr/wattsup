import type { PredictionPage, Projection } from '../app/predictions/types'

const now = Date.parse('2026-12-30T18:00Z')

function plan(target: number, solar: number): Projection {
  return {
    asOf: now,
    status: 'preview',
    target,
    solar,
    home: 215,
    minimum: 36,
    curve: Array.from({ length: 97 }, (_, i) =>
      i <= 32 ? 50 + ((target - 50) * i) / 32 : target - ((target - 36) * (i - 32)) / 64,
    ),
  }
}

export const fixture: PredictionPage = {
  now,
  configured: 86,
  state: 'active',
  nights: [
    {
      date: '2026-12-30',
      morning: 32,
      plans: { IFS: plan(78, 140), HRRR: plan(72, 157), RRFS: plan(80, 132) },
    },
    { date: '2026-12-31', morning: 32, plans: { IFS: plan(64, 152) } },
    { date: '2027-01-01', morning: 32, plans: {} },
  ],
  history: Array.from({ length: 30 }, (_, i) => {
    const measured = { solar: 110 + i, home: 225, minimum: 42, target: 75 }
    return {
      date: new Date(Date.UTC(2026, 10, 30 + i)).toISOString().slice(0, 10),
      incomplete: i === 27 || i === 26,
      interpolated: i === 26,
      measured:
        i === 27
          ? { solar: null, home: null, target: null, minimum: 33 }
          : i === 26
            ? { ...measured, minimum: 20 }
            : measured,
      forecasts: {
        IFS: { ...measured, solar: measured.solar - 10, target: 77, minimum: 36 },
        HRRR: { ...measured, solar: measured.solar + 5, target: 70 },
      },
    }
  }),
}

export async function predictions() {
  return fixture
}
