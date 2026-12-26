import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api'

export type LivePhase = 'idle' | 'listening' | 'user_speaking' | 'holding' | 'transcribing' | 'thinking' | 'speaking'

interface AudioChunk {
  audio_b64: string
  mime: string
  text: string
}

/** Downsample float32 PCM buffer to 16kHz mono PCM16 WAV for fast STT & Smart Turn v3 checks. */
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
  const writeStr = (pos: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(pos + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + pcm16.length * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, targetRate, true)
  view.setUint32(28, targetRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, pcm16.length * 2, true)
  new Int16Array(buf, 44).set(pcm16)
  return new Blob([buf], { type: 'audio/wav' })
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes.buffer
}

/**
 * Hands-free real-time voice engine with:
 * 1. Smart Turn v3 semantic/prosodic pause detection (holds floor up to holdMaxMs when mid-thought!)
 * 2. TurnResumed merge-and-cancel (if you speak again during thinking, aborts & merges!)
 * 3. WebKit AEC-bound playback (AudioContext -> MediaStreamDestination -> <audio>) + live playback RMS
 *    + voice-bandpass filter (300–3400Hz) for crisp hands-free barge-in on headphones & speakers!
 */
export function useLiveVoice(opts: {
  silenceMs?: number
  holdMaxMs?: number
  smartTurnEnabled?: boolean
  bargeIn?: boolean
  audioDeviceMode?: 'speakers' | 'headphones'
  onUtterance: (wavBlob: Blob, signal: AbortSignal) => Promise<void>
  onTurnResumed?: () => void
  onError?: (msg: string) => void
}) {
  const [phase, setPhase] = useState<LivePhase>('idle')
  const [muted, setMuted] = useState(false)
  const [energy, setEnergy] = useState(0)
  const [caption, setCaption] = useState('')

  const phaseRef = useRef<LivePhase>('idle')
  const mutedRef = useRef(false)
  const activeRef = useRef(false)
  const silenceMsRef = useRef(opts.silenceMs ?? 950)
  const holdMaxMsRef = useRef(opts.holdMaxMs ?? 4200)
  const smartTurnRef = useRef(opts.smartTurnEnabled ?? true)
  const bargeInRef = useRef(opts.bargeIn ?? true)
  const deviceModeRef = useRef<'speakers' | 'headphones'>(opts.audioDeviceMode ?? 'speakers')
  const onUtteranceRef = useRef(opts.onUtterance)
  const onTurnResumedRef = useRef(opts.onTurnResumed)
  const onErrorRef = useRef(opts.onError)

  silenceMsRef.current = opts.silenceMs ?? 950
  holdMaxMsRef.current = opts.holdMaxMs ?? 4200
  smartTurnRef.current = opts.smartTurnEnabled ?? true
  bargeInRef.current = opts.bargeIn ?? true
  deviceModeRef.current = opts.audioDeviceMode ?? 'speakers'
  onUtteranceRef.current = opts.onUtterance
  onTurnResumedRef.current = opts.onTurnResumed
  onErrorRef.current = opts.onError

  const setPhaseSync = (p: LivePhase) => {
    phaseRef.current = p
    setPhase(p)
  }

  // Audio graph refs (single AudioContext with AEC-bound MediaStreamDestination for playback!)
  const streamRef = useRef<MediaStream | null>(null)
  const ctxRef = useRef<AudioContext | null>(null)
  const procRef = useRef<ScriptProcessorNode | null>(null)
  const sampleRateRef = useRef(48000)

  const playDestRef = useRef<MediaStreamAudioDestinationNode | null>(null)
  const playAudioElRef = useRef<HTMLAudioElement | null>(null)
  const playAnalyserRef = useRef<AnalyserNode | null>(null)
  const playTimeBufRef = useRef<Float32Array<ArrayBuffer> | null>(null)
  const currentSourceRef = useRef<AudioBufferSourceNode | null>(null)
  const fallbackAudioRef = useRef<HTMLAudioElement | null>(null)

  // VAD + Smart Turn refs
  const noiseFloorRef = useRef(0.01)
  const preBufferRef = useRef<Float32Array[]>([])
  const preBufferMsRef = useRef(0)
  const speechChunksRef = useRef<Float32Array[]>([])
  const candidateMsRef = useRef(0)
  const speechMsRef = useRef(0)
  const silenceMsAccumRef = useRef(0)
  const inSpeechRef = useRef(false)
  const smartTurnCheckedAtRef = useRef(0)
  const smartTurnCheckingRef = useRef(false)
  const bargeAccumMsRef = useRef(0)

  // Turn cancellation + audio queue refs
  const abortControllerRef = useRef<AbortController | null>(null)
  const audioQueueRef = useRef<AudioChunk[]>([])
  const playingLoopRef = useRef(false)
  const streamDoneRef = useRef(true)
  const abortTurnRef = useRef(0)

  const getPlaybackRms = () => {
    const an = playAnalyserRef.current
    const buf = playTimeBufRef.current
    if (!an || !buf) return 0
    an.getFloatTimeDomainData(buf)
    let sum = 0
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
    return Math.sqrt(sum / buf.length)
  }

  const stopPlayback = useCallback(() => {
    abortTurnRef.current++
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
    audioQueueRef.current = []
    if (currentSourceRef.current) {
      try {
        currentSourceRef.current.stop()
        currentSourceRef.current.disconnect()
      } catch {
        // already stopped
      }
      currentSourceRef.current = null
    }
    if (fallbackAudioRef.current) {
      fallbackAudioRef.current.pause()
      fallbackAudioRef.current.currentTime = 0
      fallbackAudioRef.current = null
    }
    playingLoopRef.current = false
    streamDoneRef.current = true
  }, [])

  const playOneChunk = useCallback(async (chunk: AudioChunk): Promise<void> => {
    const ctx = ctxRef.current
    const dest = playDestRef.current
    const analyser = playAnalyserRef.current

    // Preferred path: decode into the SAME AudioContext -> Analyser -> MediaStreamDestination -> <audio>
    // so macOS WebKit AEC gets an exact playback reference signal for clean barge-in!
    if (ctx && dest && analyser) {
      try {
        if (ctx.state === 'suspended') await ctx.resume()
        const rawBuf = base64ToArrayBuffer(chunk.audio_b64)
        const decoded = await ctx.decodeAudioData(rawBuf.slice(0))
        return await new Promise<void>((resolve) => {
          const src = ctx.createBufferSource()
          src.buffer = decoded
          src.connect(analyser)
          analyser.connect(dest)
          currentSourceRef.current = src
          src.onended = () => {
            if (currentSourceRef.current === src) currentSourceRef.current = null
            resolve()
          }
          src.start(0)
        })
      } catch {
        // Fall through to standard HTMLAudioElement if decodeAudioData fails
      }
    }

    return new Promise<void>((resolve) => {
      const audio = new Audio(`data:${chunk.mime};base64,${chunk.audio_b64}`)
      fallbackAudioRef.current = audio
      audio.onended = () => {
        fallbackAudioRef.current = null
        resolve()
      }
      audio.onerror = () => {
        fallbackAudioRef.current = null
        resolve()
      }
      audio.play().catch(() => {
        fallbackAudioRef.current = null
        resolve()
      })
    })
  }, [])

  const drainQueue = useCallback(
    async (turnToken: number) => {
      if (playingLoopRef.current) return
      playingLoopRef.current = true
      while (turnToken === abortTurnRef.current) {
        const next = audioQueueRef.current.shift()
        if (!next) {
          if (streamDoneRef.current) break
          await new Promise((r) => setTimeout(r, 30))
          continue
        }
        setPhaseSync('speaking')
        setCaption(next.text)
        await playOneChunk(next)
      }
      playingLoopRef.current = false
      if (turnToken === abortTurnRef.current && activeRef.current && !inSpeechRef.current) {
        setPhaseSync('listening')
      }
    },
    [playOneChunk],
  )

  const enqueueAudio = useCallback(
    (chunk: AudioChunk, turnToken: number) => {
      if (turnToken !== abortTurnRef.current) return
      audioQueueRef.current.push(chunk)
      drainQueue(turnToken)
    },
    [drainQueue],
  )

  const beginTurnToken = useCallback(() => {
    abortTurnRef.current++
    audioQueueRef.current = []
    streamDoneRef.current = false
    return abortTurnRef.current
  }, [])

  const finishTurnStream = useCallback((turnToken: number) => {
    if (turnToken !== abortTurnRef.current) return
    streamDoneRef.current = true
    if (!playingLoopRef.current && audioQueueRef.current.length === 0 && activeRef.current && !inSpeechRef.current) {
      setPhaseSync('listening')
    }
  }, [])

  const commitSpeech = useCallback(async () => {
    const chunks = speechChunksRef.current
    speechChunksRef.current = []
    inSpeechRef.current = false
    candidateMsRef.current = 0
    speechMsRef.current = 0
    silenceMsAccumRef.current = 0
    smartTurnCheckedAtRef.current = 0
    smartTurnCheckingRef.current = false

    if (chunks.length < 3 || !activeRef.current) return
    const wav = encodeWav16k(chunks, sampleRateRef.current)
    const ac = new AbortController()
    abortControllerRef.current = ac
    setPhaseSync('transcribing')
    try {
      await onUtteranceRef.current(wav, ac.signal)
    } catch (e) {
      const err = e as Error
      if (err.name === 'AbortError') return
      onErrorRef.current?.(err.message)
      if (activeRef.current && !inSpeechRef.current) setPhaseSync('listening')
    } finally {
      if (abortControllerRef.current === ac) abortControllerRef.current = null
    }
  }, [])

  /** Run ~12ms Smart Turn v3 check on current utterance to decide: finished vs. still thinking! */
  const evaluateSmartTurn = useCallback(async () => {
    if (smartTurnCheckingRef.current || !inSpeechRef.current) return
    smartTurnCheckingRef.current = true
    const snapshot = [...speechChunksRef.current]
    try {
      const wav = encodeWav16k(snapshot, sampleRateRef.current)
      const res = await api.voiceTurnCheck(wav)
      // If user already started speaking again during the 12ms check, do nothing!
      if (!inSpeechRef.current || silenceMsAccumRef.current < 300) return
      if (res.complete) {
        commitSpeech()
      } else {
        // Incomplete mid-thought pause! Hold the floor patiently up to holdMaxMs.
        setPhaseSync('holding')
        setCaption('Take your time — still listening…')
      }
    } catch {
      if (inSpeechRef.current && silenceMsAccumRef.current >= silenceMsRef.current) {
        commitSpeech()
      }
    } finally {
      smartTurnCheckingRef.current = false
    }
  }, [commitSpeech])

  const startLive = useCallback(async () => {
    if (activeRef.current) return
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      const audioCtx = new AudioContext()
      if (audioCtx.state === 'suspended') await audioCtx.resume()
      sampleRateRef.current = audioCtx.sampleRate

      // AEC-bound output bus for TTS playback
      const playDest = audioCtx.createMediaStreamDestination()
      const playAnalyser = audioCtx.createAnalyser()
      playAnalyser.fftSize = 512
      playDestRef.current = playDest
      playAnalyserRef.current = playAnalyser
      playTimeBufRef.current = new Float32Array(playAnalyser.fftSize)

      const audioEl = new Audio()
      audioEl.srcObject = playDest.stream
      audioEl.autoplay = true
      audioEl.play().catch(() => {})
      playAudioElRef.current = audioEl

      // Voice bandpass filter (300Hz–3400Hz) rejects desk hum & speaker sub-bass for cleaner VAD/barge-in
      const source = audioCtx.createMediaStreamSource(stream)
      const highpass = audioCtx.createBiquadFilter()
      highpass.type = 'highpass'
      highpass.frequency.value = 260
      const lowpass = audioCtx.createBiquadFilter()
      lowpass.type = 'lowpass'
      lowpass.frequency.value = 3400

      // Capture raw speech for Whisper while using filtered signal for clean energy VAD
      const proc = audioCtx.createScriptProcessor(2048, 1, 1)
      const silentGain = audioCtx.createGain()
      silentGain.gain.value = 0

      streamRef.current = stream
      ctxRef.current = audioCtx
      procRef.current = proc
      activeRef.current = true
      preBufferRef.current = []
      preBufferMsRef.current = 0
      speechChunksRef.current = []
      inSpeechRef.current = false
      noiseFloorRef.current = 0.01
      setCaption('')
      setPhaseSync('listening')

      // Keep unfiltered raw audio via separate small processor or use gently filtered 260-3400Hz (crisp for Whisper too!)
      proc.onaudioprocess = (ev) => {
        if (!activeRef.current) return
        const input = ev.inputBuffer.getChannelData(0)
        const frame = new Float32Array(input.length)
        frame.set(input)
        const frameMs = (frame.length / sampleRateRef.current) * 1000

        let sumSq = 0
        for (let i = 0; i < frame.length; i++) sumSq += frame[i] * frame[i]
        const rms = Math.sqrt(sumSq / frame.length)
        setEnergy(mutedRef.current ? 0 : Math.min(1, rms * 11))

        if (mutedRef.current) return

        // Track ambient noise floor gently when idle
        if (!inSpeechRef.current && phaseRef.current === 'listening') {
          noiseFloorRef.current = Math.max(0.005, Math.min(0.038, noiseFloorRef.current * 0.96 + rms * 0.04))
        }

        const startThr = Math.max(0.02, noiseFloorRef.current * 2.6)
        const endThr = Math.max(0.013, noiseFloorRef.current * 1.75)

        // Keep 260ms pre-speech ring buffer always warm so interruptions never clip the first word
        preBufferRef.current.push(frame)
        preBufferMsRef.current += frameMs
        while (preBufferMsRef.current > 260 && preBufferRef.current.length > 1) {
          const dropped = preBufferRef.current.shift()!
          preBufferMsRef.current -= (dropped.length / sampleRateRef.current) * 1000
        }

        // 1. HANDS-FREE BARGE-IN while AI is speaking (echo-aware!)
        if (bargeInRef.current && phaseRef.current === 'speaking') {
          const outRms = getPlaybackRms()
          const isHeadphones = deviceModeRef.current === 'headphones'
          const bargeThr = isHeadphones
            ? Math.max(0.018, noiseFloorRef.current * 2.4)
            : Math.max(0.028, noiseFloorRef.current * 2.9, outRms * 0.52)
          const confirmMs = isHeadphones ? 130 : 185

          if (rms >= bargeThr) {
            bargeAccumMsRef.current += frameMs
            if (bargeAccumMsRef.current >= confirmMs) {
              bargeAccumMsRef.current = 0
              stopPlayback()
              inSpeechRef.current = true
              speechChunksRef.current = [...preBufferRef.current, frame]
              speechMsRef.current = confirmMs
              silenceMsAccumRef.current = 0
              smartTurnCheckedAtRef.current = 0
              setCaption('')
              setPhaseSync('user_speaking')
            }
          } else {
            bargeAccumMsRef.current = Math.max(0, bargeAccumMsRef.current - frameMs * 0.5)
          }
          return
        }

        // 2. TURN-RESUMED: if you start talking again while AI is transcribing/thinking, cancel & merge!
        if (phaseRef.current === 'transcribing' || phaseRef.current === 'thinking') {
          if (rms >= Math.max(0.024, noiseFloorRef.current * 2.8)) {
            bargeAccumMsRef.current += frameMs
            if (bargeAccumMsRef.current >= 160) {
              bargeAccumMsRef.current = 0
              stopPlayback()
              onTurnResumedRef.current?.()
              inSpeechRef.current = true
              speechChunksRef.current = [...preBufferRef.current, frame]
              speechMsRef.current = 160
              silenceMsAccumRef.current = 0
              smartTurnCheckedAtRef.current = 0
              setCaption('Got it — keep going…')
              setPhaseSync('user_speaking')
            }
          } else {
            bargeAccumMsRef.current = 0
          }
          return
        }

        // 3. NORMAL LISTENING / SMART-TURN HOLDING
        if (!inSpeechRef.current) {
          if (rms >= startThr) {
            candidateMsRef.current += frameMs
            if (candidateMsRef.current >= 150) {
              inSpeechRef.current = true
              speechChunksRef.current = [...preBufferRef.current]
              speechMsRef.current = candidateMsRef.current
              silenceMsAccumRef.current = 0
              smartTurnCheckedAtRef.current = 0
              setCaption('')
              setPhaseSync('user_speaking')
            }
          } else {
            candidateMsRef.current = 0
          }
        } else {
          speechChunksRef.current.push(frame)
          if (rms >= endThr) {
            speechMsRef.current += frameMs
            silenceMsAccumRef.current = 0
            smartTurnCheckedAtRef.current = 0
            if (phaseRef.current === 'holding') {
              setPhaseSync('user_speaking')
              setCaption('')
            }
          } else {
            silenceMsAccumRef.current += frameMs
          }

          // Hard max continuous utterance safety (22s) or max hold-floor silence (e.g., 4.2s)
          if (speechMsRef.current >= 22000 || silenceMsAccumRef.current >= holdMaxMsRef.current) {
            commitSpeech()
            return
          }

          // First pause reached -> ask Smart Turn v3 if complete vs. mid-thought pause!
          if (silenceMsAccumRef.current >= silenceMsRef.current) {
            if (!smartTurnRef.current) {
              commitSpeech()
            } else if (
              !smartTurnCheckingRef.current &&
              (smartTurnCheckedAtRef.current === 0 || silenceMsAccumRef.current - smartTurnCheckedAtRef.current >= 1400)
            ) {
              smartTurnCheckedAtRef.current = silenceMsAccumRef.current
              evaluateSmartTurn()
            }
          }
        }
      }

      source.connect(highpass)
      highpass.connect(lowpass)
      lowpass.connect(proc)
      proc.connect(silentGain)
      silentGain.connect(audioCtx.destination)
    } catch (e) {
      onErrorRef.current?.(`Microphone error: ${(e as Error).message}`)
      setPhaseSync('idle')
    }
  }, [commitSpeech, evaluateSmartTurn, stopPlayback])

  const stopLive = useCallback(() => {
    activeRef.current = false
    inSpeechRef.current = false
    stopPlayback()
    try {
      procRef.current?.disconnect()
      if (playAudioElRef.current) {
        playAudioElRef.current.pause()
        playAudioElRef.current.srcObject = null
      }
      ctxRef.current?.close()
      streamRef.current?.getTracks().forEach((t) => t.stop())
    } catch {
      // ignore
    }
    procRef.current = null
    ctxRef.current = null
    streamRef.current = null
    playDestRef.current = null
    playAudioElRef.current = null
    playAnalyserRef.current = null
    setEnergy(0)
    setCaption('')
    setPhaseSync('idle')
  }, [stopPlayback])

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      mutedRef.current = !m
      return !m
    })
  }, [])

  const interruptNow = useCallback(() => {
    stopPlayback()
    if (activeRef.current) setPhaseSync('listening')
  }, [stopPlayback])

  useEffect(() => () => stopLive(), [stopLive])

  const playOneShot = useCallback(
    async (text: string, personaId?: string | null, provider?: string, voice?: string) => {
      const token = beginTurnToken()
      const res = await api.voiceTTS({ text, persona_id: personaId || undefined, provider, voice })
      enqueueAudio({ audio_b64: res.audio_b64, mime: res.mime, text }, token)
      finishTurnStream(token)
    },
    [beginTurnToken, enqueueAudio, finishTurnStream],
  )

  return {
    phase,
    setPhase: setPhaseSync,
    muted,
    energy,
    caption,
    setCaption,
    startLive,
    stopLive,
    toggleMute,
    interruptNow,
    beginTurnToken,
    enqueueAudio,
    finishTurnStream,
    playOneShot,
  }
}
