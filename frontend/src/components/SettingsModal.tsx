import { useEffect, useRef, useState } from 'react'
import {
  Brain,
  Check,
  ChevronDown,
  Cpu,
  Download,
  KeyRound,
  Lock,
  Mic,
  Moon,
  Plus,
  RefreshCw,
  Sliders,
  Trash2,
  Volume2,
  X,
  Zap,
} from 'lucide-react'
import { api } from '../api'
import { Select } from './ui/Select'
import type {
  ApiProfile,
  LocalModelInventory,
  LocalModelItem,
  MemoryConfig,
  SettingsPayload,
  VoiceConfig,
  VoiceOption,
  VoiceStatus,
} from '../types'

interface Props {
  open: boolean
  initialTab?: 'llm' | 'voice' | 'memory'
  voiceCatalog: Record<string, VoiceOption[]>
  onClose: () => void
  onUpdated: (voiceStatus?: VoiceStatus) => void
}

const PROVIDER_OPTIONS = [
  { value: 'anthropic', label: 'Anthropic Direct', sublabel: 'Prompt caching enabled (~90% cheaper reads)', badge: 'Cached' },
  { value: 'openrouter', label: 'OpenRouter', sublabel: 'BYOK or switch to any model', badge: 'BYOK' },
  { value: 'openai_compat', label: 'Custom OpenAI-Compatible', sublabel: 'Any base URL & API key (Groq, Ollama, etc.)' },
]

const STT_OPTIONS = [
  { value: 'cloud_groq', label: 'Groq Whisper', sublabel: 'Free tier · ultra-fast cloud transcription', badge: 'Cloud' },
  { value: 'cloud_deepgram', label: 'Deepgram Nova-3', sublabel: '$200 free credit · auto-language detect', badge: 'Cloud' },
  { value: 'cloud_sarvam', label: 'Sarvam AI', sublabel: 'Indian English, Hindi & Hinglish specialist', badge: 'Cloud' },
  { value: 'local_mlx_whisper', label: 'Apple Silicon Whisper', sublabel: '100% offline on your Mac · zero API key', badge: 'Local' },
]

const TTS_OPTIONS = [
  { value: 'cloud_edge_tts', label: 'Edge Neural Voices', sublabel: 'Free US/UK/AU/HI · no API key · 0 MB RAM', badge: 'Free' },
  { value: 'cloud_deepgram', label: 'Deepgram Aura', sublabel: 'Low-latency natural US/UK voices ($200 credit)', badge: 'Cloud' },
  { value: 'local_kokoro', label: 'Kokoro-82M', sublabel: 'Fast offline US/UK/HI on Mac (~0.6 GB RAM)', badge: 'Local' },
  { value: 'local_qwen3_tts', label: 'Qwen3-TTS 0.6B', sublabel: 'Expressive offline global English (~1.4 GB RAM)', badge: 'Local' },
  { value: 'cloud_sarvam', label: 'Sarvam Bulbul', sublabel: 'Natural Hindi & Hinglish code-switching', badge: 'Cloud' },
]

const MEMORY_PRESETS: Array<{
  id: 'lean' | 'balanced' | 'deep'
  title: string
  subtitle: string
  hot: number
  trigger: number
  recall: number
}> = [
  { id: 'lean', title: 'Token Saver', subtitle: 'Last 6 turns · Compact every 8 · Recall 1 chunk', hot: 6, trigger: 8, recall: 1 },
  { id: 'balanced', title: 'Balanced (Recommended)', subtitle: 'Last 10 turns · Compact every 10 · Recall 2 chunks', hot: 10, trigger: 10, recall: 2 },
  { id: 'deep', title: 'Deep Context', subtitle: 'Last 16 turns · Compact every 14 · Recall 3 chunks', hot: 16, trigger: 14, recall: 3 },
]

function fmtUsd(v: number | undefined): string {
  const n = v || 0
  if (n === 0) return '$0.00'
  if (n < 0.01) return `$${n.toFixed(4)}`
  return `$${n.toFixed(3)}`
}

function VoiceSpendStrip({
  label,
  bucket,
}: {
  label: string
  bucket?: { today_usd: number; total_usd: number; today_calls: number; total_calls: number; total_audio_sec: number; total_chars: number }
}) {
  if (!bucket) return null
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 mt-1 border-t text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
      <span>
        {label} spend — <strong className="text-[var(--text)]">Today: {fmtUsd(bucket.today_usd)}</strong> ({bucket.today_calls} calls) ·{' '}
        <strong className="text-[var(--text)]">Total: {fmtUsd(bucket.total_usd)}</strong> ({bucket.total_calls} calls)
      </span>
      <span className="opacity-75">est. list value</span>
    </div>
  )
}

function ModelStatusBadge({ item, onInstall }: { item?: LocalModelItem; onInstall: (id: string) => void }) {
  if (!item) return null
  if (item.status === 'ready') {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
        <Check size={12} /> Installed &amp; ready ({item.ram_label})
      </span>
    )
  }
  if (item.status === 'installing') {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">
        <RefreshCw size={12} className="animate-spin" /> {item.job?.stage || 'Installing…'}
      </span>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-zinc-500/15" style={{ color: 'var(--text-muted)' }}>
        Not installed ({item.size_label})
      </span>
      <button
        type="button"
        onClick={() => onInstall(item.id)}
        className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl text-white shadow-sm hover:brightness-110 transition"
        style={{ background: 'var(--accent-2)' }}
      >
        <Download size={12} /> Install &amp; Download
      </button>
      {item.status === 'error' && item.job?.error && (
        <span className="text-[11px] text-rose-500 w-full">{item.job.error}</span>
      )}
    </div>
  )
}

