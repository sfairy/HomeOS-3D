import { afterEach, describe, expect, it, vi } from 'vitest'
import { getConfigSection, onConfigChange, primeFrontendConfigFromCache } from '@/kernel/config/frontend-config.store'
import { FRONTEND_CONFIG_DEFAULTS } from '@/kernel/config/frontend-config.defaults'

const CONFIG_CACHE_KEY = 'homeos.publicConfig.v1'

function installStorage(entries: Record<string, string>): void {
  const store = new Map(Object.entries(entries))
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
  })
}

function cacheConfig(data: Record<string, unknown>): void {
  installStorage({
    [CONFIG_CACHE_KEY]: JSON.stringify({ at: Date.now(), data }),
  })
}

describe('frontend public config store', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('applies array sections (voiceCommands) and reports only changed sections', () => {
    const commands = [{ domain: 'light', service: 'turn_on', phrases: ['开灯'] }]
    cacheConfig({ voiceCommands: commands, frontend: { apiTimeoutMs: 1234 } })
    const listener = vi.fn()
    const off = onConfigChange(listener)
    expect(primeFrontendConfigFromCache()).toBe(true)
    off()

    expect(getConfigSection('voiceCommands')).toEqual(commands)
    expect(getConfigSection('voiceCommands')).not.toBe(commands)
    expect(getConfigSection('frontend').apiTimeoutMs).toBe(1234)
    const sections = listener.mock.calls.at(-1)?.[0] as string[] | null
    expect(sections).toEqual(expect.arrayContaining(['voiceCommands', 'frontend']))
    expect(sections).not.toContain('ui')
  })

  it('does not share nested default objects with the runtime config', () => {
    cacheConfig({ voice: { ttsEnabled: false } })
    expect(primeFrontendConfigFromCache()).toBe(true)

    const voice = getConfigSection('voice') as Record<string, unknown>
    expect(voice.ttsEnabled).toBe(false)
    const runtimeAlerts = voice.ttsAlerts as Record<string, unknown>
    const defaultAlerts = FRONTEND_CONFIG_DEFAULTS.voice.ttsAlerts as Record<string, unknown>
    expect(runtimeAlerts).toEqual(defaultAlerts)
    expect(runtimeAlerts).not.toBe(defaultAlerts)
    const defaultEnabledBefore = defaultAlerts.enabled
    runtimeAlerts.enabled = !defaultEnabledBefore
    expect(defaultAlerts.enabled).toBe(defaultEnabledBefore)
    expect(getConfigSection('ui').agentQuickPrompts).not.toBe(FRONTEND_CONFIG_DEFAULTS.ui.agentQuickPrompts)
  })
})
