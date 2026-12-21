/** 丛生草（0.75 × 0.8 × 0.65）参照：蓝羊茅 / 狼尾草 / 芒草（观赏草组团） */
import { merge } from '../lib/primitive-kit.mjs'
import { between, blade, fitGroups, random, seedHead } from '../lib/garden-parts.mjs'

const SIZE = [0.75, 0.8, 0.65]

export const spec = {
  size: SIZE,
  mount: 'floor',
  topologyClass: 'solid',
}

export function build() {
  const rng = random(20261030)
  const leaves = []
  const youngLeaves = []

  for (let index = 0; index < 56; index += 1) {
    const angle = rng() * Math.PI * 2
    const rootRadius = 0.02 + rng() * 0.03
    const length = 0.42 + rng() * 0.34
    const geometry = blade({
      length,
      width: 0.02 + rng() * 0.01,
      curve: 0.28 + rng() * 0.3,
      segments: 2,
      thickness: 0.004,
      translate: [Math.cos(angle) * rootRadius, 0, Math.sin(angle) * rootRadius],
      rotateX: 0.18 + rng() * 0.55,
      rotateY: angle,
      rotateZ: between(rng, -0.25, 0.25),
    })
    if (index % 5 === 0) youngLeaves.push(geometry)
    else leaves.push(geometry)
  }

  // 草穗：8 根，从丛心抽出，穗尖比叶丛高 10–20cm。
  const heads = []
  for (let index = 0; index < 8; index += 1) {
    const angle = rng() * Math.PI * 2
    const reach = 0.1 + rng() * 0.22
    const top = [Math.cos(angle) * reach, 0.58 + rng() * 0.2, Math.sin(angle) * reach]
    heads.push(
      seedHead({
        base: [Math.cos(angle) * 0.02, 0, Math.sin(angle) * 0.02],
        top,
        radius: 0.008,
        seeds: 3,
        height: 0.07,
        seed: 600 + index,
      }),
    )
  }

  return {
    groups: fitGroups(
      [
        { name: 'garden-grass-clump-light', material: 1, geometry: merge(youngLeaves) },
        { name: 'garden-grass-clump-leaf', material: 3, geometry: merge(leaves) },
        { name: 'garden-grass-clump-accent', material: 5, geometry: merge(heads) },
      ],
      SIZE,
    ),
  }
}
