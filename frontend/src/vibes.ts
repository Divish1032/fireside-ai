import type { SelectOption } from './components/ui/Select'

export const VIBE_OPTIONS: SelectOption[] = [
  { value: 'chill', label: 'Chill & Warm', sublabel: 'Easygoing café chat, zero pressure' },
  { value: 'curious', label: 'Curious Explorer', sublabel: 'Follows rabbit holes & wonders aloud' },
  { value: 'candid', label: 'Candid & Honest', sublabel: 'Grounded, gently pushes back on shaky takes' },
  { value: 'socratic', label: 'Socratic', sublabel: 'Asks sharp questions to unlock your own insight' },
  { value: 'devils_advocate', label: "Devil's Advocate", sublabel: 'Playfully argues the opposite angle' },
  { value: 'witty', label: 'Witty & Banter', sublabel: 'Dry humor & light late-night teasing' },
  { value: 'deep', label: 'Deep & Reflective', sublabel: 'Unhurried, contemplative big-question energy' },
  { value: 'listener', label: 'Just Listen', sublabel: 'Warm sounding board, zero unsolicited advice' },
]

export function normalizeVibe(v: string | number | undefined | null): string {
  if (typeof v === 'string' && VIBE_OPTIONS.some((o) => o.value === v)) return v
  const n = Number(v)
  if (n === 1) return 'chill'
  if (n === 3) return 'witty'
  return 'candid'
}
