/** 弧墙上的门扇、推拉位移与平面弧段。移植自 1.0.0 `studio-door-arc.js`。 */

import { arcPose } from './window/arc'

export function doorPoint(origin: any, yaw: number, along: number, across: number) {
  return {
    x: origin.x + along * Math.cos(yaw) + across * Math.sin(yaw),
    z: origin.z - along * Math.sin(yaw) + across * Math.cos(yaw),
  }
}

export function arcLeaves(door: any, signedRadius: number) {
  const doorType = door.doorType || 'solid',
    isDouble = doorType === 'double'
  if (!['solid', 'entry', 'glass', 'double'].includes(doorType)) return []
  const depth = doorType === 'entry' ? 0.065 : doorType === 'glass' ? 0.045 : 0.04,
    halfLeaf = (door.width - 0.065) / 2,
    gap = 0.007
  return (isDouble ? [-1, 1] : [door.hinge === 'right' ? 1 : -1]).map((side) => {
    const pinAlong = side * (halfLeaf - gap),
      freeAlong = isDouble ? side * 0.003 : -pinAlong,
      length = Math.abs(freeAlong - pinAlong),
      pin = arcPose(signedRadius, pinAlong),
      swingSign = (door.swing === -1 ? -1 : 1) * (isDouble ? 1 : -side),
      angle = side * swingSign * Math.PI * 0.42
    return { side, length, depth, yaw: pin.yaw, angle, pin, start: pinAlong, end: freeAlong }
  })
}

export function arcDoorError(door: any, signedRadius: number, thickness: number, wallLength: number) {
  if (!Number.isFinite(door.width) || door.width < 0.55 || door.width > 20)
    return '弧门宽度须在 0.55 至 20 米之间。'
  if (door.width > wallLength + 1e-6) return '弧墙长度不足，请先调整门宽。'
  const radius = Math.abs(signedRadius),
    halfThickness = thickness / 2
  return door.doorType === 'sliding-glass' && halfThickness < 0.05
    ? '弧形推拉门双轨需要至少 10 cm 墙厚。'
    : radius <= (door.doorType === 'roller-shutter' ? 0.108 : 0.05)
      ? '弧门门套内半径不足，请减小弯曲。'
      : ''
}

export function slidePosition(mesh: any) {
  return mesh.userData?.doorSlideRadius ? mesh.userData.slideDistance : mesh.position.x
}

export function setSlidePosition(mesh: any, distance: number) {
  const radius = mesh.userData?.doorSlideRadius
  if (!radius) {
    mesh.position.x = distance
    return
  }
  const pose = arcPose(radius, distance)
  mesh.userData.slideDistance = distance
  mesh.position.x = pose.x
  mesh.position.z = pose.z
  mesh.rotation.y = pose.yaw
}

export function doorPlanSegments(door: any, span: any, pixelsPerMeter: number, openPercent: number) {
  const { wall, center, unit } = span,
    bulge = wall.arcBulge,
    signedRadius =
      (Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y) * (1 + bulge * bulge)) /
      (4 * bulge * pixelsPerMeter),
    toPlan = (local: any) => ({
      x: center.x + pixelsPerMeter * (unit.x * local.x - unit.y * local.z),
      y: center.y + pixelsPerMeter * (unit.y * local.x + unit.x * local.z),
    }),
    segment = (along: number, width: number, radial: number) => ({
      start: toPlan(arcPose(signedRadius, along - width / 2, radial)),
      end: toPlan(arcPose(signedRadius, along + width / 2, radial)),
      arcBulge: Math.abs(width / (4 * signedRadius)) < 1e-6 ? 0 : Math.tan(width / (4 * signedRadius)),
    })
  if (door.doorType === 'roller-shutter')
    return [segment(0, door.width - 0.065 * 1.3, door.swing === -1 ? -0.04 : 0.04)]
  if (door.doorType === 'sliding-glass') {
    const track = door.width - 0.071,
      hinge = door.hinge === 'right' ? 1 : -1
    return [-1, 1].map((side) =>
      segment(
        track * (side * 0.23 + (side === hinge ? 0 : (hinge * 0.46 * openPercent) / 100)),
        track * 0.54,
        side * 0.024,
      ),
    )
  }
  return arcLeaves(door, signedRadius).map((leaf) => {
    const length = leaf.end - leaf.start,
      pose = arcPose(signedRadius, length)
    return {
      start: toPlan(leaf.pin),
      end: toPlan(doorPoint(leaf.pin, leaf.yaw + (leaf.angle * openPercent) / 100, pose.x, pose.z)),
      arcBulge: Math.abs(length / (4 * signedRadius)) < 1e-6 ? 0 : Math.tan(length / (4 * signedRadius)),
    }
  })
}
