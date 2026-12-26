export interface ApiProfile {
  id: string
  name: string
  provider: 'anthropic' | 'openrouter' | 'openai_compat'
  base_url: string
  default_model: string
  fast_model: string
  available_models: string[]
  is_active: boolean
  has_key?: boolean
  key_preview?: string
}

export interface Persona {
  id: string
  name: string
  role: string
  emoji: string
  avatar_color: string
  stance_hint: string
  personality: string
  blind_spot: string
  language: string
  spice_bias: number
  model_override?: string
  voices: Record<string, string>
  is_builtin?: boolean
}

export type RoomMode = 'chat' | 'live'

export interface Room {
  id: string
  title: string
  topic: string
  mode: RoomMode
  language: 'english' | 'hindi' | 'hinglish' | 'mixed'
  spice: string | number
  turn_length: 'punchy' | 'balanced' | 'deep'
  persona_ids: string[]
  digest: string
  digest_up_to_id: number
  spend_usd: number
  cache_savings_usd: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  budget_cap_usd: number
  wrap_up: string
  created_at: number
  updated_at: number
}

export interface Message {
  id: number
  room_id: string
  speaker_type: 'user' | 'persona' | 'moderator' | 'system'
  persona_id: string | null
  speaker_name: string
  display_text: string
  speech_text: string
  model_used: string
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cost_usd: number
  created_at: number
}

export interface VoiceConfig {
  stt_provider: 'local_mlx_whisper' | 'cloud_groq' | 'cloud_deepgram' | 'cloud_sarvam'
  stt_local_model: string
  stt_cloud_model: string
  tts_provider: 'local_kokoro' | 'local_qwen3_tts' | 'cloud_edge_tts' | 'cloud_deepgram' | 'cloud_sarvam'
  tts_speed: number
  idle_sleep_minutes: number
  auto_play_next: boolean
  playback_interrupt: boolean
  silence_ms: number
  hold_max_ms: number
  smart_turn_enabled: boolean
  barge_in: boolean
  audio_device_mode: 'speakers' | 'headphones'
  live_use_fast_model: boolean
}

export interface MemoryConfig {
  preset?: 'lean' | 'balanced' | 'deep' | 'custom'
  hot_window_turns: number
  digest_trigger_turns: number
  fts_recall_limit: number
  smart_recall_gating: boolean
  adaptive_lens: boolean
  show_adaptive_lens_badge: boolean
}

export interface ActiveLens {
  lens: string
  label: string
  color?: string
  score?: number
  vulnerable?: boolean
  engine?: string
  latency_ms?: number
}

export interface MemoryEpisode {
  id: number
  room_id: string
  start_msg_id: number
  end_msg_id: number
  topic_tag: string
  summary: string
  key_facts: string
  created_at: number
}

export interface RoomMemoryStats {
  digest: string
  episodes: MemoryEpisode[]
  total_messages: number
  hot_window_size: number
  hot_window_limit: number
  uncompacted_older: number
  compact_trigger: number
  cache_read_tokens: number
  cache_savings_usd: number
}

export interface LocalModelItem {
  id: string
  kind: 'stt' | 'tts' | 'turn'
  provider: string
  label: string
  repo: string
  size_label: string
  ram_label: string
  desc: string
  requires_pkg: string
  pkg_installed: boolean
  weights_downloaded: boolean
  status: 'ready' | 'not_installed' | 'installing' | 'error'
  job?: {
    state: string
    stage: string
    error?: string
  } | null
}

export interface LocalModelInventory {
  packages: Record<string, boolean>
  models: Record<string, LocalModelItem>
}

export interface VoiceStatus {
  state: 'sleeping' | 'warming' | 'ready' | 'error'
  worker_alive: boolean
  uses_local: boolean
  stt_provider: string
  tts_provider: string
  error: string
  idle_seconds: number
  idle_sleep_minutes: number
  capabilities: Record<string, boolean>
  smart_turn_available?: boolean
}

export interface VoiceOption {
  id: string
  label: string
  lang: string
}

export interface TopicSpark {
  category: string
  topic: string
}

export interface UsageBucket {
  total_usd: number
  today_usd: number
  total_savings_usd: number
  today_savings_usd: number
  total_tokens: number
  today_tokens: number
  total_audio_sec: number
  today_audio_sec: number
  total_chars: number
  today_chars: number
  total_calls: number
  today_calls: number
}

export interface UsageSummary {
  totals: UsageBucket
  llm_totals: UsageBucket
  voice_totals: UsageBucket
  by_profile: Record<string, UsageBucket>
  by_voice: Record<string, UsageBucket>
}

export interface SettingsPayload {
  profiles: ApiProfile[]
  about_me: string
  voice: VoiceConfig
  memory: MemoryConfig
  voice_keys: {
    groq: { has_key: boolean; preview: string }
    deepgram: { has_key: boolean; preview: string }
    sarvam: { has_key: boolean; preview: string }
  }
  voice_status: VoiceStatus
  usage?: UsageSummary
}
