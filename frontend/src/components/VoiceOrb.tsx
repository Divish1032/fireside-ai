import { useEffect, useRef } from 'react'
import type { LivePhase } from '../hooks/useLiveVoice'

interface Props {
  phase: LivePhase
  energy: number
  accentColor?: string
  size?: number
}

/**
 * Organic breathing Voice Orb inspired by companion-ai's VoiceOrb painter.
 * Smoothly ripples with live mic energy when speaking, glows warmly while AI talks,
 * and slowly swirls while thinking.
 */
export function VoiceOrb({ phase, energy, accentColor = '#ff7a59', size = 260 }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const phaseRef = useRef(phase)
  const energyRef = useRef(energy)
  const smoothEnergyRef = useRef(0)
  phaseRef.current = phase
  energyRef.current = energy

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = size * dpr
    canvas.height = size * dpr
    ctx.scale(dpr, dpr)

    let raf = 0
    const start = performance.now()

    const render = (now: number) => {
      const t = (now - start) / 1000
      const p = phaseRef.current
      smoothEnergyRef.current = smoothEnergyRef.current * 0.82 + energyRef.current * 0.18
      const e = smoothEnergyRef.current

      ctx.clearRect(0, 0, size, size)
      const cx = size / 2
      const cy = size / 2
      const baseR = size * 0.30

      const isUser = p === 'user_speaking'
      const isHold = p === 'holding'
      const isAI = p === 'speaking'
      const isThink = p === 'thinking' || p === 'transcribing'
      const isActive = isUser || isAI

      // Outer ambient halo
      const haloR = baseR * (1.55 + (isUser ? e * 0.35 : isHold ? Math.sin(t * 2.2) * 0.08 + 0.08 : isAI ? Math.sin(t * 5) * 0.08 + 0.12 : Math.sin(t * 1.4) * 0.05))
      const halo = ctx.createRadialGradient(cx, cy, baseR * 0.5, cx, cy, haloR)
      halo.addColorStop(
        0,
        isUser
          ? 'rgba(45, 212, 191, 0.34)'
          : isHold
            ? 'rgba(251, 191, 36, 0.32)'
            : isThink
              ? 'rgba(167, 139, 250, 0.30)'
              : `${accentColor}44`,
      )
      halo.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = halo
      ctx.beginPath()
      ctx.arc(cx, cy, haloR, 0, Math.PI * 2)
      ctx.fill()

      // Subtle concentric outline ring
      ctx.strokeStyle = isUser
        ? 'rgba(45, 212, 191, 0.42)'
        : isHold
          ? 'rgba(251, 191, 36, 0.45)'
          : isThink
            ? 'rgba(167, 139, 250, 0.35)'
            : 'rgba(255, 160, 120, 0.25)'
      ctx.lineWidth = 1.25
      ctx.beginPath()
      ctx.arc(cx, cy, baseR * (1.28 + (isUser ? e * 0.18 : isAI ? Math.sin(t * 4) * 0.05 : 0)), 0, Math.PI * 2)
      ctx.stroke()

      // Organic morphing orb path
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(isThink ? t * 1.6 : -0.25 + Math.sin(t * 0.4) * 0.08)

      const amp = isUser ? 0.06 + e * 0.16 : isAI ? 0.085 : isThink ? 0.055 : 0.032
      const speed = isAI ? 4.2 : isUser ? 3.4 : isThink ? 2.6 : 1.15
      const points = 96

      ctx.beginPath()
      for (let i = 0; i <= points; i++) {
        const a = (i / points) * Math.PI * 2
        const wave =
          Math.sin(a * 3 + t * speed) * amp * 0.65 +
          Math.cos(a * 5 - t * speed * 0.8) * amp * 0.35 +
          (isUser ? e * 0.12 : isAI ? Math.sin(t * 6) * 0.04 : 0)
        const r = baseR * (1 + wave)
        const x = Math.cos(a) * r
        const y = Math.sin(a) * r * 1.03
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.closePath()

      const grad = ctx.createLinearGradient(-baseR, -baseR, baseR, baseR)
      if (isUser) {
        grad.addColorStop(0, '#99f6e4')
        grad.addColorStop(0.45, '#2dd4bf')
        grad.addColorStop(1, '#3b82f6')
      } else if (isThink) {
        grad.addColorStop(0, '#fde68a')
        grad.addColorStop(0.5, '#c084fc')
        grad.addColorStop(1, '#6366f1')
      } else {
        grad.addColorStop(0, '#ffe9ab')
        grad.addColorStop(0.38, '#ffc184')
        grad.addColorStop(0.72, '#ff7a59')
        grad.addColorStop(1, '#bd7286')
      }
      ctx.fillStyle = grad
      ctx.fill()

      // Soft inner specular sheen
      const sheen = ctx.createRadialGradient(-baseR * 0.28, -baseR * 0.32, 4, 0, 0, baseR)
      sheen.addColorStop(0, isActive ? 'rgba(255,255,255,0.48)' : 'rgba(255,255,255,0.30)')
      sheen.addColorStop(0.5, 'rgba(255,255,255,0.06)')
      sheen.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = sheen
      ctx.fill()

      ctx.restore()
      raf = requestAnimationFrame(render)
    }

    raf = requestAnimationFrame(render)
    return () => cancelAnimationFrame(raf)
  }, [size, accentColor])

  return <canvas ref={canvasRef} style={{ width: size, height: size }} className="block select-none pointer-events-none" />
}
