import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import {
  ArrowRight,
  BookOpen,
  Brain,
  Download,
  FileText,
  Hand,
  KeyRound,
  MessageSquare,
  Mic,
  MicOff,
  Moon,
  PhoneOff,
  Plus,
  Send,
  Settings,
  Sun,
  Trash2,
  Users,
  Volume2,
  X,
} from 'lucide-react'
import { api } from './api'
import { NewRoomModal } from './components/NewRoomModal'
import { PersonaLibraryModal } from './components/PersonaLibraryModal'
import { SettingsModal } from './components/SettingsModal'
import { DictateButton } from './components/ui/DictateButton'
import { Select } from './components/ui/Select'
import { VoiceOrb } from './components/VoiceOrb'
import { useLiveVoice } from './hooks/useLiveVoice'
import { normalizeVibe, VIBE_OPTIONS } from './vibes'
import type { ActiveLens, MemoryConfig, Message, Persona, Room, RoomMemoryStats, RoomMode, VoiceConfig, VoiceOption, VoiceStatus } from './types'

const PHASE_LABELS: Record<string, string> = {
  idle: 'Ready to talk',
  listening: 'Listening — just speak naturally',
  user_speaking: 'Hearing you…',
  holding: 'Take your time — still listening…',
  transcribing: 'Understanding…',
  thinking: 'Thinking…',
  speaking: 'Speaking… (just talk to interrupt)',
}

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem('fireside-theme')
    if (saved) return saved === 'dark'
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true
  })

  const [hasApiKey, setHasApiKey] = useState(true)
  const [activeProfileName, setActiveProfileName] = useState('')
  const [activeModel, setActiveModel] = useState('')
  const [activeModels, setActiveModels] = useState<string[]>([])
  const [voiceConfig, setVoiceConfig] = useState<VoiceConfig | null>(null)
  const [memoryConfig, setMemoryConfig] = useState<MemoryConfig | null>(null)
  const [activeLens, setActiveLens] = useState<ActiveLens | null>(null)
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | null>(null)
  const [voiceCatalog, setVoiceCatalog] = useState<Record<string, VoiceOption[]>>({})
  const [allPersonas, setAllPersonas] = useState<Persona[]>([])
  const [rooms, setRooms] = useState<Room[]>([])
  const [searchRoom, setSearchRoom] = useState('')

  // Home state (topic is 100% optional!)
  const [homeTopic, setHomeTopic] = useState('')
  const [homeLang, setHomeLang] = useState('english')
  const [homeVibe, setHomeVibe] = useState('candid')

  // Active room state (1-on-1)
  const [currentRoom, setCurrentRoom] = useState<Room | null>(null)
  const [roomPersona, setRoomPersona] = useState<Persona | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [mode, setMode] = useState<RoomMode>('chat')
  const [transcriptOpen, setTranscriptOpen] = useState(false)
  const [streamingText, setStreamingText] = useState('')

  const [inputText, setInputText] = useState('')
  const [thinking, setThinking] = useState(false)
  const [wrappingUp, setWrappingUp] = useState(false)
  const [showWrapUp, setShowWrapUp] = useState(false)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [roomMemStats, setRoomMemStats] = useState<RoomMemoryStats | null>(null)
  const [compacting, setCompacting] = useState(false)
  const [error, setError] = useState('')

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'llm' | 'voice' | 'memory'>('llm')
  const [newRoomOpen, setNewRoomOpen] = useState(false)
  const [newRoomSeed, setNewRoomSeed] = useState('')
  const [personasOpen, setPersonasOpen] = useState(false)

  const currentRoomRef = useRef<Room | null>(null)
  const pendingPrefixRef = useRef('')
  const lastCommittedUtteranceRef = useRef('')
  const transcriptEndRef = useRef<HTMLDivElement | null>(null)
  const drawerEndRef = useRef<HTMLDivElement | null>(null)
  currentRoomRef.current = currentRoom

  // Real-time hands-free Smart Turn v3 + TurnResumed + AEC Barge-in
  const live = useLiveVoice({
    silenceMs: voiceConfig?.silence_ms ?? 950,
    holdMaxMs: voiceConfig?.hold_max_ms ?? 4200,
    smartTurnEnabled: voiceConfig?.smart_turn_enabled ?? true,
    bargeIn: voiceConfig?.barge_in ?? true,
    audioDeviceMode: voiceConfig?.audio_device_mode ?? 'speakers',
    onError: (msg) => setError(msg),
    onTurnResumed: () => {
      if (lastCommittedUtteranceRef.current) {
        pendingPrefixRef.current = [pendingPrefixRef.current, lastCommittedUtteranceRef.current].filter(Boolean).join(' ').trim()
        lastCommittedUtteranceRef.current = ''
      }
      setStreamingText('')
    },
    onUtterance: async (wavBlob, signal) => {
      const room = currentRoomRef.current
      if (!room) return
      setError('')
      const langHint = room.language === 'english' ? 'en' : room.language === 'hindi' ? 'hi' : ''
      const { text } = await api.voiceSTT(wavBlob, langHint, signal)
      if (signal.aborted) return
      const merged = [pendingPrefixRef.current, text.trim()].filter(Boolean).join(' ').trim()
      if (!merged) {
        live.setPhase('listening')
        return
      }
      pendingPrefixRef.current = ''
      lastCommittedUtteranceRef.current = merged

      const { message: userMsg } = await api.postUserMessage(room.id, merged)
      if (signal.aborted) return
      setMessages((prev) => [...prev, userMsg])
      live.setCaption(`You: ${merged}`)
      live.setPhase('thinking')
      setStreamingText('')

      const token = live.beginTurnToken()
      let gotAudio = false
      await api.streamLiveTurn(
        room.id,
        {
          onStart: ({ active_lens }) => {
            if (!signal.aborted && active_lens) setActiveLens(active_lens)
          },
          onDelta: (d) => {
            if (!signal.aborted) setStreamingText((prev) => prev + d)
          },
          onAudio: (chunk) => {
            if (signal.aborted) return
            gotAudio = true
            lastCommittedUtteranceRef.current = ''
            live.enqueueAudio(
              { audio_b64: chunk.audio_b64, mime: chunk.mime, text: chunk.text },
              token,
            )
          },
          onDone: ({ message, room: updatedRoom, active_lens }) => {
            if (signal.aborted) return
            lastCommittedUtteranceRef.current = ''
            setStreamingText('')
            setMessages((prev) => [...prev, message])
            setCurrentRoom(updatedRoom)
            if (active_lens) setActiveLens(active_lens)
            setRooms((prev) => prev.map((r) => (r.id === updatedRoom.id ? updatedRoom : r)))
            if (!gotAudio) live.setCaption(message.display_text)
            live.finishTurnStream(token)
          },
          onError: (err) => {
            if (signal.aborted) return
            setStreamingText('')
            setError(err)
            live.finishTurnStream(token)
            live.setPhase('listening')
          },
        },
        signal,
      )
    },
  })

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    localStorage.setItem('fireside-theme', dark ? 'dark' : 'light')
  }, [dark])

  const refreshBootstrap = useCallback(async () => {
    try {
      const [h, m, p, r, s] = await Promise.all([
        api.health(),
        api.meta(),
        api.listPersonas(),
        api.listRooms(),
        api.settings(),
      ])
      setHasApiKey(h.has_api_key)
      setActiveProfileName(h.active_profile?.name || 'Anthropic Direct')
      setActiveModel(h.active_profile?.default_model || '')
      setActiveModels(h.active_profile?.available_models || [])
      setVoiceStatus(h.voice)
      setVoiceConfig(s.voice)
      setMemoryConfig(s.memory)
      setVoiceCatalog(m.voice_catalog)
      setAllPersonas(p)
      setRooms(r)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    refreshBootstrap()
  }, [refreshBootstrap])

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    drawerEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length, thinking, streamingText])

  useEffect(() => {
    const id = setInterval(async () => {
      try {
        setVoiceStatus(await api.voiceStatus())
      } catch {
        // ignore
      }
    }, 20000)
    return () => clearInterval(id)
  }, [])

  const switchMode = async (nextMode: RoomMode) => {
    setMode(nextMode)
    setError('')
    if (currentRoom) {
      const res = await api.updateRoom(currentRoom.id, { mode: nextMode })
      setCurrentRoom(res.room)
    }
    if (nextMode === 'live') {
      api.voiceWarmup().then(setVoiceStatus).catch(() => {})
      await live.startLive()
    } else {
      live.stopLive()
      setTranscriptOpen(false)
    }
  }

  const openRoom = async (roomId: string) => {
    live.stopLive()
    setError('')
    setShowWrapUp(false)
    setTranscriptOpen(false)
    setActiveLens(null)
    const data = await api.getRoom(roomId)
    setCurrentRoom(data.room)
    setRoomPersona(data.personas[0] || allPersonas[0] || null)
    setMessages(data.messages)
    const initialMode: RoomMode = data.room.mode === 'live' ? 'live' : 'chat'
    setMode(initialMode)
    if (data.room.wrap_up) setShowWrapUp(true)
    if (initialMode === 'live') {
      api.voiceWarmup().then(setVoiceStatus).catch(() => {})
      setTimeout(() => live.startLive(), 150)
    }
  }

  const createRoom = async (payload: {
    topic: string
    mode: RoomMode
    language: string
    spice: string
    turn_length: string
    persona_ids: string[]
    auto_cast: boolean
    cast_count: number
    budget_cap_usd: number
  }) => {
    if (!hasApiKey) {
      setSettingsTab('llm')
      setSettingsOpen(true)
      throw new Error('Add your Anthropic API key in Settings first.')
    }
    const res = await api.createRoom(payload)
    setCurrentRoom(res.room)
    setRoomPersona(res.personas[0] || null)
    setMessages(res.messages)
    setMode(payload.mode)
    setShowWrapUp(false)
    setTranscriptOpen(false)
    setActiveLens(null)
    setHomeTopic('')
    setRooms(await api.listRooms())
    setAllPersonas(await api.listPersonas())

    if (payload.mode === 'live') {
      api.voiceWarmup().then(setVoiceStatus).catch(() => {})
      setTimeout(() => live.startLive(), 150)
    }
  }

  /** Instant 1-click launch from Home Screen (with or without a topic!) */
  const quickLaunch = async (targetMode: RoomMode, personaId?: string) => {
    setError('')
    try {
      const sam = allPersonas.find((p) => p.id === 'sam') || allPersonas[0]
      const pid = personaId || sam?.id
      await createRoom({
        topic: homeTopic.trim(),
        mode: targetMode,
        language: homeLang,
        spice: homeVibe,
        turn_length: 'punchy',
        persona_ids: pid ? [pid] : [],
        auto_cast: false,
        cast_count: 1,
        budget_cap_usd: 1.0,
      })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const handleChatSend = async () => {
    const text = inputText.trim()
    if (!text || !currentRoom || thinking) return
    setInputText('')
    setError('')
    setThinking(true)
    try {
      const { message: userMsg } = await api.postUserMessage(currentRoom.id, text)
      setMessages((prev) => [...prev, userMsg])
      const res = await api.nextTurn(currentRoom.id)
      setMessages((prev) => [...prev, res.message])
      setCurrentRoom(res.room)
      if (res.active_lens) setActiveLens(res.active_lens)
      setRooms((prev) => prev.map((r) => (r.id === res.room.id ? res.room : r)))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setThinking(false)
    }
  }

  const updateRoomField = async (fields: Record<string, unknown>) => {
    if (!currentRoom) return
    const res = await api.updateRoom(currentRoom.id, fields)
    setCurrentRoom(res.room)
    if (res.personas?.[0]) setRoomPersona(res.personas[0])
    setRooms((prev) => prev.map((r) => (r.id === res.room.id ? res.room : r)))
  }

  const handleOpenMemory = async () => {
    if (!currentRoom) return
    setMemoryOpen(true)
    try {
      setRoomMemStats(await api.roomMemory(currentRoom.id))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const handleCompactNow = async () => {
    if (!currentRoom) return
    setCompacting(true)
    setError('')
    try {
      const res = await api.compactRoom(currentRoom.id)
      setRoomMemStats(res.memory)
      setCurrentRoom(res.room)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setCompacting(false)
    }
  }

  const handleWrapUp = async () => {
    if (!currentRoom) return
    setWrappingUp(true)
    setError('')
    try {
      const res = await api.wrapUp(currentRoom.id)
      setCurrentRoom(res.room)
      setShowWrapUp(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setWrappingUp(false)
    }
  }

  const handlePreviewVoice = async (provider: string, voiceId: string) => {
    await live.playOneShot(
      'Hey! Welcome to Fireside. Let us talk through whatever is on your mind.',
      null,
      provider,
      voiceId,
    )
  }

  const filteredRooms = useMemo(() => {
    const q = searchRoom.toLowerCase().trim()
    if (!q) return rooms
    return rooms.filter((r) => r.title.toLowerCase().includes(q) || r.topic.toLowerCase().includes(q))
  }, [rooms, searchRoom])

  const cacheHitPct = useMemo(() => {
    if (!currentRoom) return 0
    const denom = currentRoom.input_tokens + currentRoom.cache_read_tokens + currentRoom.cache_write_tokens
    return denom ? Math.round((currentRoom.cache_read_tokens / denom) * 100) : 0
  }, [currentRoom])

  // Put built-in core roster first on Home screen, then user's custom personas
  const homePersonas = useMemo(() => {
    const builtins = allPersonas.filter((p) => p.is_builtin)
    const customs = allPersonas.filter((p) => !p.is_builtin)
    return [...builtins, ...customs].slice(0, 8)
  }, [allPersonas])

  return (
    <div className="h-screen w-screen flex overflow-hidden" style={{ background: 'var(--bg-app)', color: 'var(--text)' }}>
      {/* Sidebar */}
      <aside
        className="w-[260px] shrink-0 flex flex-col border-r"
        style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}
      >
        <div className="px-4 pt-5 pb-3.5 flex items-center justify-between">
          <button
            onClick={() => {
              live.stopLive()
              setCurrentRoom(null)
              setTranscriptOpen(false)
            }}
            className="flex items-center gap-2.5 text-left group"
          >
            <img src="/logo.svg" alt="Fireside" className="w-9 h-9 rounded-xl shadow-md transition group-hover:scale-105" />
            <div>
              <div className="font-extrabold text-[15px] tracking-tight leading-none">Fireside</div>
              <div className="text-[10px] font-medium mt-1" style={{ color: 'var(--text-muted)' }}>
                1-on-1 Voice Companion
              </div>
            </div>
          </button>
          <button
            onClick={() => setDark((d) => !d)}
            className="p-2 rounded-xl border transition hover:scale-105"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
            title={dark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          >
            {dark ? <Sun size={15} className="text-amber-400" /> : <Moon size={15} className="text-violet-600" />}
          </button>
        </div>

        <div className="px-3 pb-3">
          <button
            onClick={() => {
              setNewRoomSeed(homeTopic)
              setNewRoomOpen(true)
            }}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-semibold text-white shadow-md transition hover:brightness-110"
            style={{ background: 'linear-gradient(135deg, var(--accent), #f59e0b)' }}
          >
            <Plus size={16} /> New Conversation
          </button>
        </div>

        <div className="px-3 pb-2">
          <input
            value={searchRoom}
            onChange={(e) => setSearchRoom(e.target.value)}
            placeholder="Search conversations…"
            className="w-full px-3 py-1.5 rounded-lg text-xs border bg-[var(--bg-surface)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
            style={{ borderColor: 'var(--border)' }}
          />
        </div>

        <div className="flex-1 overflow-y-auto px-2 space-y-1">
          {filteredRooms.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              No sessions yet.
              <br />
              Pick a partner to start talking.
            </div>
          ) : (
            filteredRooms.map((r) => {
              const active = currentRoom?.id === r.id
              return (
                <div
                  key={r.id}
                  onClick={() => openRoom(r.id)}
                  className={`group flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl cursor-pointer transition ${
                    active ? 'bg-[var(--bg-surface)] shadow-sm ring-1 ring-[var(--accent)]' : 'hover:bg-black/5 dark:hover:bg-white/5'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{r.title}</div>
                    <div className="text-[10px] mt-0.5 capitalize" style={{ color: 'var(--text-muted)' }}>
                      {r.mode === 'live' ? 'Live' : 'Chat'} · {r.language} · ${r.spend_usd.toFixed(3)}
                    </div>
                  </div>
                  <button
                    onClick={async (e) => {
                      e.stopPropagation()
                      await api.deleteRoom(r.id)
                      setRooms((prev) => prev.filter((x) => x.id !== r.id))
                      if (currentRoom?.id === r.id) {
                        live.stopLive()
                        setCurrentRoom(null)
                      }
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded text-rose-500 hover:bg-rose-500/10 transition"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              )
            })
          )}
        </div>

        <div className="p-3 border-t space-y-2" style={{ borderColor: 'var(--border)' }}>
          <div
            className="flex items-center justify-between px-3 py-2 rounded-xl border text-[11px]"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  voiceStatus?.state === 'ready'
                    ? 'bg-emerald-500'
                    : voiceStatus?.state === 'warming'
                      ? 'bg-amber-400 animate-pulse'
                      : 'bg-zinc-400'
                }`}
              />
              <span className="truncate font-medium">
                {voiceStatus?.uses_local ? `Local · ${voiceStatus.state}` : 'Cloud Voice Ready'}
              </span>
            </div>
            {voiceStatus?.uses_local && (
              <button
                onClick={async () => {
                  const st = voiceStatus.state === 'ready' ? await api.voiceSleep() : await api.voiceWarmup()
                  setVoiceStatus(st)
                }}
                className="text-[10px] font-bold text-[var(--accent-2)] hover:underline shrink-0"
              >
                {voiceStatus.state === 'ready' ? 'Sleep' : 'Warm'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              onClick={() => setPersonasOpen(true)}
              className="flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-medium border bg-[var(--bg-surface)] hover:border-[var(--accent)] transition"
              style={{ borderColor: 'var(--border)' }}
            >
              <Users size={13} /> Personas
            </button>
            <button
              onClick={() => {
                setSettingsTab('llm')
                setSettingsOpen(true)
              }}
              className="flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-medium border bg-[var(--bg-surface)] hover:border-[var(--accent)] transition"
              style={{ borderColor: 'var(--border)' }}
            >
              <Settings size={13} /> Settings
            </button>
          </div>
          <div className="text-[10px] text-center truncate" style={{ color: 'var(--text-muted)' }}>
            {activeProfileName} {activeModel ? `· ${activeModel.split('-').slice(0, 3).join('-')}` : ''}
          </div>
        </div>
      </aside>

      {/* Main */}
      <main className="flex-1 flex flex-col min-w-0 relative">
        {!hasApiKey && (
          <div className="px-6 py-2.5 flex items-center justify-between gap-3 bg-gradient-to-r from-orange-500/20 via-amber-500/15 to-rose-500/20 border-b border-orange-400/30">
            <div className="flex items-center gap-2 text-xs font-medium">
              <KeyRound size={14} style={{ color: 'var(--accent)' }} />
              <span>Add your Anthropic API key in Settings to start talking.</span>
            </div>
            <button
              onClick={() => {
                setSettingsTab('llm')
                setSettingsOpen(true)
              }}
              className="px-3 py-1 rounded-lg text-xs font-bold text-white"
              style={{ background: 'var(--accent)' }}
            >
              Add Key
            </button>
          </div>
        )}

        {!currentRoom ? (
          /* Clean Dynamic Home Screen — Instant Launch + Live Persona Roster + Recent Chats */
          <div className="flex-1 overflow-y-auto px-6 py-9 sm:px-10">
            <div className="w-full max-w-4xl mx-auto space-y-9">
              {error && (
                <div className="text-xs px-3.5 py-2.5 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/20">
                  {error}
                </div>
              )}

              {/* Hero */}
              <div
                className="relative overflow-hidden rounded-[28px] border p-7 sm:p-9 shadow-xl"
                style={{ background: 'var(--hero-gradient)', borderColor: 'var(--border)' }}
              >
                <div className="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full blur-3xl opacity-30" style={{ background: 'var(--accent)' }} />
                <div className="pointer-events-none absolute -bottom-24 -left-24 w-64 h-64 rounded-full blur-3xl opacity-25" style={{ background: 'var(--accent-3)' }} />

                <div className="relative flex flex-col items-center text-center space-y-5">
                  <img src="/logo.svg" alt="Fireside logo" className="w-16 h-16 rounded-[18px] shadow-2xl ring-1 ring-white/20" />
                  <div className="space-y-2 max-w-xl">
                    <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight leading-[1.12]">
                      Just talk it out,{' '}
                      <span
                        className="bg-clip-text text-transparent"
                        style={{ backgroundImage: 'linear-gradient(90deg, var(--accent), #f59e0b, var(--accent-3))' }}
                      >
                        your way.
                      </span>
                    </h1>
                    <p className="text-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      Jump straight into a casual chat or real-time voice talk — no topic required. English, Hindi &amp; Hinglish.
                    </p>
                  </div>

                  {/* Unified Optional Composer with Dictation Audiograph + Generous Dropdowns + Direct Chat/Live CTAs */}
                  <div
                    className="w-full max-w-2xl rounded-2xl border p-2.5 shadow-lg space-y-2.5"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        value={homeTopic}
                        onChange={(e) => setHomeTopic(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') quickLaunch('chat')
                        }}
                        placeholder="Optional: type or dictate a topic — or leave blank to just talk…"
                        className="flex-1 px-3 py-2 text-sm bg-transparent focus:outline-none min-w-0"
                      />
                      <DictateButton
                        size="sm"
                        language={homeLang}
                        onTranscript={(spoken) => setHomeTopic((prev) => (prev ? `${prev} ${spoken}` : spoken))}
                        onError={setError}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t" style={{ borderColor: 'var(--border)' }}>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="w-[116px]">
                          <Select
                            size="sm"
                            searchable={false}
                            value={homeLang}
                            onChange={setHomeLang}
                            minMenuWidth={170}
                            options={[
                              { value: 'english', label: 'English' },
                              { value: 'hinglish', label: 'Hinglish' },
                              { value: 'hindi', label: 'Hindi' },
                              { value: 'mixed', label: 'Mixed Flow' },
                            ]}
                          />
                        </div>
                        <div className="w-[164px]">
                          <Select
                            size="sm"
                            searchable={false}
                            value={homeVibe}
                            onChange={setHomeVibe}
                            minMenuWidth={280}
                            options={VIBE_OPTIONS}
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => quickLaunch('chat')}
                          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border bg-[var(--bg-surface-2)] hover:border-[var(--accent)] transition whitespace-nowrap"
                          style={{ borderColor: 'var(--border)' }}
                        >
                          <MessageSquare size={13} style={{ color: 'var(--accent)' }} /> Start Chat
                        </button>
                        <button
                          onClick={() => quickLaunch('live')}
                          className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white shadow-md transition hover:brightness-110 whitespace-nowrap"
                          style={{ background: 'linear-gradient(135deg, var(--accent-2), #3b82f6)' }}
                        >
                          <Mic size={13} /> Go Live
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Dynamic Persona Launcher (Zero hardcoded static topics!) */}
              <div className="space-y-3.5">
                <div className="flex items-center justify-between px-1">
                  <div>
                    <h2 className="text-sm font-bold tracking-tight">Who do you feel like talking to?</h2>
                    <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      Pick any partner to jump straight into Chat or Live Voice using your chosen language &amp; vibe.
                    </p>
                  </div>
                  <button
                    onClick={() => setPersonasOpen(true)}
                    className="text-xs font-semibold text-[var(--accent)] hover:underline whitespace-nowrap"
                  >
                    + Create Persona
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {homePersonas.map((p) => (
                    <div
                      key={p.id}
                      className="p-4 rounded-2xl border flex items-center justify-between gap-3.5 transition hover:border-[var(--accent)]/50 hover:shadow-md"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className="w-11 h-11 rounded-2xl flex items-center justify-center text-xl shrink-0 shadow-sm"
                          style={{ background: p.avatar_color }}
                        >
                          {p.emoji}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold truncate">{p.name}</span>
                            <span className="text-[11px] font-medium truncate" style={{ color: p.avatar_color }}>
                              {p.role}
                            </span>
                          </div>
                          <p className="text-xs mt-0.5 line-clamp-1" style={{ color: 'var(--text-muted)' }}>
                            {p.stance_hint}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => quickLaunch('chat', p.id)}
                          className="px-2.5 py-1.5 rounded-xl border text-xs font-semibold bg-[var(--bg-surface-2)] hover:border-[var(--accent)] transition flex items-center gap-1"
                          style={{ borderColor: 'var(--border)' }}
                          title={`Chat with ${p.name}`}
                        >
                          <MessageSquare size={12} /> Chat
                        </button>
                        <button
                          onClick={() => quickLaunch('live', p.id)}
                          className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-white transition hover:brightness-110 flex items-center gap-1 shadow-sm"
                          style={{ background: 'var(--accent-2)' }}
                          title={`Live voice with ${p.name}`}
                        >
                          <Mic size={12} /> Live
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Recent Rooms Strip */}
              {rooms.length > 0 && (
                <div className="space-y-3">
                  <span className="text-[11px] font-bold uppercase tracking-wider px-1 block" style={{ color: 'var(--text-muted)' }}>
                    Pick Up Where You Left Off
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {rooms.slice(0, 3).map((r) => (
                      <button
                        key={r.id}
                        onClick={() => openRoom(r.id)}
                        className="text-left p-4 rounded-2xl border transition hover:-translate-y-0.5 hover:border-[var(--accent)] hover:shadow-md group"
                        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold truncate">{r.title}</span>
                          <ArrowRight size={13} className="shrink-0 opacity-0 group-hover:opacity-100 transition text-[var(--accent)]" />
                        </div>
                        <div className="text-[11px] mt-1.5 capitalize flex items-center gap-2" style={{ color: 'var(--text-muted)' }}>
                          <span>{r.mode === 'live' ? 'Live' : 'Chat'}</span>
                          <span>·</span>
                          <span>{r.language}</span>
                          <span>·</span>
                          <span>${r.spend_usd.toFixed(3)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Active 1-on-1 Session */
          <>
            <header
              className="px-5 py-3 border-b flex flex-wrap items-center justify-between gap-3 z-20"
              style={{ background: 'var(--bg-glass)', borderColor: 'var(--border)', backdropFilter: 'blur(12px)' }}
            >
              <div className="flex items-center gap-3 min-w-0">
                {roomPersona && (
                  <div
                    className="w-9 h-9 rounded-full flex items-center justify-center text-lg shadow-sm shrink-0"
                    style={{ background: roomPersona.avatar_color }}
                  >
                    {roomPersona.emoji}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm truncate">{roomPersona?.name || 'Partner'}</span>
                    <span className="text-[11px] truncate hidden sm:inline" style={{ color: 'var(--text-muted)' }}>
                      {roomPersona?.role}
                    </span>
                  </div>
                  <div className="text-[11px] flex items-center gap-2 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    <span>${currentRoom.spend_usd.toFixed(4)}</span>
                    {cacheHitPct > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-semibold">
                        {cacheHitPct}% cached
                      </span>
                    )}
                    {(memoryConfig?.show_adaptive_lens_badge ?? true) && activeLens && (activeLens.label || activeLens.vulnerable) && (
                      <span
                        className="px-1.5 py-0.5 rounded-full font-semibold"
                        style={{
                          background: activeLens.vulnerable ? 'rgba(236, 72, 153, 0.14)' : `${activeLens.color || '#a855f7'}22`,
                          color: activeLens.vulnerable ? '#ec4899' : activeLens.color || 'var(--accent-3)',
                        }}
                        title={`Auto-adapted locally (${activeLens.engine || 'onnx'}, ${activeLens.latency_ms ?? 0}ms, 0 extra tokens)`}
                      >
                        ✦ {activeLens.vulnerable ? 'Listening softly' : activeLens.label}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex p-0.5 rounded-xl border" style={{ background: 'var(--pill-bg)', borderColor: 'var(--border)' }}>
                  <button
                    onClick={() => switchMode('chat')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                      mode === 'chat' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-sm' : 'opacity-65 hover:opacity-100'
                    }`}
                  >
                    <MessageSquare size={13} /> Chat
                  </button>
                  <button
                    onClick={() => switchMode('live')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                      mode === 'live' ? 'bg-[var(--bg-surface)] text-[var(--accent-2)] shadow-sm' : 'opacity-65 hover:opacity-100'
                    }`}
                  >
                    <Mic size={13} /> Live
                  </button>
                </div>

                <div className="w-[122px] hidden lg:block">
                  <Select
                    size="sm"
                    value={roomPersona?.id || ''}
                    onChange={(pid) => updateRoomField({ persona_ids: [pid] })}
                    options={allPersonas.map((p) => ({ value: p.id, label: `${p.emoji} ${p.name}`, sublabel: p.role }))}
                    minMenuWidth={240}
                    align="right"
                  />
                </div>

                <div className="w-[144px] hidden md:block">
                  <Select
                    size="sm"
                    searchable={false}
                    value={normalizeVibe(currentRoom.spice)}
                    onChange={(v) => updateRoomField({ spice: v })}
                    minMenuWidth={270}
                    align="right"
                    options={VIBE_OPTIONS}
                  />
                </div>

                <div className="w-[96px]">
                  <Select
                    size="sm"
                    searchable={false}
                    value={currentRoom.language}
                    onChange={(v) => updateRoomField({ language: v })}
                    minMenuWidth={160}
                    align="right"
                    options={[
                      { value: 'english', label: 'English' },
                      { value: 'hinglish', label: 'Hinglish' },
                      { value: 'hindi', label: 'Hindi' },
                      { value: 'mixed', label: 'Mixed' },
                    ]}
                  />
                </div>

                {mode === 'live' && (
                  <button
                    onClick={() => setTranscriptOpen((v) => !v)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition ${
                      transcriptOpen ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent-glow)]' : 'bg-[var(--bg-surface)]'
                    }`}
                    style={transcriptOpen ? undefined : { borderColor: 'var(--border)' }}
                  >
                    <FileText size={13} /> Transcript
                  </button>
                )}

                <button
                  onClick={handleOpenMemory}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold bg-[var(--bg-surface)] hover:border-[var(--accent)]"
                  style={{ borderColor: 'var(--border)' }}
                  title="Inspect this conversation's private memory & compacted episodes"
                >
                  <Brain size={12} /> Memory
                </button>
                <button
                  onClick={handleWrapUp}
                  disabled={wrappingUp || messages.length === 0}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-violet-500/15 text-violet-700 dark:text-violet-300 hover:bg-violet-500/25 disabled:opacity-50"
                >
                  <BookOpen size={12} /> {wrappingUp ? '…' : 'Wrap Up'}
                </button>
                <a
                  href={`/api/rooms/${currentRoom.id}/export`}
                  className="p-1.5 rounded-lg border bg-[var(--bg-surface)] hover:border-[var(--accent)]"
                  style={{ borderColor: 'var(--border)' }}
                  title="Export Markdown"
                >
                  <Download size={13} />
                </a>
              </div>
            </header>

            {error && (
              <div className="mx-5 mt-3 text-xs px-3 py-2 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/20 z-20">
                {error}
              </div>
            )}

            {mode === 'live' ? (
              /* LIVE VOICE PRESENCE STAGE */
              <div className="flex-1 flex relative overflow-hidden">
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none">
                  <div className="space-y-2 mb-6">
                    <div className="text-xs font-bold uppercase tracking-widest" style={{ color: 'var(--text-muted)' }}>
                      {currentRoom.title}
                    </div>
                    <h2 className="text-2xl font-extrabold tracking-tight">
                      {roomPersona?.emoji} {roomPersona?.name}
                    </h2>
                  </div>

                  <div className="relative flex items-center justify-center my-2">
                    <VoiceOrb
                      phase={live.phase}
                      energy={live.energy}
                      accentColor={roomPersona?.avatar_color || '#ff7a59'}
                      size={270}
                    />
                  </div>

                  <div
                    className={`mt-4 inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-semibold border transition ${
                      live.phase === 'user_speaking'
                        ? 'bg-teal-500/15 text-teal-600 dark:text-teal-300 border-teal-400/30'
                        : live.phase === 'holding'
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-400/30'
                          : live.phase === 'thinking' || live.phase === 'transcribing'
                            ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300 border-violet-400/30'
                            : live.phase === 'speaking'
                              ? 'bg-orange-500/15 text-orange-600 dark:text-orange-300 border-orange-400/30'
                              : 'bg-[var(--bg-surface)]'
                    }`}
                    style={live.phase === 'listening' || live.phase === 'idle' ? { borderColor: 'var(--border)' } : undefined}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        live.muted
                          ? 'bg-zinc-400'
                          : live.phase === 'user_speaking'
                            ? 'bg-teal-400 animate-pulse'
                            : live.phase === 'holding'
                              ? 'bg-amber-400 animate-pulse'
                              : live.phase === 'speaking'
                                ? 'bg-orange-400 animate-pulse'
                                : live.phase === 'thinking' || live.phase === 'transcribing'
                                  ? 'bg-violet-400 animate-pulse'
                                  : 'bg-emerald-400'
                      }`}
                    />
                    {live.muted ? 'Mic muted' : PHASE_LABELS[live.phase] || 'Ready'}
                  </div>

                  <p className="mt-5 max-w-lg min-h-[2.8rem] text-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    {live.phase === 'thinking' && streamingText
                      ? streamingText
                      : live.caption || 'Speak naturally — when you pause, they reply automatically.'}
                  </p>

                  <div className="mt-10 flex items-center gap-4">
                    <button
                      onClick={live.toggleMute}
                      className={`w-14 h-14 rounded-full flex items-center justify-center border shadow-lg transition hover:scale-105 ${
                        live.muted ? 'bg-rose-500 text-white border-transparent' : 'bg-[var(--bg-surface)]'
                      }`}
                      style={live.muted ? undefined : { borderColor: 'var(--border)' }}
                      title={live.muted ? 'Unmute mic' : 'Mute mic'}
                    >
                      {live.muted ? <MicOff size={22} /> : <Mic size={22} />}
                    </button>

                    {live.phase === 'speaking' && (
                      <button
                        onClick={live.interruptNow}
                        className="w-14 h-14 rounded-full flex items-center justify-center bg-amber-500 text-white shadow-lg transition hover:scale-105"
                        title="Interrupt"
                      >
                        <Hand size={22} />
                      </button>
                    )}

                    <button
                      onClick={() => switchMode('chat')}
                      className="w-14 h-14 rounded-full flex items-center justify-center bg-rose-500/90 hover:bg-rose-500 text-white shadow-lg transition hover:scale-105"
                      title="End Live & switch to Chat"
                    >
                      <PhoneOff size={22} />
                    </button>
                  </div>
                </div>

                {transcriptOpen && (
                  <aside
                    className="w-[340px] max-w-[90vw] border-l flex flex-col shadow-2xl z-10"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                  >
                    <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border)' }}>
                      <span className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                        Live Transcript
                      </span>
                      <button onClick={() => setTranscriptOpen(false)} className="p-1 rounded-lg hover:bg-black/10 dark:hover:bg-white/10">
                        <X size={15} />
                      </button>
                    </div>
                    <div className="flex-1 overflow-y-auto p-4 space-y-3">
                      {messages.map((m) => (
                        <div key={m.id} className={`flex flex-col ${m.speaker_type === 'user' ? 'items-end' : 'items-start'}`}>
                          <span className="text-[10px] font-semibold mb-1 opacity-60">{m.speaker_name}</span>
                          <div
                            className={`max-w-[90%] px-3 py-2 rounded-2xl text-xs leading-relaxed ${
                              m.speaker_type === 'user' ? 'text-white' : 'border'
                            }`}
                            style={
                              m.speaker_type === 'user'
                                ? { background: 'var(--accent)' }
                                : { background: 'var(--bg-surface-2)', borderColor: 'var(--border)' }
                            }
                          >
                            {m.display_text}
                          </div>
                        </div>
                      ))}
                      {streamingText && (
                        <div className="flex flex-col items-start">
                          <span className="text-[10px] font-semibold mb-1 opacity-60">{roomPersona?.name}</span>
                          <div
                            className="max-w-[90%] px-3 py-2 rounded-2xl text-xs leading-relaxed border opacity-85"
                            style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border)' }}
                          >
                            {streamingText}
                          </div>
                        </div>
                      )}
                      <div ref={drawerEndRef} />
                    </div>
                  </aside>
                )}
              </div>
            ) : (
              /* SIMPLE 1-ON-1 CHAT MODE WITH INLINE DICTATION AUDIOGRAPH */
              <>
                <div className="flex-1 overflow-y-auto px-5 py-6">
                  <div className="max-w-3xl mx-auto space-y-4">
                    {showWrapUp && currentRoom.wrap_up && (
                      <div
                        className="p-5 rounded-2xl border shadow-md"
                        style={{ background: 'var(--hero-gradient)', borderColor: 'var(--border)' }}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--accent)' }}>
                            What You Learned · Wrap Up
                          </span>
                          <button onClick={() => setShowWrapUp(false)} className="text-xs underline opacity-70">Hide</button>
                        </div>
                        <div className="text-sm prose-fireside leading-relaxed">
                          <ReactMarkdown>{currentRoom.wrap_up}</ReactMarkdown>
                        </div>
                      </div>
                    )}

                    {messages.length === 0 && (
                      <div className="text-center py-16 space-y-3">
                        <div
                          className="w-16 h-16 mx-auto rounded-full flex items-center justify-center text-3xl shadow-lg"
                          style={{ background: roomPersona?.avatar_color || 'var(--accent)' }}
                        >
                          {roomPersona?.emoji || '☕'}
                        </div>
                        <div className="text-base font-bold">{roomPersona?.name}</div>
                        <div className="text-xs max-w-md mx-auto" style={{ color: 'var(--text-muted)' }}>
                          {currentRoom.topic || roomPersona?.stance_hint}
                        </div>
                        <p className="text-xs pt-2 opacity-65">
                          Type or dictate below, or tap <strong>Go Live</strong> for hands-free voice chat.
                        </p>
                      </div>
                    )}

                    {messages.map((m) => {
                      const isUser = m.speaker_type === 'user'
                      return (
                        <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                          <div
                            className={`max-w-[80%] rounded-2xl px-4 py-3 border shadow-sm ${
                              isUser ? 'text-white border-transparent' : 'bg-[var(--bg-surface)]'
                            }`}
                            style={
                              isUser
                                ? { background: 'linear-gradient(135deg, var(--accent), #f59e0b)' }
                                : { borderColor: 'var(--border)' }
                            }
                          >
                            {!isUser && (
                              <div className="flex items-center justify-between gap-4 mb-1">
                                <span className="text-xs font-bold" style={{ color: roomPersona?.avatar_color || 'var(--accent)' }}>
                                  {m.speaker_name}
                                </span>
                                <button
                                  onClick={() =>
                                    live
                                      .playOneShot(m.speech_text || m.display_text, m.persona_id)
                                      .catch((e) => setError((e as Error).message))
                                  }
                                  className="p-1 rounded-md opacity-55 hover:opacity-100 hover:bg-black/10 dark:hover:bg-white/10"
                                  title="Listen"
                                >
                                  <Volume2 size={13} />
                                </button>
                              </div>
                            )}
                            <div className="text-sm leading-relaxed whitespace-pre-wrap">{m.display_text}</div>
                          </div>
                        </div>
                      )
                    })}

                    {thinking && (
                      <div className="flex justify-start">
                        <div
                          className="px-4 py-2.5 rounded-2xl border text-xs italic bg-[var(--bg-surface)]"
                          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                        >
                          {roomPersona?.name} is typing…
                        </div>
                      </div>
                    )}
                    <div ref={transcriptEndRef} />
                  </div>
                </div>

                <div className="p-4 border-t" style={{ background: 'var(--bg-glass)', borderColor: 'var(--border)' }}>
                  <div className="max-w-3xl mx-auto flex items-center gap-2">
                    <DictateButton
                      language={currentRoom.language}
                      disabled={thinking}
                      onTranscript={(spoken) => setInputText((prev) => (prev ? `${prev} ${spoken}` : spoken))}
                      onError={setError}
                    />
                    <input
                      value={inputText}
                      onChange={(e) => setInputText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault()
                          handleChatSend()
                        }
                      }}
                      placeholder={`Message ${roomPersona?.name || 'your partner'}…`}
                      className="flex-1 px-4 py-3 rounded-2xl border text-sm bg-[var(--bg-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                      style={{ borderColor: 'var(--border)' }}
                    />
                    <button
                      onClick={handleChatSend}
                      disabled={!inputText.trim() || thinking}
                      className="w-11 h-11 rounded-2xl flex items-center justify-center text-white shadow-md disabled:opacity-40 transition hover:brightness-110"
                      style={{ background: 'var(--accent)' }}
                      title="Send"
                    >
                      <Send size={17} />
                    </button>
                    <button
                      onClick={() => switchMode('live')}
                      className="h-11 px-3.5 rounded-2xl flex items-center gap-1.5 text-xs font-bold text-white shadow-md transition hover:brightness-110 whitespace-nowrap"
                      style={{ background: 'var(--accent-2)' }}
                      title="Switch to hands-free Live Voice"
                    >
                      <Mic size={15} /> Go Live
                    </button>
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </main>

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        voiceCatalog={voiceCatalog}
        onClose={() => setSettingsOpen(false)}
        onUpdated={(vs) => {
          if (vs) setVoiceStatus(vs)
          refreshBootstrap()
        }}
      />

      {memoryOpen && currentRoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4">
          <div
            className="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-3xl border shadow-2xl overflow-hidden"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
              <div>
                <h2 className="text-base font-bold flex items-center gap-2"><Brain size={16} style={{ color: 'var(--accent-3)' }} /> Conversation Memory</h2>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Strictly private to &ldquo;{currentRoom.title}&rdquo; — never shared across conversations.
                </p>
              </div>
              <button onClick={() => setMemoryOpen(false)} className="p-2 rounded-xl hover:bg-black/10 dark:hover:bg-white/10">
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {roomMemStats ? (
                <>
                  <div className="grid grid-cols-3 gap-2.5 text-center">
                    <div className="p-3 rounded-2xl border bg-[var(--bg-surface-2)]" style={{ borderColor: 'var(--border)' }}>
                      <div className="text-lg font-extrabold">{roomMemStats.hot_window_size}/{roomMemStats.hot_window_limit}</div>
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Working Window</div>
                    </div>
                    <div className="p-3 rounded-2xl border bg-[var(--bg-surface-2)]" style={{ borderColor: 'var(--border)' }}>
                      <div className="text-lg font-extrabold">{roomMemStats.episodes.length}</div>
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Compacted Episodes</div>
                    </div>
                    <div className="p-3 rounded-2xl border bg-[var(--bg-surface-2)]" style={{ borderColor: 'var(--border)' }}>
                      <div className="text-lg font-extrabold text-emerald-500">${roomMemStats.cache_savings_usd.toFixed(4)}</div>
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Prompt-Cache Saved</div>
                    </div>
                  </div>

                  <div className="p-4 rounded-2xl border space-y-2" style={{ borderColor: 'var(--border)', background: 'var(--bg-surface-2)' }}>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                        Active Session State Card (Cached)
                      </span>
                      <button
                        onClick={handleCompactNow}
                        disabled={compacting || roomMemStats.total_messages <= 4}
                        className="text-xs font-semibold px-3 py-1 rounded-lg text-white disabled:opacity-40"
                        style={{ background: 'var(--accent-3)' }}
                      >
                        {compacting ? 'Compacting…' : 'Compact Older Turns Now'}
                      </button>
                    </div>
                    <p className="text-xs leading-relaxed whitespace-pre-wrap" style={{ color: roomMemStats.digest ? 'var(--text)' : 'var(--text-muted)' }}>
                      {roomMemStats.digest || `No compaction needed yet (${roomMemStats.total_messages} messages total — auto-compacts once older turns outside the working window reach ${roomMemStats.compact_trigger}).`}
                    </p>
                  </div>

                  {roomMemStats.episodes.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                        Immutable Episode Archive ({roomMemStats.episodes.length})
                      </div>
                      {roomMemStats.episodes.map((ep) => (
                        <div key={ep.id} className="p-3.5 rounded-2xl border bg-[var(--bg-surface-2)] space-y-1" style={{ borderColor: 'var(--border)' }}>
                          <div className="text-xs font-bold text-[var(--accent)]">{ep.topic_tag}</div>
                          <div className="text-xs leading-relaxed">{ep.summary}</div>
                          {ep.key_facts && (
                            <div className="text-[11px] pt-1" style={{ color: 'var(--text-muted)' }}>
                              <strong>Facts:</strong> {ep.key_facts}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs opacity-60">Loading memory state…</p>
              )}
            </div>
          </div>
        </div>
      )}

      <NewRoomModal
        open={newRoomOpen}
        initialTopic={newRoomSeed}
        initialLanguage={homeLang}
        initialVibe={homeVibe}
        personas={allPersonas}
        onClose={() => setNewRoomOpen(false)}
        onCreate={createRoom}
      />

      <PersonaLibraryModal
        open={personasOpen}
        personas={allPersonas}
        voiceCatalog={voiceCatalog}
        defaultTtsProvider={voiceStatus?.tts_provider || 'cloud_edge_tts'}
        availableModels={activeModels}
        onClose={() => setPersonasOpen(false)}
        onChanged={async () => setAllPersonas(await api.listPersonas())}
        onPreviewVoice={handlePreviewVoice}
      />
    </div>
  )
}
