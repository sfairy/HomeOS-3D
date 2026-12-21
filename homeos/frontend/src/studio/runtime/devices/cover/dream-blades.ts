export function dreamBladesAllowed(state: any, hasTiltPosition: boolean, motorReversed = false): boolean {
  const attributes = state?.attributes || {}
  if (state?.available === false || attributes.assumed_state === true || !['open', 'closed'].includes(state?.state))
    return false
  if (!hasTiltPosition) return attributes.current_tilt_position == null
  const currentPosition = attributes.current_position
  const isHundred =
    currentPosition === 100 ||
    (typeof currentPosition === 'string' &&
      /^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(currentPosition.trim()) &&
      Number(currentPosition) === 100)
  const isZero =
    currentPosition == null ||
    currentPosition === 0 ||
    (typeof currentPosition === 'string' && /^[+-]?(?:0+(?:\.0*)?|\.0+)(?:e[+-]?\d+)?$/i.test(currentPosition.trim()))
  return motorReversed ? state.state === 'open' && isHundred : state.state === 'closed' && isZero
}
