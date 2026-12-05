import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import { mss } from './lib/game-plugins/mss.ts'
import { registerMaaChoices } from './shared/maa/form-options.ts'

export default function createFeature() {
  return adapterFeature(mss, { icon: new URL('./assets/mss.png', import.meta.url), apply(ctx) { registerMaaChoices(ctx, mss.id) } })
}