export function SettingsModal({ open, initialTab = 'llm', voiceCatalog, onClose, onUpdated }: Props) {
  const [tab, setTab] = useState<'llm' | 'voice' | 'memory'>(initialTab)
  const [data, setData] = useState<SettingsPayload | null>(null)
  const [inventory, setInventory] = useState<LocalModelInventory | null>(null)
  const [loading, setLoading] = useState(false)
  const [toast, setToast] = useState('')
  const [error, setError] = useState('')

  // LLM profile state
  const [editing, setEditing] = useState<(Partial<ApiProfile> & { api_key?: string }) | null>(null)
  const [fetchingModels, setFetchingModels] = useState(false)
  const [customMainModel, setCustomMainModel] = useState(false)
  const [customFastModel, setCustomFastModel] = useState(false)

  // Voice state
  const [voiceDraft, setVoiceDraft] = useState<VoiceConfig | null>(null)
  const [groqKey, setGroqKey] = useState('')
  const [deepgramKey, setDeepgramKey] = useState('')
  const [sarvamKey, setSarvamKey] = useState('')
  const [testVoiceId, setTestVoiceId] = useState('')
  const [previewBusy, setPreviewBusy] = useState(false)
  const [warming, setWarming] = useState(false)
  const testAudioRef = useRef<HTMLAudioElement | null>(null)

  // Memory state
  const [memoryDraft, setMemoryDraft] = useState<MemoryConfig | null>(null)
  const [aboutMe, setAboutMe] = useState('')
  const [showAdvancedMem, setShowAdvancedMem] = useState(false)

  const showToast = (msg: string) => {
    setToast(msg)
    setError('')
    setTimeout(() => setToast(''), 3200)
  }

  const load = async () => {
    setLoading(true)
    try {
      const [s, inv] = await Promise.all([api.settings(), api.voiceModels()])
      setData(s)
      setInventory(inv)
      setVoiceDraft(s.voice)
      setMemoryDraft(s.memory)
      setAboutMe(s.about_me)
      if (!editing && s.profiles.length > 0) {
        const active = s.profiles.find((p) => p.is_active) || s.profiles[0]
        setEditing({ ...active, api_key: '' })
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (open) {
      setTab(initialTab)
      setError('')
      load()
    } else if (testAudioRef.current) {
      testAudioRef.current.pause()
      testAudioRef.current = null
    }
  }, [open, initialTab])

  // Poll install status while any local model is actively installing
  useEffect(() => {
    if (!open || !inventory) return
    const hasInstalling = Object.values(inventory.models).some((m) => m.status === 'installing')
    if (!hasInstalling) return
    const id = setInterval(async () => {
      try {
        const inv = await api.voiceModels()
        setInventory(inv)
        if (!Object.values(inv.models).some((m) => m.status === 'installing')) {
          const s = await api.settings()
          setData(s)
          onUpdated(s.voice_status)
        }
      } catch {
        // ignore transient
      }
    }, 2000)
    return () => clearInterval(id)
  }, [open, inventory, onUpdated])

  // Sync test voice selection when TTS provider changes
  const ttsShortKey = voiceDraft?.tts_provider.replace('cloud_', '').replace('local_', '') || 'edge_tts'
  const ttsVoices = voiceCatalog[ttsShortKey] || []
  useEffect(() => {
    if (ttsVoices.length && !ttsVoices.some((v) => v.id === testVoiceId)) {
      setTestVoiceId(ttsVoices[0].id)
    }
  }, [ttsShortKey, ttsVoices, testVoiceId])

  if (!open) return null

  const modelOptions = (() => {
    const list = editing?.available_models || []
    const items = list.map((m) => ({
      value: m,
      label: m,
      badge: m.includes('opus') ? 'Opus' : m.includes('sonnet') ? 'Sonnet' : m.includes('haiku') ? 'Fast' : undefined,
    }))
    if (editing?.default_model && !list.includes(editing.default_model)) {
      items.unshift({ value: editing.default_model, label: editing.default_model, badge: 'Current' })
    }
    if (editing?.fast_model && !items.some((i) => i.value === editing.fast_model)) {
      items.unshift({ value: editing.fast_model, label: editing.fast_model, badge: 'Current' })
    }
    return items
  })()

  const saveProfile = async () => {
    if (!editing || !editing.name || !editing.provider) return
    try {
      const saved = await api.saveProfile(editing)
      setEditing({ ...saved, api_key: '' })
      await load()
      onUpdated()
      showToast('API profile saved safely in ~/.fireside')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const fetchModels = async () => {
    if (!editing) return
    setFetchingModels(true)
    setError('')
    try {
      const { models, default_model, fast_model } = await api.fetchModels({
        profile_id: editing.id,
        provider: editing.provider,
        base_url: editing.base_url,
        api_key: editing.api_key || undefined,
      })
      setEditing((prev) =>
        prev
          ? {
              ...prev,
              available_models: models,
              default_model: default_model || (prev.default_model && models.includes(prev.default_model) ? prev.default_model : models[0] || ''),
              fast_model:
                fast_model ||
                (prev.fast_model && models.includes(prev.fast_model)
                  ? prev.fast_model
                  : models.find((m) => m.includes('haiku') || m.includes('mini') || m.includes('flash')) || models[0] || ''),
            }
          : prev,
      )
      showToast(`Loaded ${models.length} models from key`)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setFetchingModels(false)
    }
  }

  const persistVoiceKeysIfTyped = async () => {
    if (groqKey.trim() || deepgramKey.trim() || sarvamKey.trim()) {
      await api.saveVoiceKeys({
        groq_api_key: groqKey.trim() || undefined,
        deepgram_api_key: deepgramKey.trim() || undefined,
        sarvam_api_key: sarvamKey.trim() || undefined,
      })
      setGroqKey('')
      setDeepgramKey('')
      setSarvamKey('')
    }
  }

  const saveVoice = async () => {
    if (!voiceDraft) return
    setError('')
    try {
      await persistVoiceKeysIfTyped()
      const res = await api.saveGeneralSettings({ voice: voiceDraft })
      await load()
      onUpdated(res.voice_status)
      showToast('Voice configuration saved')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const handleInstallModel = async (modelId: string) => {
    setError('')
    try {
      const res = await api.installVoiceModel(modelId)
      setInventory(res.inventory)
      showToast('Installation started — downloading in background…')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const handleTestTTS = async () => {
    if (!voiceDraft) return
    setPreviewBusy(true)
    setError('')
    try {
      // Save newly entered key first so Test Voice works immediately without an extra Save click!
      await persistVoiceKeysIfTyped()
      if (testAudioRef.current) {
        testAudioRef.current.pause()
        testAudioRef.current = null
      }
      const res = await api.voiceTTS({
        text: 'Hey! This is Fireside. Sounds pretty clear and natural, right?',
        provider: voiceDraft.tts_provider,
        voice: testVoiceId || ttsVoices[0]?.id || '',
        speed: voiceDraft.tts_speed,
      })
      const audio = new Audio(`data:${res.mime};base64,${res.audio_b64}`)
      testAudioRef.current = audio
      await audio.play()
      showToast(`Playing sample via ${res.provider.replace('cloud_', '').replace('local_', '')}`)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPreviewBusy(false)
    }
  }

  const saveMemory = async () => {
    if (!memoryDraft) return
    try {
      await api.saveGeneralSettings({ memory: memoryDraft, about_me: aboutMe })
      await load()
      onUpdated()
      showToast('Memory & Profile settings saved')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const usesLocalVoice = Boolean(
    voiceDraft && (voiceDraft.stt_provider.startsWith('local_') || voiceDraft.tts_provider.startsWith('local_')),
  )

  const selectedLocalSttId =
    voiceDraft?.stt_local_model?.includes('small') ? 'stt_whisper_small' : 'stt_whisper_turbo'
  const selectedLocalTtsId = voiceDraft?.tts_provider === 'local_qwen3_tts' ? 'tts_qwen3' : 'tts_kokoro'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4">
      <div
        className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-3xl border shadow-2xl overflow-hidden"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <div>
            <h2 className="text-lg font-bold tracking-tight">Settings</h2>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Saved durably in <code className="font-mono text-[11px]">~/.fireside</code> — preserved across every update.
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl hover:bg-black/10 dark:hover:bg-white/10 transition">
            <X size={18} />
          </button>
        </div>

        <div className="flex gap-2 px-6 pt-2.5 border-b" style={{ borderColor: 'var(--border)' }}>
          {[
            { id: 'llm', label: 'API Keys & Models', icon: KeyRound },
            { id: 'voice', label: 'Voice (STT & TTS)', icon: Mic },
            { id: 'memory', label: 'Memory & Profile', icon: Brain },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id as 'llm' | 'voice' | 'memory')}
              className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition ${
                tab === id ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-transparent opacity-65 hover:opacity-100'
              }`}
            >
              <Icon size={15} />
              {label}
            </button>
          ))}
        </div>

        {(toast || error) && (
          <div className="px-6 pt-3">
            {toast && (
              <div className="flex items-center gap-2 text-xs font-medium px-3 py-2 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                <Check size={14} /> {toast}
              </div>
            )}
            {error && (
              <div className="text-xs font-medium px-3 py-2 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-300">
                {error}
              </div>
            )}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-6">
          {loading && !data ? (
            <p className="text-sm opacity-60">Loading settings…</p>
          ) : tab === 'llm' && data ? (
            /* TAB 1: API KEYS & MODELS + KEY-WISE SPEND */
            <div className="space-y-4">
              {data.usage && (
                <div
                  className="grid grid-cols-3 gap-3 p-3.5 rounded-2xl border"
                  style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border)' }}
                >
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                      Today (All Keys)
                    </div>
                    <div className="text-base font-extrabold mt-0.5">{fmtUsd(data.usage.totals.today_usd)}</div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {data.usage.totals.today_calls} calls today
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                      All-Time (All Keys)
                    </div>
                    <div className="text-base font-extrabold mt-0.5">{fmtUsd(data.usage.totals.total_usd)}</div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      LLM {fmtUsd(data.usage.llm_totals.total_usd)} · Voice {fmtUsd(data.usage.voice_totals.total_usd)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                      Prompt Cache Saved
                    </div>
                    <div className="text-base font-extrabold mt-0.5 text-emerald-500">
                      {fmtUsd(data.usage.totals.total_savings_usd)}
                    </div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      Today: {fmtUsd(data.usage.totals.today_savings_usd)}
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    Saved Profiles
                  </span>
                  <button
                    onClick={() =>
                      setEditing({
                        name: 'New Provider',
                        provider: 'openrouter',
                        base_url: 'https://openrouter.ai/api/v1',
                        default_model: '',
                        fast_model: '',
                        available_models: [],
                        api_key: '',
                        is_active: false,
                      })
                    }
                    className="flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg text-[var(--accent)] hover:bg-[var(--accent-glow)]"
                  >
                    <Plus size={13} /> Add
                  </button>
                </div>

                {data.profiles.map((p) => {
                  const u = data.usage?.by_profile?.[p.id]
                  return (
                  <div
                    key={p.id}
                    onClick={() => setEditing({ ...p, api_key: '' })}
                    className={`p-3.5 rounded-2xl border cursor-pointer transition ${
                      editing?.id === p.id ? 'border-[var(--accent)] bg-[var(--accent-glow)]' : 'hover:bg-black/5 dark:hover:bg-white/5'
                    }`}
                    style={editing?.id === p.id ? undefined : { borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold truncate">{p.name}</span>
                      {p.is_active && (
                        <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-600 dark:text-emerald-300">
                          Active
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
                      {p.provider} · {p.has_key ? p.key_preview : 'No key set'}
                    </div>
                    {u && (
                      <div className="text-[11px] mt-1.5 font-medium flex items-center justify-between">
                        <span>Today: <strong>{fmtUsd(u.today_usd)}</strong></span>
                        <span style={{ color: 'var(--text-muted)' }}>Total: <strong className="text-[var(--text)]">{fmtUsd(u.total_usd)}</strong></span>
                      </div>
                    )}
                    {!p.is_active && (
                      <div className="flex gap-2 mt-2.5">
                        <button
                          onClick={async (e) => {
                            e.stopPropagation()
                            await api.activateProfile(p.id)
                            await load()
                            onUpdated()
                            showToast(`Switched to ${p.name}`)
                          }}
                          className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-[var(--accent)] text-white"
                        >
                          Use This
                        </button>
                        <button
                          onClick={async (e) => {
                            e.stopPropagation()
                            await api.deleteProfile(p.id)
                            setEditing(null)
                            await load()
                            onUpdated()
                          }}
                          className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    )}
                  </div>
                  )
                })}
              </div>

              {editing && (
                <div className="md:col-span-2 space-y-4 p-5 rounded-2xl border" style={{ borderColor: 'var(--border)', background: 'var(--bg-surface-2)' }}>
                  {/* Key-wise Spend Card for this exact saved key */}
                  {editing.id && data.usage?.by_profile?.[editing.id] && (
                    <div className="p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                      <div className="flex flex-wrap items-center gap-5 text-xs">
                        <div>
                          <div className="text-[10px] uppercase font-bold" style={{ color: 'var(--text-muted)' }}>Key Spend Today</div>
                          <div className="text-sm font-extrabold">{fmtUsd(data.usage.by_profile[editing.id].today_usd)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] uppercase font-bold" style={{ color: 'var(--text-muted)' }}>Key Total</div>
                          <div className="text-sm font-extrabold">{fmtUsd(data.usage.by_profile[editing.id].total_usd)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] uppercase font-bold" style={{ color: 'var(--text-muted)' }}>Cache Saved</div>
                          <div className="text-sm font-extrabold text-emerald-500">{fmtUsd(data.usage.by_profile[editing.id].total_savings_usd)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] uppercase font-bold" style={{ color: 'var(--text-muted)' }}>Requests</div>
                          <div className="text-sm font-bold">{data.usage.by_profile[editing.id].total_calls}</div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!editing.id) return
                          await api.resetUsage({ profile_id: editing.id })
                          await load()
                          showToast('Key spend counter reset')
                        }}
                        className="text-[11px] font-semibold px-2.5 py-1 rounded-lg border hover:border-rose-400 hover:text-rose-500 transition"
                        style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                      >
                        Reset
                      </button>
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold block">Profile Name</label>
                      <input
                        value={editing.name || ''}
                        onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                        style={{ borderColor: 'var(--border)' }}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold block">Provider Type</label>
                      <Select
                        value={editing.provider || 'anthropic'}
                        options={PROVIDER_OPTIONS}
                        searchable={false}
                        minMenuWidth={280}
                        onChange={(v) => {
                          const prov = v as ApiProfile['provider']
                          setEditing({
                            ...editing,
                            provider: prov,
                            base_url:
                              prov === 'anthropic'
                                ? 'https://api.anthropic.com'
                                : prov === 'openrouter'
                                  ? 'https://openrouter.ai/api/v1'
                                  : '',
                          })
                        }}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold block">
                      Base URL {editing.provider === 'openai_compat' ? '(required)' : '(default works)'}
                    </label>
                    <input
                      value={editing.base_url || ''}
                      onChange={(e) => setEditing({ ...editing, base_url: e.target.value })}
                      placeholder="https://api.anthropic.com"
                      className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface)]"
                      style={{ borderColor: 'var(--border)' }}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold block">
                      API Key{' '}
                      <span className="font-normal opacity-70">
                        {editing.key_preview ? `(saved: ${editing.key_preview} — leave blank to keep)` : ''}
                      </span>
                    </label>
                    <input
                      type="password"
                      value={editing.api_key || ''}
                      onChange={(e) => setEditing({ ...editing, api_key: e.target.value })}
                      placeholder={editing.provider === 'anthropic' ? 'sk-ant-...' : 'sk-...'}
                      className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface)] font-mono"
                      style={{ borderColor: 'var(--border)' }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      onClick={fetchModels}
                      disabled={fetchingModels}
                      className="flex items-center gap-2 text-xs font-semibold px-3.5 py-2 rounded-xl border bg-[var(--bg-surface)] hover:border-[var(--accent)] transition"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <RefreshCw size={13} className={fetchingModels ? 'animate-spin' : ''} />
                      Fetch Available Models From Key
                    </button>
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {editing.available_models?.length || 0} models loaded
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3.5">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs font-semibold whitespace-nowrap">Main Chat Model</label>
                        <button type="button" onClick={() => setCustomMainModel((v) => !v)} className="text-[11px] font-medium text-[var(--accent)] hover:underline">
                          {customMainModel ? 'Use dropdown' : 'Type custom'}
                        </button>
                      </div>
                      {customMainModel || !modelOptions.length ? (
                        <input
                          value={editing.default_model || ''}
                          onChange={(e) => setEditing({ ...editing, default_model: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface)] font-mono"
                          style={{ borderColor: 'var(--border)' }}
                        />
                      ) : (
                        <Select value={editing.default_model || ''} options={modelOptions} mono searchable onChange={(v) => setEditing({ ...editing, default_model: v })} />
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs font-semibold whitespace-nowrap">
                          Fast Model <span className="font-normal opacity-65">(Live Voice &amp; Memory Compaction)</span>
                        </label>
                        <button type="button" onClick={() => setCustomFastModel((v) => !v)} className="text-[11px] font-medium text-[var(--accent)] hover:underline">
                          {customFastModel ? 'Use dropdown' : 'Type custom'}
                        </button>
                      </div>
                      {customFastModel || !modelOptions.length ? (
                        <input
                          value={editing.fast_model || ''}
                          onChange={(e) => setEditing({ ...editing, fast_model: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface)] font-mono"
                          style={{ borderColor: 'var(--border)' }}
                        />
                      ) : (
                        <Select value={editing.fast_model || ''} options={modelOptions} mono searchable onChange={(v) => setEditing({ ...editing, fast_model: v })} />
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2">
                    <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                      <input type="checkbox" checked={Boolean(editing.is_active)} onChange={(e) => setEditing({ ...editing, is_active: e.target.checked })} className="accent-[var(--accent)]" />
                      Set as active profile
                    </label>
                    <button
                      onClick={saveProfile}
                      className="px-5 py-2.5 rounded-xl text-sm font-semibold text-white shadow-md hover:brightness-110"
                      style={{ background: 'linear-gradient(135deg, var(--accent), #f59e0b)' }}
                    >
                      Save Profile
                    </button>
                  </div>
                </div>
              )}
              </div>
            </div>
          ) : tab === 'voice' && voiceDraft && data ? (
            /* TAB 2: CLEAN, SELF-CONTAINED VOICE CARDS */
            <div className="space-y-5">
              {/* CARD 1: SPEECH-TO-TEXT */}
              <div className="p-5 rounded-2xl border space-y-4" style={{ borderColor: 'var(--border)', background: 'var(--bg-surface-2)' }}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-xl flex items-center justify-center bg-teal-500/15 text-[var(--accent-2)]">
                      <Mic size={16} />
                    </div>
                    <div>
                      <div className="text-sm font-bold">1. Speech-to-Text (Your Microphone)</div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Turns your spoken English, Hindi, or Hinglish into text.</div>
                    </div>
                  </div>
                </div>

                <Select
                  value={voiceDraft.stt_provider}
                  options={STT_OPTIONS}
                  searchable={false}
                  onChange={(v) => setVoiceDraft({ ...voiceDraft, stt_provider: v as VoiceConfig['stt_provider'] })}
                />

                {/* Inline context-sensitive setup for ONLY the selected STT provider */}
                {voiceDraft.stt_provider === 'cloud_groq' && (
                  <div className="p-3.5 rounded-xl border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">Groq API Key</span>
                      {data.voice_keys.groq.has_key ? (
                        <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">✓ Saved ({data.voice_keys.groq.preview})</span>
                      ) : (
                        <span className="text-[11px] font-semibold text-amber-500">Required · Free tier at console.groq.com</span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={groqKey}
                      onChange={(e) => setGroqKey(e.target.value)}
                      placeholder={data.voice_keys.groq.has_key ? 'Leave blank to keep saved Groq key, or paste new one' : 'Paste Groq key (gsk_...)'}
                      className="w-full px-3 py-2 rounded-xl border text-xs font-mono bg-[var(--bg-surface-2)]"
                      style={{ borderColor: 'var(--border)' }}
                    />
                    <VoiceSpendStrip label="Groq" bucket={data.usage?.by_voice?.groq} />
                  </div>
                )}

                {voiceDraft.stt_provider === 'cloud_deepgram' && (
                  <div className="p-3.5 rounded-xl border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">Deepgram API Key</span>
                      {data.voice_keys.deepgram.has_key ? (
                        <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">✓ Saved ({data.voice_keys.deepgram.preview})</span>
                      ) : (
                        <span className="text-[11px] font-semibold text-amber-500">Required · $200 free credit at deepgram.com</span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={deepgramKey}
                      onChange={(e) => setDeepgramKey(e.target.value)}
                      placeholder={data.voice_keys.deepgram.has_key ? 'Leave blank to keep saved Deepgram key' : 'Paste Deepgram key'}
                      className="w-full px-3 py-2 rounded-xl border text-xs font-mono bg-[var(--bg-surface-2)]"
                      style={{ borderColor: 'var(--border)' }}
                    />
                    <VoiceSpendStrip label="Deepgram" bucket={data.usage?.by_voice?.deepgram} />
                  </div>
                )}

                {voiceDraft.stt_provider === 'cloud_sarvam' && (
                  <div className="p-3.5 rounded-xl border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">Sarvam AI Key</span>
                      {data.voice_keys.sarvam.has_key ? (
                        <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">✓ Saved ({data.voice_keys.sarvam.preview})</span>
                      ) : (
                        <span className="text-[11px] font-semibold text-amber-500">Required · ₹1,000 free credit at sarvam.ai</span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={sarvamKey}
                      onChange={(e) => setSarvamKey(e.target.value)}
                      placeholder={data.voice_keys.sarvam.has_key ? 'Leave blank to keep saved Sarvam key' : 'Paste Sarvam key'}
                      className="w-full px-3 py-2 rounded-xl border text-xs font-mono bg-[var(--bg-surface-2)]"
                      style={{ borderColor: 'var(--border)' }}
                    />
                    <VoiceSpendStrip label="Sarvam" bucket={data.usage?.by_voice?.sarvam} />
                  </div>
                )}

                {voiceDraft.stt_provider === 'local_mlx_whisper' && (
                  <div className="p-3.5 rounded-xl border space-y-3" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold block">Local Whisper Model</label>
                      <Select
                        size="sm"
                        searchable={false}
                        value={selectedLocalSttId}
                        onChange={(id) =>
                          setVoiceDraft({
                            ...voiceDraft,
                            stt_local_model:
                              id === 'stt_whisper_small'
                                ? 'mlx-community/whisper-small-mlx'
                                : 'mlx-community/whisper-large-v3-turbo',
                          })
                        }
                        options={[
                          {
                            value: 'stt_whisper_turbo',
                            label: 'Whisper Large v3 Turbo',
                            sublabel: '~1.6 GB · Best EN / Hindi / Hinglish accuracy',
                            badge: inventory?.models.stt_whisper_turbo?.status === 'ready' ? 'Installed' : '1.6 GB',
                          },
                          {
                            value: 'stt_whisper_small',
                            label: 'Whisper Small (Multilingual)',
                            sublabel: '~480 MB · Super lightweight & fast',
                            badge: inventory?.models.stt_whisper_small?.status === 'ready' ? 'Installed' : '480 MB',
                          },
                        ]}
                      />
                    </div>
                    <ModelStatusBadge item={inventory?.models[selectedLocalSttId]} onInstall={handleInstallModel} />
                  </div>
                )}
              </div>

              {/* CARD 2: TEXT-TO-SPEECH */}
              <div className="p-5 rounded-2xl border space-y-4" style={{ borderColor: 'var(--border)', background: 'var(--bg-surface-2)' }}>
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl flex items-center justify-center bg-orange-500/15 text-[var(--accent)]">
                    <Volume2 size={16} />
                  </div>
                  <div>
                    <div className="text-sm font-bold">2. Text-to-Speech (AI Voice)</div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>How your conversation partner sounds out loud.</div>
                  </div>
                </div>

                <Select
                  value={voiceDraft.tts_provider}
                  options={TTS_OPTIONS}
                  searchable={false}
                  onChange={(v) => setVoiceDraft({ ...voiceDraft, tts_provider: v as VoiceConfig['tts_provider'] })}
                />

                {voiceDraft.tts_provider === 'cloud_edge_tts' && (
                  <div className="text-xs px-3.5 py-2.5 rounded-xl border bg-[var(--bg-surface)] flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
                    <Check size={14} className="text-emerald-500 shrink-0" />
                    <span>Ready out of the box — free neural voices, no API key needed, 0 MB local RAM.</span>
                  </div>
                )}

                {voiceDraft.tts_provider === 'cloud_deepgram' && (
                  <div className="p-3.5 rounded-xl border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">Deepgram API Key (shared with Deepgram STT)</span>
                      {data.voice_keys.deepgram.has_key ? (
                        <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">✓ Saved ({data.voice_keys.deepgram.preview})</span>
                      ) : (
                        <span className="text-[11px] font-semibold text-amber-500">Required · $200 free credit</span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={deepgramKey}
                      onChange={(e) => setDeepgramKey(e.target.value)}
                      placeholder={data.voice_keys.deepgram.has_key ? 'Leave blank to keep saved Deepgram key' : 'Paste Deepgram key'}
                      className="w-full px-3 py-2 rounded-xl border text-xs font-mono bg-[var(--bg-surface-2)]"
                      style={{ borderColor: 'var(--border)' }}
                    />
                    <VoiceSpendStrip label="Deepgram" bucket={data.usage?.by_voice?.deepgram} />
                  </div>
                )}

                {voiceDraft.tts_provider === 'cloud_sarvam' && (
                  <div className="p-3.5 rounded-xl border space-y-2" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">Sarvam AI Key (shared with Sarvam STT)</span>
                      {data.voice_keys.sarvam.has_key ? (
                        <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">✓ Saved ({data.voice_keys.sarvam.preview})</span>
                      ) : (
                        <span className="text-[11px] font-semibold text-amber-500">Required</span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={sarvamKey}
                      onChange={(e) => setSarvamKey(e.target.value)}
                      placeholder={data.voice_keys.sarvam.has_key ? 'Leave blank to keep saved Sarvam key' : 'Paste Sarvam key'}
                      className="w-full px-3 py-2 rounded-xl border text-xs font-mono bg-[var(--bg-surface-2)]"
                      style={{ borderColor: 'var(--border)' }}
                    />
                    <VoiceSpendStrip label="Sarvam" bucket={data.usage?.by_voice?.sarvam} />
                  </div>
                )}

                {(voiceDraft.tts_provider === 'local_kokoro' || voiceDraft.tts_provider === 'local_qwen3_tts') && (
                  <div className="p-3.5 rounded-xl border" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                    <ModelStatusBadge item={inventory?.models[selectedLocalTtsId]} onInstall={handleInstallModel} />
                  </div>
                )}

                {/* Working Voice Tester right inside the TTS card */}
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <div className="flex-1 min-w-[200px]">
                    <Select
                      size="sm"
                      value={testVoiceId}
                      onChange={setTestVoiceId}
                      options={ttsVoices.map((v) => ({ value: v.id, label: v.label, badge: v.lang.toUpperCase() }))}
                      placeholder="Select voice to preview…"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleTestTTS}
                    disabled={previewBusy}
                    className="px-4 py-2 rounded-xl border text-xs font-semibold bg-[var(--bg-surface)] hover:border-[var(--accent)] flex items-center gap-1.5 transition disabled:opacity-50"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <Volume2 size={14} /> {previewBusy ? 'Generating…' : 'Test Voice'}
                  </button>
                </div>
              </div>

              {/* CARD 3: LIVE CONVERSATION FEEL */}
              <div className="p-5 rounded-2xl border space-y-4" style={{ borderColor: 'var(--border)', background: 'var(--bg-surface-2)' }}>
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl flex items-center justify-center bg-violet-500/15 text-[var(--accent-3)]">
                    <Sliders size={16} />
                  </div>
                  <div>
                    <div className="text-sm font-bold">3. Live Conversation Feel</div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Tune natural pauses, hands-free interrupts, and speed.</div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold block">Audio Setup</label>
                    <Select
                      size="sm"
                      searchable={false}
                      value={voiceDraft.audio_device_mode ?? 'speakers'}
                      onChange={(v) => setVoiceDraft({ ...voiceDraft, audio_device_mode: v as 'speakers' | 'headphones' })}
                      options={[
                        { value: 'speakers', label: 'MacBook Speakers', sublabel: 'Echo-compensated barge-in' },
                        { value: 'headphones', label: 'Headphones / AirPods', sublabel: 'Hair-trigger instant interrupt' },
                      ]}
                    />
                  </div>

                  <label className="text-xs font-medium space-y-1.5">
                    <span className="font-semibold block">Voice Speed: {voiceDraft.tts_speed.toFixed(2)}×</span>
                    <input
                      type="range"
                      min={0.8}
                      max={1.35}
                      step={0.05}
                      value={voiceDraft.tts_speed}
                      onChange={(e) => setVoiceDraft({ ...voiceDraft, tts_speed: parseFloat(e.target.value) })}
                      className="w-full accent-[var(--accent)] mt-2"
                    />
                  </label>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold block">Initial Pause Check</label>
                    <Select
                      size="sm"
                      searchable={false}
                      value={String(voiceDraft.silence_ms ?? 950)}
                      onChange={(v) => setVoiceDraft({ ...voiceDraft, silence_ms: parseInt(v, 10) })}
                      options={[
                        { value: '750', label: 'Snappy (750 ms)' },
                        { value: '950', label: 'Natural (950 ms)' },
                        { value: '1400', label: 'Relaxed (1.4 s)' },
                      ]}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold block">Thinking-Pause Hold (Smart Turn)</label>
                    <Select
                      size="sm"
                      searchable={false}
                      value={String(voiceDraft.hold_max_ms ?? 4200)}
                      onChange={(v) => setVoiceDraft({ ...voiceDraft, hold_max_ms: parseInt(v, 10) })}
                      options={[
                        { value: '3000', label: '3 seconds' },
                        { value: '4200', label: '4.2 seconds (Recommended)' },
                        { value: '6000', label: '6 seconds' },
                      ]}
                    />
                  </div>
                </div>

                {/* Smart Turn v3 inline status + toggles */}
                <div className="p-3.5 rounded-xl border space-y-2.5" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={voiceDraft.smart_turn_enabled ?? true}
                        onChange={(e) => setVoiceDraft({ ...voiceDraft, smart_turn_enabled: e.target.checked })}
                        className="accent-[var(--accent)]"
                      />
                      Smart Turn v3 — waits when you pause mid-thought
                    </label>
                    <ModelStatusBadge item={inventory?.models.smart_turn} onInstall={handleInstallModel} />
                  </div>
                  <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={voiceDraft.barge_in ?? true}
                      onChange={(e) => setVoiceDraft({ ...voiceDraft, barge_in: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    Hands-free barge-in (talk over the AI to interrupt)
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={voiceDraft.live_use_fast_model ?? true}
                      onChange={(e) => setVoiceDraft({ ...voiceDraft, live_use_fast_model: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    Use Fast model in Live mode (lowest voice latency)
                  </label>
                </div>

                {/* Only show local worker RAM controls when a local engine is selected! */}
                {usesLocalVoice && (
                  <div className="p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
                    <div className="flex items-center gap-2.5 text-xs">
                      <Cpu size={14} className="text-[var(--accent-2)]" />
                      <span className="font-semibold">Local Worker: {data.voice_status.state}</span>
                      <span style={{ color: 'var(--text-muted)' }}>· Auto-sleep after</span>
                      <input
                        type="number"
                        min={1}
                        max={60}
                        value={voiceDraft.idle_sleep_minutes}
                        onChange={(e) => setVoiceDraft({ ...voiceDraft, idle_sleep_minutes: parseInt(e.target.value || '5', 10) })}
                        className="w-14 px-2 py-1 rounded-lg border text-xs bg-[var(--bg-surface-2)]"
                        style={{ borderColor: 'var(--border)' }}
                      />
                      <span style={{ color: 'var(--text-muted)' }}>min</span>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={warming}
                        onClick={async () => {
                          setWarming(true)
                          try {
                            await api.saveGeneralSettings({ voice: voiceDraft })
                            const st = await api.voiceWarmup()
                            await load()
                            onUpdated(st)
                            if (st.state === 'error') setError(st.error)
                            else showToast('Local voice models warmed up!')
                          } finally {
                            setWarming(false)
                          }
                        }}
                        className="flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg text-white"
                        style={{ background: 'var(--accent-2)' }}
                      >
                        <Zap size={12} /> {warming ? 'Warming…' : 'Warm Up'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const st = await api.voiceSleep()
                          await load()
                          onUpdated(st)
                          showToast('Local worker stopped — 0 MB GPU/RAM')
                        }}
                        className="flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg border bg-[var(--bg-surface-2)]"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        <Moon size={12} /> Sleep
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button
                  onClick={saveVoice}
                  className="px-5 py-2.5 rounded-xl text-sm font-semibold text-white shadow-md hover:brightness-110"
                  style={{ background: 'linear-gradient(135deg, var(--accent), #f59e0b)' }}
                >
                  Save Voice Settings
                </button>
              </div>
            </div>
          ) : tab === 'memory' && memoryDraft ? (
            /* TAB 3: PRIVATE PER-CONVERSATION MEMORY & PROFILE */
            <div className="space-y-5">
              {/* Clear architectural overview */}
              <div className="p-4 rounded-2xl border space-y-3" style={{ borderColor: 'var(--border)', background: 'var(--bg-surface-2)' }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-bold">How Fireside Keeps Long Chats Sharp &amp; Cheap</div>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                    <Lock size={11} /> 100% Private Per Conversation
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                  <div className="p-3 rounded-xl border bg-[var(--bg-surface)]" style={{ borderColor: 'var(--border)' }}>
                    <div className="font-bold text-[var(--accent)]">1. Working Window</div>
                    <p className="mt-1 leading-snug" style={{ color: 'var(--text-muted)' }}>
                      Keeps only the last <strong>{memoryDraft.hot_window_turns} turns</strong> verbatim so replies stay crisp and never bloat tokens.
                    </p>
                  </div>
                  <div className="p-3 rounded-xl border bg-[var(--bg-surface)]" style={{ borderColor: 'var(--border)' }}>
                    <div className="font-bold text-[var(--accent-3)]">2. Episode Compaction</div>
                    <p className="mt-1 leading-snug" style={{ color: 'var(--text-muted)' }}>
                      Older turns fold into immutable <strong>Episode chunks</strong> + a ~200-word cached State Card (no lossy re-summarizing).
                    </p>
                  </div>
                  <div className="p-3 rounded-xl border bg-[var(--bg-surface)]" style={{ borderColor: 'var(--border)' }}>
                    <div className="font-bold text-[var(--accent-2)]">3. Gated Local Recall</div>
                    <p className="mt-1 leading-snug" style={{ color: 'var(--text-muted)' }}>
                      Pulls up to <strong>{memoryDraft.fts_recall_limit} relevant chunks</strong> from <em>this chat only</em> via zero-token SQLite search when needed.
                    </p>
                  </div>
                </div>
              </div>

              {/* 3 Simple Presets */}
              <div className="space-y-2">
                <div className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  Conversation Memory Preset
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {MEMORY_PRESETS.map((pr) => {
                    const active =
                      memoryDraft.hot_window_turns === pr.hot &&
                      memoryDraft.digest_trigger_turns === pr.trigger &&
                      memoryDraft.fts_recall_limit === pr.recall
                    return (
                      <button
                        key={pr.id}
                        type="button"
                        onClick={() =>
                          setMemoryDraft({
                            ...memoryDraft,
                            preset: pr.id,
                            hot_window_turns: pr.hot,
                            digest_trigger_turns: pr.trigger,
                            fts_recall_limit: pr.recall,
                          })
                        }
                        className={`p-3.5 rounded-2xl border text-left transition ${
                          active ? 'ring-2 ring-[var(--accent)] border-[var(--accent)] bg-[var(--accent-glow)]' : 'bg-[var(--bg-surface-2)] hover:border-[var(--accent)]/50'
                        }`}
                        style={active ? undefined : { borderColor: 'var(--border)' }}
                      >
                        <div className="text-xs font-bold">{pr.title}</div>
                        <div className="text-[11px] mt-1 leading-snug" style={{ color: 'var(--text-muted)' }}>
                          {pr.subtitle}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="p-4 rounded-2xl border space-y-2.5" style={{ borderColor: 'var(--border)', background: 'var(--bg-surface-2)' }}>
                <div className="text-xs font-bold">Adaptive Lens &amp; Mood Steering (Local ONNX · 0 extra tokens)</div>
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  Silently tracks natural topic drift (e.g. philosophy → relationships or tech) and softens sharp banter if you sound stressed or vulnerable — runs locally in ~5 ms without breaking Anthropic prompt caching.
                </p>
                <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={memoryDraft.adaptive_lens ?? true}
                    onChange={(e) => setMemoryDraft({ ...memoryDraft, adaptive_lens: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  Enable automatic Adaptive Lens &amp; mood softening
                </label>
                <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={memoryDraft.show_adaptive_lens_badge ?? true}
                    onChange={(e) => setMemoryDraft({ ...memoryDraft, show_adaptive_lens_badge: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  Show subtle active lens indicator in conversation header
                </label>
                <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={memoryDraft.smart_recall_gating ?? true}
                    onChange={(e) => setMemoryDraft({ ...memoryDraft, smart_recall_gating: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  Smart recall gating — skip retrieval on casual filler (&ldquo;yeah&rdquo;, &ldquo;go on&rdquo;)
                </label>
              </div>

              {/* Collapsible Advanced Tuning */}
              <div className="border rounded-2xl overflow-hidden" style={{ borderColor: 'var(--border)' }}>
                <button
                  type="button"
                  onClick={() => setShowAdvancedMem((v) => !v)}
                  className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-semibold bg-[var(--bg-surface-2)]"
                >
                  <span>Fine-tune exact compaction &amp; recall limits</span>
                  <ChevronDown size={14} className={`transition-transform ${showAdvancedMem ? 'rotate-180' : ''}`} />
                </button>
                {showAdvancedMem && (
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-4 bg-[var(--bg-surface)]">
                    <label className="text-xs font-medium space-y-1">
                      <span className="font-semibold">Recent Verbatim Turns</span>
                      <input
                        type="number"
                        min={4}
                        max={24}
                        value={memoryDraft.hot_window_turns}
                        onChange={(e) =>
                          setMemoryDraft({ ...memoryDraft, preset: 'custom', hot_window_turns: parseInt(e.target.value || '10', 10) })
                        }
                        className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface-2)]"
                        style={{ borderColor: 'var(--border)' }}
                      />
                    </label>
                    <label className="text-xs font-medium space-y-1">
                      <span className="font-semibold">Compact Batch Size (turns)</span>
                      <input
                        type="number"
                        min={6}
                        max={30}
                        value={memoryDraft.digest_trigger_turns}
                        onChange={(e) =>
                          setMemoryDraft({ ...memoryDraft, preset: 'custom', digest_trigger_turns: parseInt(e.target.value || '10', 10) })
                        }
                        className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface-2)]"
                        style={{ borderColor: 'var(--border)' }}
                      />
                    </label>
                    <label className="text-xs font-medium space-y-1">
                      <span className="font-semibold">Max Recalled Chunks</span>
                      <input
                        type="number"
                        min={0}
                        max={4}
                        value={memoryDraft.fts_recall_limit}
                        onChange={(e) =>
                          setMemoryDraft({ ...memoryDraft, preset: 'custom', fts_recall_limit: parseInt(e.target.value || '2', 10) })
                        }
                        className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface-2)]"
                        style={{ borderColor: 'var(--border)' }}
                      />
                    </label>
                  </div>
                )}
              </div>

              {/* About You */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold block">
                  About You <span className="font-normal opacity-65">(optional · prompt-cached so you don&apos;t repeat your vibe)</span>
                </label>
                <textarea
                  rows={3}
                  value={aboutMe}
                  onChange={(e) => setAboutMe(e.target.value)}
                  placeholder="Optional: e.g. Software builder who loves philosophy, history, and relaxed late-night banter — keep replies grounded and concise."
                  className="w-full px-3.5 py-2.5 rounded-xl border text-sm bg-[var(--bg-surface-2)]"
                  style={{ borderColor: 'var(--border)' }}
                />
              </div>

              <div className="flex justify-end">
                <button
                  onClick={saveMemory}
                  className="px-5 py-2.5 rounded-xl text-sm font-semibold text-white shadow-md hover:brightness-110"
                  style={{ background: 'linear-gradient(135deg, var(--accent), #f59e0b)' }}
                >
                  Save Memory Settings
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
