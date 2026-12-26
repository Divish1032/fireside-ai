import { useEffect, useState } from 'react'
import { Flame, MessageSquare, Mic, X } from 'lucide-react'
import { VIBE_OPTIONS } from '../vibes'
import { DictateButton } from './ui/DictateButton'
import { Select } from './ui/Select'
import type { Persona, RoomMode } from '../types'

interface Props {
  open: boolean
  initialTopic?: string
  initialLanguage?: string
  initialVibe?: string
  personas: Persona[]
  onClose: () => void
  onCreate: (payload: {
    topic: string
    mode: RoomMode
    language: string
    spice: string
    turn_length: string
    persona_ids: string[]
    auto_cast: boolean
    cast_count: number
    budget_cap_usd: number
  }) => Promise<void>
}

export function NewRoomModal({
  open,
  initialTopic = '',
  initialLanguage = 'english',
  initialVibe = 'candid',
  personas,
  onClose,
  onCreate,
}: Props) {
  const [topic, setTopic] = useState(initialTopic)
  const [mode, setMode] = useState<RoomMode>('live')
  const [language, setLanguage] = useState(initialLanguage)
  const [vibe, setVibe] = useState(initialVibe)
  const [autoCast, setAutoCast] = useState(false)
  const [selectedId, setSelectedId] = useState<string>('')
  const [budgetCap, setBudgetCap] = useState(1.0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (open) {
      setTopic(initialTopic)
      setLanguage(initialLanguage)
      setVibe(initialVibe)
      if (!selectedId && personas.length) {
        const sam = personas.find((p) => p.id === 'sam') || personas[0]
        setSelectedId(sam.id)
      }
      setError('')
    }
  }, [open, initialTopic, initialLanguage, initialVibe, personas, selectedId])

  if (!open) return null

  const handleSubmit = async () => {
    setBusy(true)
    setError('')
    try {
      const sam = personas.find((p) => p.id === 'sam') || personas[0]
      await onCreate({
        topic: topic.trim(),
        mode,
        language,
        spice: vibe,
        turn_length: 'punchy',
        persona_ids: autoCast && topic.trim() ? [] : [selectedId || sam?.id].filter(Boolean),
        auto_cast: autoCast && Boolean(topic.trim()),
        cast_count: 1,
        budget_cap_usd: budgetCap,
      })
      setTopic('')
      onClose()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4">
      <div
        className="w-full max-w-xl rounded-3xl border shadow-2xl overflow-hidden"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2.5">
            <img src="/logo.svg" alt="Fireside" className="w-7 h-7 rounded-lg" />
            <h2 className="text-lg font-bold tracking-tight">New Conversation</h2>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl hover:bg-black/10 dark:hover:bg-white/10">
            <X size={18} />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[78vh] overflow-y-auto">
          {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-500/15 text-rose-500">{error}</div>}

          {/* Optional Topic with Dictation + Live Audiograph */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Topic or opening thought <span className="font-normal normal-case opacity-75">(optional — leave blank for casual chat)</span>
              </label>
            </div>
            <div className="flex items-start gap-2">
              <textarea
                rows={2}
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="Type, dictate with the mic, or leave empty to just talk…"
                className="flex-1 px-4 py-3 rounded-2xl border text-sm bg-[var(--bg-surface-2)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                style={{ borderColor: 'var(--border)' }}
              />
              <div className="pt-1 shrink-0">
                <DictateButton
                  language={language}
                  onTranscript={(spoken) => setTopic((prev) => (prev ? `${prev} ${spoken}` : spoken))}
                  onError={setError}
                />
              </div>
            </div>
          </div>

          {/* Two Modes */}
          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={() => setMode('chat')}
              className={`p-3.5 rounded-2xl border text-left transition flex items-center gap-3 ${
                mode === 'chat' ? 'ring-2 ring-[var(--accent)] border-[var(--accent)] bg-[var(--accent-glow)]' : 'bg-[var(--bg-surface-2)] hover:border-[var(--accent)]/50'
              }`}
              style={mode === 'chat' ? undefined : { borderColor: 'var(--border)' }}
            >
              <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-[var(--accent)]/15 text-[var(--accent)]">
                <MessageSquare size={18} />
              </div>
              <div>
                <div className="text-sm font-bold">Chat</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>1-on-1 typing</div>
              </div>
            </button>
            <button
              onClick={() => setMode('live')}
              className={`p-3.5 rounded-2xl border text-left transition flex items-center gap-3 ${
                mode === 'live' ? 'ring-2 ring-[var(--accent-2)] border-[var(--accent-2)] bg-teal-500/10' : 'bg-[var(--bg-surface-2)] hover:border-[var(--accent-2)]/50'
              }`}
              style={mode === 'live' ? undefined : { borderColor: 'var(--border)' }}
            >
              <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-teal-500/15 text-[var(--accent-2)]">
                <Mic size={18} />
              </div>
              <div>
                <div className="text-sm font-bold">Live Voice</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Hands-free real-time</div>
              </div>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold block">Language</label>
              <Select
                size="sm"
                searchable={false}
                value={language}
                onChange={setLanguage}
                options={[
                  { value: 'english', label: 'English' },
                  { value: 'hinglish', label: 'Hinglish' },
                  { value: 'hindi', label: 'Hindi' },
                  { value: 'mixed', label: 'Mixed Flow' },
                ]}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold block">Conversation Vibe</label>
              <Select
                size="sm"
                searchable={false}
                value={vibe}
                onChange={setVibe}
                minMenuWidth={280}
                align="right"
                options={VIBE_OPTIONS}
              />
            </div>
          </div>

          {/* Pick ONE Persona */}
          <div className="p-4 rounded-2xl border space-y-3" style={{ borderColor: 'var(--border)', background: 'var(--bg-surface-2)' }}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Pick Your Partner
              </span>
              {topic.trim() && (
                <button
                  onClick={() => setAutoCast((v) => !v)}
                  className={`text-[11px] font-semibold px-2.5 py-1 rounded-full transition ${
                    autoCast ? 'bg-[var(--accent)] text-white' : 'bg-[var(--bg-surface)] opacity-80 hover:opacity-100'
                  }`}
                >
                  {autoCast ? '✓ Auto-Match to Topic' : 'Auto-Match to Topic'}
                </button>
              )}
            </div>

            {autoCast && topic.trim() ? (
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Creates a fresh partner tailored specifically to your topic.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {personas.map((p) => {
                  const active = selectedId === p.id
                  return (
                    <button
                      key={p.id}
                      onClick={() => setSelectedId(p.id)}
                      className={`p-2.5 rounded-xl border text-left flex items-center gap-2.5 transition ${
                        active ? 'ring-2 ring-[var(--accent)] bg-[var(--bg-surface)] shadow-sm' : 'bg-[var(--bg-surface)]/50 hover:bg-[var(--bg-surface)]'
                      }`}
                      style={{ borderColor: active ? p.avatar_color : 'var(--border)' }}
                    >
                      <div className="w-8 h-8 rounded-full flex items-center justify-center text-sm shrink-0" style={{ background: p.avatar_color }}>
                        {p.emoji}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-bold truncate">{p.name}</div>
                        <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>{p.role}</div>
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              <span>Session Cap ($)</span>
              <input
                type="number"
                step={0.25}
                min={0.1}
                value={budgetCap}
                onChange={(e) => setBudgetCap(parseFloat(e.target.value || '1'))}
                className="w-20 px-2.5 py-1.5 rounded-lg border text-xs bg-[var(--bg-surface)]"
                style={{ borderColor: 'var(--border)' }}
              />
            </label>
            <button
              onClick={handleSubmit}
              disabled={busy}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold text-white shadow-lg transition hover:brightness-110 disabled:opacity-60"
              style={{ background: mode === 'live' ? 'linear-gradient(135deg, var(--accent-2), #3b82f6)' : 'linear-gradient(135deg, var(--accent), #f59e0b)' }}
            >
              {mode === 'live' ? <Mic size={15} /> : <Flame size={15} />}
              {busy ? 'Starting…' : mode === 'live' ? 'Start Live Talk' : 'Start Chat'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
