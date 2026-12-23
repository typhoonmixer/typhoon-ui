// Share one pointer listener and one layout pass across the switcher, list and picker.
const avatars = new Set<SVGSVGElement>()
let pointer: { x: number; y: number } | undefined
let frame = 0
let controller: AbortController | undefined

function update() {
  frame = 0
  if (!pointer) return
  const { x, y } = pointer
  const bounds = Array.from(avatars, (svg) => ({ svg, box: svg.getBoundingClientRect() }))
  for (const { svg, box } of bounds) {
    if (!box.width || box.bottom < 0 || box.top > window.innerHeight) continue
    const dx = x - box.left - box.width / 2
    const dy = y - box.top - box.height / 2
    // Ease through the center of the face and limit travel even across wide screens.
    const distance = Math.hypot(dx, dy, box.width * 0.9)
    const u = dx / distance
    const v = dy / distance
    svg.style.setProperty("--lean", `translate(${u * 2}px, ${v * 1.6}px) rotate(${u * 9}deg)`)
    svg.style.setProperty("--gaze", `translate(${24 + u * 6}px, ${24 + v * 5}px)`)
  }
}

function schedule() {
  if (pointer && !frame) frame = requestAnimationFrame(update)
}

function rest() {
  pointer = undefined
  for (const svg of avatars) {
    svg.style.removeProperty("--lean")
    svg.style.removeProperty("--gaze")
  }
}

function listen(signal: AbortSignal) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
  function follow(event: PointerEvent) {
    if (!event.isPrimary || reduced.matches) return
    pointer = { x: event.clientX, y: event.clientY }
    schedule()
  }
  const options = { signal, passive: true }
  window.addEventListener("pointermove", follow, options)
  window.addEventListener("pointerdown", follow, options)
  window.addEventListener("pointerup", (event) => {
    if (event.pointerType !== "mouse") rest()
  }, options)
  window.addEventListener("pointercancel", rest, options)
  document.documentElement.addEventListener("pointerleave", rest, options)
  window.addEventListener("blur", rest, options)
  window.addEventListener("resize", schedule, options)
  window.addEventListener("scroll", schedule, { ...options, capture: true })
  reduced.addEventListener("change", () => {
    if (reduced.matches) rest()
  }, options)
}

// React ref cleanup also runs when the picker closes or the last agent unmounts.
export function trackAvatar(svg: SVGSVGElement | null) {
  if (!svg) return
  if (!controller) {
    controller = new AbortController()
    listen(controller.signal)
  }
  avatars.add(svg)
  schedule()
  return () => {
    avatars.delete(svg)
    if (avatars.size === 0) {
      controller?.abort()
      controller = undefined
      pointer = undefined
      cancelAnimationFrame(frame)
      frame = 0
    }
  }
}
