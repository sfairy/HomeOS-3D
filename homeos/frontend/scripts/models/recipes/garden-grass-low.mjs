/** 低矮草（× 0.42 ×）参照：沿阶草 / 苔草 / 低矮麦冬（地被） */
import { merge } from '../lib/primitive-kit.mjs'
import { between, blade, fitGroups, random, sphere } from '../lib/garden-parts.mjs'

const SIZE = [0.8, 0.42, 0.8]

export const spec = {
  size: SIZE,
  mount: 'floor',
  topologyClass: 'solid',
}

export function build() {
  const rng = random(20261031)
  const leaves = []
  const youngLeaves = []

  for (let index = 0; index < 66; index += 1) {
    const angle = rng() * Math.PI * 2
    // 外层叶更长更平，内层叶更短更立。
    const outer = rng()
    const rootRadius = 0.02 + outer * 0.06
    const length = 0.18 + outer * 0.22 + rng() * 0.05
    const geometry = blade({
      length,
      width: 0.018 + rng() * 0.006,
      curve: 0.3 + rng() * 0.35,
      segments: 2,
      thickness: 0.004,
      translate: [Math.cos(angle) * rootRadius, 0, Math.sin(angle) * rootRadius],
      rotateX: 0.55 + outer * 0.5 + rng() * 0.15,
      rotateY: angle,
      rotateZ: between(rng, -0.3, 0.3),
    })
    if (index % 5 === 0) youngLeaves.push(geometry)
    else leaves.push(geometry)
  }

  const soil = sphere({
    radius: 0.16,
    segments: 10,
    rings: 4,
    center: [0, 0.005, 0],
    squash: [1.2, 0.25, 1.1],
  })

  return {
    groups: fitGroups(
      [
        { name: 'garden-grass-low-light', material: 1, geometry: merge(youngLeaves) },
        { name: 'garden-grass-low-soil', material: 2, geometry: soil },
        { name: 'garden-grass-low-leaf', material: 3, geometry: merge(leaves) },
      ],
      SIZE,
    ),
  }
}
