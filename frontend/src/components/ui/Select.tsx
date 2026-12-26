import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search } from 'lucide-react'

export interface SelectOption {
  value: string
  label: string
  sublabel?: string
  badge?: string
  disabled?: boolean
}

interface Props {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  placeholder?: string
  mono?: boolean
  size?: 'sm' | 'md'
  searchable?: boolean
  className?: string
  align?: 'left' | 'right'
  minMenuWidth?: number
  disabled?: boolean
}

export function Select({
  value,
  options,
  onChange,
  placeholder = 'Select…',
  mono = false,
  size = 'md',
  searchable,
  className = '',
  align = 'left',
  minMenuWidth,
  disabled = false,
}: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [coords, setCoords] = useState<{ top: number; left: number; width: number; maxHeight: number; flip: boolean }>({
    top: 0,
    left: 0,
    width: 220,
    maxHeight: 280,
    flip: false,
  })
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  const showSearch = searchable ?? options.length > 7
  const selected = useMemo(() => options.find((o) => o.value === value), [options, value])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.sublabel && o.sublabel.toLowerCase().includes(q)),
    )
  }, [options, query])

  const updatePosition = () => {
    const el = triggerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom - 16
    const spaceAbove = rect.top - 16
    const flip = spaceBelow < 210 && spaceAbove > spaceBelow
    const width = Math.max(rect.width, minMenuWidth || 180)
    let left = align === 'right' ? rect.right - width : rect.left
    left = Math.max(10, Math.min(left, window.innerWidth - width - 10))
    setCoords({
      top: flip ? rect.top - 6 : rect.bottom + 6,
      left,
      width,
      maxHeight: Math.max(160, Math.min(300, flip ? spaceAbove : spaceBelow)),
      flip,
    })
  }

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    if (showSearch) setTimeout(() => searchRef.current?.focus(), 20)
  }, [open, showSearch])

  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onReposition = () => updatePosition()
    window.addEventListener('mousedown', onOutside)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onReposition)
    window.addEventListener('scroll', onReposition, true)
    return () => {
      window.removeEventListener('mousedown', onOutside)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onReposition)
      window.removeEventListener('scroll', onReposition, true)
    }
  }, [open])

  const padClass = size === 'sm' ? 'px-2.5 py-1.5 text-xs rounded-lg gap-1.5' : 'px-3 py-2 text-sm rounded-xl gap-2'

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={`w-full flex items-center justify-between border text-left transition outline-none ${padClass} ${
          open ? 'ring-2 ring-[var(--accent)] border-[var(--accent)]' : 'hover:border-[var(--accent)]/60'
        } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} ${className}`}
        style={{ background: 'var(--bg-surface)', borderColor: open ? 'var(--accent)' : 'var(--border)', color: 'var(--text)' }}
      >
        <span className={`truncate ${mono ? 'font-mono text-[13px]' : 'font-medium'} ${!selected ? 'opacity-60' : ''}`}>
          {selected ? selected.label : value || placeholder}
        </span>
        <ChevronDown
          size={size === 'sm' ? 13 : 15}
          className={`shrink-0 opacity-60 transition-transform duration-150 ${open ? 'rotate-180 opacity-100' : ''}`}
          style={open ? { color: 'var(--accent)' } : undefined}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="fixed z-[120] rounded-2xl border shadow-2xl overflow-hidden flex flex-col animate-popover"
            style={{
              top: coords.flip ? undefined : coords.top,
              bottom: coords.flip ? window.innerHeight - coords.top : undefined,
              left: coords.left,
              width: coords.width,
              maxHeight: coords.maxHeight,
              background: 'var(--bg-surface)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          >
            {showSearch && (
              <div className="p-2 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
                <Search size={13} className="opacity-50 shrink-0" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter options…"
                  className="w-full text-xs bg-transparent outline-none"
                  style={{ color: 'var(--text)' }}
                />
              </div>
            )}
            <div className="overflow-y-auto p-1.5 space-y-0.5">
              {filtered.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  No matching options
                </div>
              ) : (
                filtered.map((opt) => {
                  const active = opt.value === value
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={opt.disabled}
                      onClick={() => {
                        onChange(opt.value)
                        setOpen(false)
                      }}
                      className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl text-left transition ${
                        active
                          ? 'bg-[var(--accent-glow)] text-[var(--accent)] font-semibold'
                          : 'hover:bg-black/5 dark:hover:bg-white/8'
                      } ${opt.disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className={`truncate ${mono ? 'font-mono text-xs' : 'text-[13px]'}`}>{opt.label}</div>
                        {opt.sublabel && (
                          <div className="text-[11px] truncate opacity-65 mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {opt.sublabel}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {opt.badge && (
                          <span
                            className="text-[10px] font-bold px-1.5 py-0.5 rounded-md"
                            style={{ background: 'var(--pill-bg)', color: 'var(--text-muted)' }}
                          >
                            {opt.badge}
                          </span>
                        )}
                        {active && <Check size={14} className="shrink-0" />}
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
