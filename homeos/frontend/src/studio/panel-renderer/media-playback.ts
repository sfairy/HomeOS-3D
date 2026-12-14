/** 媒体播放能力、动作与内容键（上游 `media-playback.js`）。 */
export const SPEAKER_FEATURES = Object.freeze({
  media_pause: 1,
  media_seek: 2,
  volume_set: 4,
  volume_mute: 8,
  media_previous_track: 16,
  media_next_track: 32,
  turn_on: 128,
  turn_off: 256,
  play_media: 512,
  volume_up: 1024,
  volume_down: 1024,
  select_source: 2048,
  media_stop: 4096,
  media_play: 16384,
  shuffle_set: 32768,
  select_sound_mode: 65536,
  browse_media: 131072,
  repeat_set: 262144,
  clear_playlist: 8192,
  join: 524288,
  unjoin: 524288,
  search_media: 4194304,
})

export type SpeakerFeatureName = keyof typeof SPEAKER_FEATURES

export function mediaServiceAvailable(state: any, feature: SpeakerFeatureName | string): boolean {
  if (!state?.state || state.available === false || ['off', 'unavailable', 'unknown'].includes(state.state)) {
    return false
  }
  const bit = (SPEAKER_FEATURES as Record<string, number>)[feature]
  return !!(Number(state.attributes?.supported_features) & bit)
}

type MediaPlaybackActionSpec = {
  label: string
  service?: string
  button: HTMLButtonElement
  pending: boolean
}

export function createMediaPlaybackActions(
  container: Element,
  {
    preview = false,
    send,
    onError,
  }: {
    preview?: boolean
    send: (service: string) => Promise<unknown> | unknown
    onError?: (error: unknown) => void
  },
) {
  let state: any = null
  const actions: MediaPlaybackActionSpec[] = [
    { label: '上一曲', service: 'media_previous_track', button: null as any, pending: false },
    { label: '播放', button: null as any, pending: false },
    { label: '下一曲', service: 'media_next_track', button: null as any, pending: false },
  ]
  const resolveService = (action: MediaPlaybackActionSpec) =>
    action.service || (state?.state === 'playing' ? 'media_pause' : 'media_play')
  const sync = () => {
    for (const action of actions) {
      const service = resolveService(action)
      action.button.textContent = service === 'media_pause' ? '暂停' : action.label
      action.button.disabled = preview || action.pending || !mediaServiceAvailable(state, service)
    }
  }
  for (const action of actions) {
    const button = document.createElement('button')
    button.type = 'button'
    action.button = button
    button.addEventListener('click', async () => {
      const service = resolveService(action)
      if (preview || action.pending || !mediaServiceAvailable(state, service)) return
      action.pending = true
      sync()
      try {
        await send(service)
      } catch (error) {
        onError?.(error)
      } finally {
        action.pending = false
        sync()
      }
    })
    container.append(button)
  }
  return (nextState: any) => {
    state = nextState
    sync()
  }
}

export function mediaContentKey(attributes: any): string {
  return JSON.stringify([
    attributes?.media_content_id,
    attributes?.media_title,
    attributes?.media_series_title,
    attributes?.media_season,
    attributes?.media_episode,
    attributes?.media_album_name,
    attributes?.media_artist,
    attributes?.app_name,
    attributes?.source,
  ])
}

export function revisionedMediaArtwork(url: string, attributes: any): string {
  if (!url) return ''
  const contentKey = mediaContentKey(attributes)
  let hash = 2166136261
  for (let index = 0; index < contentKey.length; index += 1) {
    hash = Math.imul(hash ^ contentKey.charCodeAt(index), 16777619)
  }
  return url + `${url.includes('?') ? '&' : '?'}hb_i3d=${(hash >>> 0).toString(36)}`
}

/** 兼容旧调用名的辅助判断。 */
export function mediaServiceAvailability(attributes: any) {
  const flags = Number(attributes?.supported_features) || 0
  const has = (feature: SpeakerFeatureName) => (flags & SPEAKER_FEATURES[feature]) !== 0
  return {
    canSetVolume: has('volume_set') || has('volume_up'),
    canMute: has('volume_mute'),
    canPlay: has('media_play'),
    canPause: has('media_pause'),
    canStop: has('media_stop'),
    canNext: has('media_next_track'),
    canPrevious: has('media_previous_track'),
  }
}
