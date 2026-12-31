import { models } from '../../app/predictions/types'

export const sources = ['A', ...models] as const
export type Source = (typeof sources)[number]

export interface Energy {
  solar: number[]
  home: number[]
}
