import { useEffect, useRef, useState } from "react"

export const prefersReducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches

/** Adds "is-in" to every [data-reveal], [data-draw] element once it scrolls into view, and drives the card spotlight. */
export function useScrollEffects() {
  useEffect(() => {
    let cleanupIo: (() => void) | undefined
    const els = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal],[data-draw]"))
    if (!("IntersectionObserver" in window) || prefersReducedMotion()) {
      els.forEach((el) => el.classList.add("is-in"))
    } else {
      const io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (e.isIntersecting) {
              e.target.classList.add("is-in")
              io.unobserve(e.target)
            }
          }
        },
        { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
      )
      els.forEach((el) => io.observe(el))
      cleanupIo = () => io.disconnect()
    }

    // Cursor-following light on .spot cards (one listener for the whole page).
    const onMove = (ev: PointerEvent) => {
      const t = (ev.target as Element | null)?.closest?.(".spot") as HTMLElement | null
      if (!t) return
      const r = t.getBoundingClientRect()
      t.style.setProperty("--mx", ev.clientX - r.left + "px")
      t.style.setProperty("--my", ev.clientY - r.top + "px")
    }
    window.addEventListener("pointermove", onMove, { passive: true })

    // Scroll progress for the nav bar.
    let raf = 0
    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const h = document.documentElement
        const p = h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight)
        h.style.setProperty("--p", p.toFixed(4))
        h.classList.toggle("scrolled", h.scrollTop > 8)
      })
    }
    onScroll()
    window.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      cleanupIo?.()
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("scroll", onScroll)
      cancelAnimationFrame(raf)
    }
  }, [])
}

/** True while the element is on screen (used to pause loops that are out of view). */
export function useInView<T extends Element>(margin = "0px") {
  const ref = useRef<T>(null)
  const [inView, setInView] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || !("IntersectionObserver" in window)) { setInView(true); return }
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { rootMargin: margin })
    io.observe(el)
    return () => io.disconnect()
  }, [margin])
  return [ref, inView] as const
}

/** Counts up to a number the first time it scrolls into view. Renders the final value without motion. */
export function CountUp({ to, decimals = 0, prefix = "", suffix = "", duration = 1400 }: { to: number; decimals?: number; prefix?: string; suffix?: string; duration?: number }) {
  const [val, setVal] = useState(() => (prefersReducedMotion() ? to : 0))
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (prefersReducedMotion() || !("IntersectionObserver" in window)) { setVal(to); return }
    const el = ref.current
    if (!el) return
    let raf = 0
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return
      io.disconnect()
      const t0 = performance.now()
      const tick = (t: number) => {
        const k = Math.min(1, (t - t0) / duration)
        const eased = 1 - Math.pow(1 - k, 4)
        setVal(to * eased)
        if (k < 1) raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    }, { threshold: 0.4 })
    io.observe(el)
    return () => { io.disconnect(); cancelAnimationFrame(raf) }
  }, [to, duration])
  return (
    <span ref={ref} className="tabular-nums" aria-label={prefix + to.toFixed(decimals) + suffix}>
      <span aria-hidden="true">{prefix + val.toFixed(decimals) + suffix}</span>
    </span>
  )
}
