import { Moon, Sun } from "lucide-react"
import { useState } from "react"

export const THEME_KEY = "typhoon-theme"
const THEME_COLOR = { light: "#f6f8fb", dark: "#0a111e" }

/** Light is the default. The choice is saved in localStorage and applied before first paint by the script in index.html. */
export function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"))
  const toggle = () => {
    const next = !dark
    const html = document.documentElement
    html.classList.add("theme-anim")
    html.classList.toggle("dark", next)
    try { localStorage.setItem(THEME_KEY, next ? "dark" : "light") } catch { /* private mode: theme just isn't remembered */ }
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", next ? THEME_COLOR.dark : THEME_COLOR.light)
    setDark(next)
    window.setTimeout(() => html.classList.remove("theme-anim"), 450)
  }
  const label = dark ? "Switch to light theme" : "Switch to dark theme"
  return (
    <button type="button" onClick={toggle} aria-label={label} title={label}
      className="relative flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line-strong text-mist transition hover:bg-raised hover:text-cloud">
      <Sun className={"absolute size-[17px] transition-all duration-500 " + (dark ? "scale-50 rotate-90 opacity-0" : "scale-100 rotate-0 opacity-100")} aria-hidden="true" />
      <Moon className={"absolute size-[16px] transition-all duration-500 " + (dark ? "scale-100 rotate-0 opacity-100" : "scale-50 -rotate-90 opacity-0")} aria-hidden="true" />
    </button>
  )
}
