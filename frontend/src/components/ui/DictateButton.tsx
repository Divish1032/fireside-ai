import { useEffect, useRef, useState } from 'react'
import { Check, Loader2, Mic, X } from 'lucide-react'
import { api } from '../../api'

interface Props {
  language?: string
  onTranscript: (text: string) => void
  onError?: (msg: string) => void
  disabled?: boolean
  size?: 'sm' | 'md'
}

function encodeWav16k(chunks: Float32Array[], inputSampleRate: number): Blob {
  let total = 0
  for (const c of chunks) total += c.length
  const merged = new Float32Array(total)
  let off = 0
  for (const c of chunks) {
    merged.set(c, off)
    off += c.length
  }
  const targetRate = 16000
  const ratio = inputSampleRate / targetRate
  const outLen = Math.max(1, Math.round(merged.length / ratio))
  const pcm16 = new Int16Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(merged.length, Math.floor((i + 1) * ratio))
    let sum = 0
    let count = 0
    for (let j = start; j < end; j++) {
      sum += merged[j]
      count++
    }
    const sample = Math.max(-1, Math.min(1, count ? sum / count : merged[start] || 0))
    pcm16[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff
  }
  const buf = new ArrayBuffer(44 + pcm16.length * 2)
  const view = new DataView(buf)
  const w = (p: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(p + i, s.charCodeAt(i))
  }
  w(0, 'RIFF')
  view.setUint32(4, 36 + pcm16.length * 2, true)
  w(8, 'WAVE')
  w(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, targetRate, true)
  view.setUint32(28, targetRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  w(36, 'data')
  view.setUint32(40, pcm16.length * 2, true)
  new Int16Array(buf, 44).set(pcm16)
  return new Blob([buf], { type: 'audio/wav' })
}

/**
 * Click-to-dictate microphone control with live real-time animated multi-bar audiograph waveform.
 * Transcribes into the text box WITHOUT auto-sending so the user can edit or send when ready.
 */
export function DictateButton({ language = 'english', onTranscript, onError, disabled = false, size = 'md' }: Props) {
  const [state, setState] = useState<'idle' | 'recording' | 'transcribing'>('idle')
  const [bars, setBars] = useState<number[]>(() => Array(14).fill(0.15))

  const streamRef = useRef<MediaStream | null>(null)
  const ctxRef = useRef<AudioContext | null>(null)
  const procRef = useRef<ScriptProcessorNode | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const rafRef = useRef<number>(0)
  const chunksRef = useRef<Float32Array[]>([])
  const srRef = useRef<number>(48000)

  const cleanup = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = 0
    try {
      procRef.current?.disconnect()
      ctxRef.current?.close()
      streamRef.current?.getTracks().forEach((t) => t.stop())
    } catch {
      // ignore
    }
    procRef.current = null
    ctxRef.current = null
    streamRef.current = null
    analyserRef.current = null
  }

  useEffect(() => () => cleanup(), [])

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      const ctx = new AudioContext()
      if (ctx.state === 'suspended') await ctx.resume()
      srRef.current = ctx.sampleRate

      const src = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 128
      analyser.smoothingTimeConstant = 0.72

      const proc = ctx.createScriptProcessor(2048, 1, 1)
      const silent = ctx.createGain()
      silent.gain.value = 0

      chunksRef.current = []
      proc.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0)
        const copy = new Float32Array(input.length)
        copy.set(input)
        chunksRef.current.push(copy)
      }

      src.connect(analyser)
      analyser.connect(proc)
      proc.connect(silent)
      silent.connect(ctx.destination)

      streamRef.current = stream
      ctxRef.current = ctx
      procRef.current = proc
      analyserRef.current = analyser
      setState('recording')

      const freq = new Uint8Array(analyser.frequencyBinCount)
      const tick = () => {
        if (!analyserRef.current) return
        analyserRef.current.getByteFrequencyData(freq)
        const nextBars: number[] = []
        const numBars = 14
        for (let i = 0; i < numBars; i++) {
          const idx = Math.min(freq.length - 1, Math.floor((i + 1) * 1.6))
          const val = freq[idx] / 255
          nextBars.push(Math.max(0.14, Math.min(1, val * 1.45)))
        }
        setBars(nextBars)
        rafRef.current = requestAnimationFrame(tick)
      }
      rafRef.current = requestAnimationFrame(tick)
    } catch (e) {
      cleanup()
      setState('idle')
      onError?.(`Microphone error: ${(e as Error).message}`)
    }
  }

  const cancel = () => {
    chunksRef.current = []
    cleanup()
    setState('idle')
  }

  const finishAndTranscribe = async () => {
    const chunks = [...chunksRef.current]
    const sr = srRef.current
    chunksRef.current = []
    cleanup()
    if (chunks.length < 2) {
      setState('idle')
      return
    }
    setState('transcribing')
    try {
      const wav = encodeWav16k(chunks, sr)
      const langHint = language === 'english' ? 'en' : language === 'hindi' ? 'hi' : ''
      const { text } = await api.voiceSTT(wav, langHint)
      if (text.trim()) onTranscript(text.trim())
    } catch (e) {
      onError?.((e as Error).message)
    } finally {
      setState('idle')
    }
  }

  if (state === 'recording') {
    return (
      <div
        className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl border shadow-sm animate-popover"
        style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--accent)' }}
      >
        <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0" />
        {/* Real-time animated audiograph */}
        <div className="flex items-center gap-[2.5px] h-6 px-1" aria-label="Live voice waveform">
          {bars.map((h, i) => (
            <span
              key={i}
              className="w-[3px] rounded-full transition-all duration-75"
              style={{
                height: `${Math.round(h * 22)}px`,
                background: i % 2 === 0 ? 'var(--accent)' : 'var(--accent-2)',
              }}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={finishAndTranscribe}
          className="p-1.5 rounded-lg bg-emerald-500 text-white hover:brightness-110 transition"
          title="Insert spoken text"
        >
          <Check size={13} />
        </button>
        <button
          type="button"
          onClick={cancel}
          className="p-1.5 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 transition opacity-70 hover:opacity-100"
          title="Cancel recording"
        >
          <X size={13} />
        </button>
      </div>
    )
  }

  if (state === 'transcribing') {
    return (
      <div
        className="flex items-center gap-1.5 px-3 py-2 rounded-xl border text-[11px] font-semibold"
        style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border)', color: 'var(--accent-2)' }}
      >
        <Loader2 size={13} className="animate-spin" />
        Transcribing…
      </div>
    )
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={start}
      className={`flex items-center justify-center rounded-xl border transition hover:border-[var(--accent-2)] hover:text-[var(--accent-2)] disabled:opacity-40 ${
        size === 'sm' ? 'w-8 h-8' : 'w-10 h-10'
      }`}
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      title="Dictate into text box (does not auto-send)"
    >
      <Mic size={size === 'sm' ? 14 : 16} />
    </button>
  )
}
