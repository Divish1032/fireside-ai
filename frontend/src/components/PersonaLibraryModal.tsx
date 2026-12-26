import { useState } from 'react'
import { Plus, Trash2, Volume2, X } from 'lucide-react'
import { api } from '../api'
import { Select } from './ui/Select'
import type { Persona, VoiceOption } from '../types'

interface Props {
  open: boolean
  personas: Persona[]
  voiceCatalog: Record<string, VoiceOption[]>
  defaultTtsProvider: string
  availableModels: string[]
  onClose: () => void
  onChanged: () => Promise<void>
  onPreviewVoice: (provider: string, voice: string) => Promise<void>
}

const COLORS = ['#E07A5F', '#0D9488', '#7C3AED', '#F59E0B', '#3B82F6', '#EC4899', '#10B981', '#6366F1']

export function PersonaLibraryModal({
  open,
  personas,
  voiceCatalog,
  defaultTtsProvider,
  availableModels,
  onClose,
  onChanged,
  onPreviewVoice,
}: Props) {
  const [draft, setDraft] = useState<Partial<Persona> | null>(null)
  const [error, setError] = useState('')
  const ttsKey = defaultTtsProvider.replace('cloud_', '').replace('local_', '')
  const voiceOptions = voiceCatalog[ttsKey] || voiceCatalog.edge_tts || []

  if (!open) return null

  const startNew = () => {
    setDraft({
      name: '',
      role: '',
      emoji: '🧠',
      avatar_color: COLORS[Math.floor(Math.random() * COLORS.length)],
      stance_hint: '',
      personality: '',
      blind_spot: '',
      language: 'match',
      spice_bias: 1,
      model_override: '',
      voices: {},
    })
  }

  const save = async () => {
    if (!draft?.name || !draft?.role) {
      setError('Name and role are required.')
      return
    }
    setError('')
    try {
      await api.savePersona(draft)
      setDraft(null)
      await onChanged()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const modelOpts = [
    { value: '', label: 'Use active default' },
    ...(draft?.model_override && !availableModels.includes(draft.model_override)
      ? [{ value: draft.model_override, label: draft.model_override, badge: 'Current' }]
      : []),
    ...availableModels.map((m) => ({ value: m, label: m })),
  ]

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4">
      <div
        className="w-full max-w-4xl max-h-[85vh] flex flex-col rounded-3xl border shadow-2xl overflow-hidden"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <div>
            <h2 className="text-lg font-bold tracking-tight">Persona Library</h2>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Customize regulars, assign distinct voices/accents, or give a persona its own Claude model.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={startNew}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-white"
              style={{ background: 'var(--accent)' }}
            >
              <Plus size={14} /> New Persona
            </button>
            <button onClick={onClose} className="p-2 rounded-xl hover:bg-black/10 dark:hover:bg-white/10">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
          {error && <div className="md:col-span-2 text-xs px-3 py-2 rounded-xl bg-rose-500/15 text-rose-500">{error}</div>}

          {draft ? (
            <div
              className="md:col-span-2 p-5 rounded-2xl border space-y-3.5"
              style={{ borderColor: 'var(--accent)', background: 'var(--bg-surface-2)' }}
            >
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <label className="text-xs font-semibold space-y-1 sm:col-span-2">
                  <span>Name</span>
                  <input
                    value={draft.name || ''}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface)]"
                    style={{ borderColor: 'var(--border)' }}
                  />
                </label>
                <label className="text-xs font-semibold space-y-1">
                  <span>Emoji</span>
                  <input
                    value={draft.emoji || ''}
                    onChange={(e) => setDraft({ ...draft, emoji: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface)] text-center"
                    style={{ borderColor: 'var(--border)' }}
                  />
                </label>
                <div className="text-xs font-semibold space-y-1.5">
                  <span>Color</span>
                  <div className="flex gap-1.5 flex-wrap pt-1">
                    {COLORS.map((c) => (
                      <button
                        key={c}
                        onClick={() => setDraft({ ...draft, avatar_color: c })}
                        className={`w-5 h-5 rounded-full transition ${draft.avatar_color === c ? 'ring-2 ring-offset-2 ring-[var(--accent)] scale-110' : ''}`}
                        style={{ background: c }}
                      />
                    ))}
                  </div>
                </div>
              </div>
              <input
                value={draft.role || ''}
                onChange={(e) => setDraft({ ...draft, role: e.target.value })}
                placeholder="Role (e.g. Evolutionary Psychologist)"
                className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface)]"
                style={{ borderColor: 'var(--border)' }}
              />
              <input
                value={draft.stance_hint || ''}
                onChange={(e) => setDraft({ ...draft, stance_hint: e.target.value })}
                placeholder="Core viewpoint / angle"
                className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface)]"
                style={{ borderColor: 'var(--border)' }}
              />
              <textarea
                rows={2}
                value={draft.personality || ''}
                onChange={(e) => setDraft({ ...draft, personality: e.target.value })}
                placeholder="Speaking style & personality"
                className="w-full px-3 py-2 rounded-xl border text-sm bg-[var(--bg-surface)]"
                style={{ borderColor: 'var(--border)' }}
              />
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold block">Voice ({ttsKey})</label>
                  <div className="flex gap-1.5">
                    <div className="flex-1 min-w-0">
                      <Select
                        size="sm"
                        value={draft.voices?.[ttsKey] || ''}
                        onChange={(v) => setDraft({ ...draft, voices: { ...(draft.voices || {}), [ttsKey]: v } })}
                        options={[
                          { value: '', label: 'Default voice' },
                          ...voiceOptions.map((v) => ({ value: v.id, label: v.label, badge: v.lang.toUpperCase() })),
                        ]}
                        minMenuWidth={260}
                      />
                    </div>
                    <button
                      onClick={() => onPreviewVoice(defaultTtsProvider, draft.voices?.[ttsKey] || voiceOptions[0]?.id || '')}
                      className="px-2.5 rounded-lg border bg-[var(--bg-surface)] hover:border-[var(--accent)]"
                      style={{ borderColor: 'var(--border)' }}
                      title="Preview voice"
                    >
                      <Volume2 size={14} />
                    </button>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold block">Language</label>
                  <Select
                    size="sm"
                    searchable={false}
                    value={draft.language || 'match'}
                    onChange={(v) => setDraft({ ...draft, language: v })}
                    options={[
                      { value: 'match', label: 'Match room' },
                      { value: 'english', label: 'English' },
                      { value: 'hinglish', label: 'Hinglish' },
                      { value: 'hindi', label: 'Hindi' },
                    ]}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold block">Model Override</label>
                  <Select
                    size="sm"
                    mono
                    value={draft.model_override || ''}
                    onChange={(v) => setDraft({ ...draft, model_override: v })}
                    options={modelOpts}
                    minMenuWidth={250}
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button onClick={() => setDraft(null)} className="px-3.5 py-2 rounded-xl text-xs border" style={{ borderColor: 'var(--border)' }}>
                  Cancel
                </button>
                <button onClick={save} className="px-4 py-2 rounded-xl text-xs font-semibold text-white" style={{ background: 'var(--accent)' }}>
                  Save Persona
                </button>
              </div>
            </div>
          ) : null}

          {personas.map((p) => (
            <div
              key={p.id}
              className="p-4 rounded-2xl border flex flex-col justify-between gap-3 transition hover:border-[var(--accent)]/40"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-surface-2)' }}
            >
              <div className="flex items-start gap-3">
                <div
                  className="w-11 h-11 rounded-2xl flex items-center justify-center text-xl shrink-0 shadow-md"
                  style={{ background: p.avatar_color }}
                >
                  {p.emoji}
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-sm">{p.name}</div>
                  <div className="text-xs font-medium" style={{ color: p.avatar_color }}>{p.role}</div>
                  <p className="text-xs mt-1 line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                    {p.stance_hint}
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="truncate max-w-[190px]" style={{ color: 'var(--text-muted)' }}>
                  Voice: {p.voices?.[ttsKey] || 'default'}
                </span>
                <div className="flex gap-1.5 shrink-0">
                  <button
                    onClick={() => setDraft({ ...p })}
                    className="px-2.5 py-1 rounded-lg border bg-[var(--bg-surface)] font-medium hover:border-[var(--accent)]"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    Edit
                  </button>
                  {!p.is_builtin && (
                    <button
                      onClick={async () => {
                        await api.deletePersona(p.id)
                        await onChanged()
                      }}
                      className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
