import type {
  ActiveLens,
  ApiProfile,
  LocalModelInventory,
  Message,
  Persona,
  Room,
  RoomMemoryStats,
  SettingsPayload,
  TopicSpark,
  VoiceOption,
  VoiceStatus,
} from './types'

async function req<T>(url: string, opts?: RequestInit): Promise<T> {
  const res = await fetch(url, opts)
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`
    try {
      const data = await res.json()
      detail = data.detail || data.error || detail
    } catch {
      // keep default
    }
    throw new Error(detail)
  }
  return res.json()
}

export const api = {
  health: () => req<{ ok: boolean; has_api_key: boolean; active_profile: ApiProfile | null; voice: VoiceStatus }>('/api/health'),
  meta: () => req<{ topic_sparks: TopicSpark[]; voice_catalog: Record<string, VoiceOption[]> }>('/api/meta'),
  settings: () => req<SettingsPayload>('/api/settings'),
  resetUsage: (payload: { category?: string; profile_id?: string; provider?: string }) =>
    req<{ ok: boolean }>('/api/usage/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  saveGeneralSettings: (payload: Record<string, unknown>) =>
    req<{ ok: boolean; voice_status: VoiceStatus }>('/api/settings/general', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  saveVoiceKeys: (payload: { groq_api_key?: string; deepgram_api_key?: string; sarvam_api_key?: string }) =>
    req<{ ok: boolean }>('/api/settings/voice-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  saveProfile: (payload: Partial<ApiProfile> & { api_key?: string }) =>
    req<ApiProfile>('/api/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  activateProfile: (id: string) => req<ApiProfile>(`/api/profiles/${id}/activate`, { method: 'POST' }),
  deleteProfile: (id: string) => req<{ ok: boolean }>(`/api/profiles/${id}`, { method: 'DELETE' }),
  fetchModels: (payload: { profile_id?: string; provider?: string; base_url?: string; api_key?: string }) =>
    req<{ models: string[]; default_model?: string; fast_model?: string }>('/api/profiles/fetch-models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  listPersonas: () => req<Persona[]>('/api/personas'),
  savePersona: (p: Partial<Persona>) =>
    req<Persona>('/api/personas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p),
    }),
  deletePersona: (id: string) => req<{ ok: boolean }>(`/api/personas/${id}`, { method: 'DELETE' }),
  listRooms: () => req<Room[]>('/api/rooms'),
  getRoom: (id: string) => req<{ room: Room; personas: Persona[]; messages: Message[] }>(`/api/rooms/${id}`),
  createRoom: (payload: {
    topic?: string
    mode: string
    language: string
    spice: string | number
    turn_length: string
    persona_ids: string[]
    auto_cast: boolean
    cast_count?: number
    budget_cap_usd?: number
  }) =>
    req<{ room: Room; personas: Persona[]; messages: Message[] }>('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  updateRoom: (id: string, fields: Record<string, unknown>) =>
    req<{ room: Room; personas: Persona[] }>(`/api/rooms/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    }),
  deleteRoom: (id: string) => req<{ ok: boolean }>(`/api/rooms/${id}`, { method: 'DELETE' }),
  postUserMessage: (roomId: string, text: string) =>
    req<{ message: Message }>(`/api/rooms/${roomId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    }),
  nextTurn: (roomId: string, forced_persona_id?: string | null, user_nudge?: string) =>
    req<{ message: Message; persona: Persona; room: Room; active_lens?: ActiveLens }>(`/api/rooms/${roomId}/next-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forced_persona_id: forced_persona_id || null, user_nudge: user_nudge || '' }),
    }),
  wrapUp: (roomId: string) =>
    req<{ wrap_up: string; cost_usd: number; room: Room }>(`/api/rooms/${roomId}/wrap-up`, {
      method: 'POST',
    }),
  roomMemory: (roomId: string) => req<RoomMemoryStats>(`/api/rooms/${roomId}/memory`),
  compactRoom: (roomId: string) =>
    req<{ compacted: boolean; memory: RoomMemoryStats; room: Room }>(`/api/rooms/${roomId}/compact`, {
      method: 'POST',
    }),
  voiceModels: () => req<LocalModelInventory>('/api/voice/models'),
  installVoiceModel: (model_id: string) =>
    req<{ ok: boolean; inventory: LocalModelInventory }>('/api/voice/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model_id }),
    }),
  voiceStatus: () => req<VoiceStatus>('/api/voice/status'),
  voiceWarmup: () => req<VoiceStatus>('/api/voice/warmup', { method: 'POST' }),
  voiceSleep: () => req<VoiceStatus>('/api/voice/sleep', { method: 'POST' }),
  voiceSTT: async (blob: Blob, language: string, signal?: AbortSignal) => {
    const fd = new FormData()
    fd.append('file', blob, 'speech.wav')
    fd.append('language', language)
    const res = await fetch('/api/voice/stt', { method: 'POST', body: fd, signal })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `STT failed (${res.status})`)
    }
    return res.json() as Promise<{ text: string }>
  },
  voiceTurnCheck: async (blob: Blob, transcriptHint = '') => {
    const fd = new FormData()
    fd.append('file', blob, 'turn.wav')
    fd.append('transcript_hint', transcriptHint)
    const res = await fetch('/api/voice/turn-check', { method: 'POST', body: fd })
    if (!res.ok) return { complete: true, probability: 1, engine: 'error', latency_ms: 0 }
    return res.json() as Promise<{ complete: boolean; probability: number; engine: string; latency_ms: number; reason?: string }>
  },
  voiceTTS: (payload: { text: string; persona_id?: string; provider?: string; voice?: string; speed?: number }) =>
    req<{ audio_b64: string; mime: string; provider: string }>('/api/voice/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  streamLiveTurn: async (
    roomId: string,
    handlers: {
      onStart?: (payload: { active_lens?: ActiveLens }) => void
      onDelta?: (delta: string) => void
      onAudio?: (chunk: { index: number; text: string; mime: string; audio_b64: string }) => void
      onDone?: (payload: { message: Message; room: Room; active_lens?: ActiveLens }) => void
      onError?: (err: string) => void
    },
    signal?: AbortSignal,
  ) => {
    const res = await fetch(`/api/rooms/${roomId}/live-turn-stream`, { method: 'POST', signal })
    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || `Live turn error (${res.status})`)
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const parts = buffer.split('\n\n')
      buffer = parts.pop() || ''
      for (const part of parts) {
        const line = part.trim()
        if (!line.startsWith('data:')) continue
        const raw = line.slice(5).trim()
        if (!raw) continue
        try {
          const ev = JSON.parse(raw)
          if (ev.type === 'start') handlers.onStart?.({ active_lens: ev.active_lens })
          else if (ev.type === 'delta') handlers.onDelta?.(ev.delta)
          else if (ev.type === 'audio') handlers.onAudio?.(ev)
          else if (ev.type === 'done') handlers.onDone?.({ message: ev.message, room: ev.room, active_lens: ev.active_lens })
          else if (ev.type === 'error') handlers.onError?.(ev.error)
        } catch {
          // ignore malformed chunk
        }
      }
    }
  },
}
