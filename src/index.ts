import type { FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import { createMss } from './lib/game-plugins/mss.ts'
import { registerMaaTaskQueue } from './shared/maa/form-options.ts'

export default function createFeature({ files }: FeatureRuntime) {
  const mss = createMss(files.forPlugin('mss'))
  return adapterFeature(mss, { icon: new URL('./assets/mss.png', import.meta.url), apply(ctx) { registerMaaTaskQueue(ctx, mss.id) } })
}
