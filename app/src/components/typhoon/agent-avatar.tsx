import { CheckIcon } from "lucide-react"
import { type CSSProperties, useId } from "react"

import { AVATAR_CODES, defaultAvatar, type AvatarCode } from "@/lib/agent-profile"
import { cn } from "@/lib/utils"

import { trackAvatar } from "./avatar-motion"
import "./agent-avatar.css"

type Face = { name: string; color: string; shape: string; angle: number; x: number; y: number }

// Drawn on a 48-unit grid, including the eyes, so the marks stay crisp in the small switcher.
const faces: Record<AvatarCode, Face> = {
  "01": {
    name: "Violet prism", color: "#9060ff", angle: -26, x: 25, y: 23,
    shape: "M15 4Q18 1 23 3L36 7Q40 8 41 13L46 24Q47 28 44 32L35 43Q32 47 27 46L13 42Q9 41 7 37L2 24Q1 21 4 17Z",
  },
  "02": {
    name: "Pearl moon", color: "#fffdfa", angle: -30, x: 30, y: 18,
    shape: "M3 24C3 12 12 3 24 3S45 12 45 24S36 45 24 45S3 36 3 24Z",
  },
  "03": {
    name: "Lagoon drop", color: "#12b9ac", angle: -22, x: 29, y: 21,
    shape: "M9 9Q11 1 19 4C32 8 44 16 44 28C44 38 35 46 24 46C12 46 3 36 5 25Z",
  },
  "04": {
    name: "Cherry cloud", color: "#ff3d58", angle: -24, x: 26, y: 20,
    shape: "M5 26C0 15 11 5 21 8C29 1 40 7 40 16C50 23 45 35 36 36C31 47 20 44 17 40C6 45 0 34 5 26Z",
  },
  "05": {
    name: "Orchid spark", color: "#a276ff", angle: -24, x: 25, y: 23,
    shape: "M15 10C13 0 23 0 27 10C35 1 42 8 37 17C50 16 49 27 39 28C48 37 40 43 31 37C33 49 22 49 20 38C11 47 4 39 10 31C-2 32 0 20 10 20C0 12 7 6 15 10Z",
  },
  "06": {
    name: "Silver pebble", color: "#a2aab6", angle: 27, x: 19, y: 18,
    shape: "M4 23C3 12 12 3 24 4C38 5 47 18 44 29C42 39 34 45 24 45C13 45 4 35 4 23Z",
  },
  "07": {
    name: "Jade gem", color: "#1bce86", angle: -22, x: 24, y: 23,
    shape: "M18 4Q21 1 25 3L39 10Q42 11 43 16L46 26Q47 30 44 33L31 45Q28 47 24 45L9 39Q6 38 5 33L2 21Q1 18 5 14Z",
  },
  "08": {
    name: "Mango bean", color: "#ff9e18", angle: -19, x: 28, y: 19,
    shape: "M4 23C3 9 14 3 25 3C38 3 45 14 45 27C45 40 34 46 23 45C13 44 5 36 4 23Z",
  },
  "09": {
    name: "Sky jelly", color: "#51b2ff", angle: 12, x: 22, y: 20,
    shape: "M4 25C4 10 13 3 24 3S44 11 44 25V37Q44 46 36 41L32 38Q25 49 17 39L12 42Q4 46 4 38Z",
  },
  "10": {
    name: "Lemon sun", color: "#ffda43", angle: 18, x: 24, y: 24,
    shape: "M20 6Q24 -2 28 6L31 10L38 8Q43 7 41 14L39 19L45 23Q50 27 42 30L37 32L37 39Q38 45 31 42L26 39L20 45Q15 49 14 41L13 35L5 35Q-1 35 4 28L8 23L3 17Q0 11 7 12L15 13Z",
  },
  "11": {
    name: "Rose bloom", color: "#ff85ba", angle: -12, x: 24, y: 24,
    shape: "M16 11C18 0 31 0 33 11C44 7 50 21 40 26C49 34 38 46 30 39C26 50 13 46 14 36C1 39 -2 24 8 20C2 10 10 6 16 11Z",
  },
  "12": {
    name: "Aqua comet", color: "#4cdeec", angle: 27, x: 19, y: 25,
    shape: "M4 24C6 14 15 9 25 8L42 3Q47 2 45 9L41 28C39 39 31 46 20 44C9 43 1 34 4 24Z",
  },
}

const sizes = { xs: "size-5", sm: "size-6", md: "size-8", lg: "size-10", xl: "size-12" }

export function AgentAvatar({ index, avatar, size = "md", className }: {
  index: number
  avatar?: AvatarCode
  size?: keyof typeof sizes
  className?: string
}) {
  const code = avatar ?? defaultAvatar(index)
  const face = faces[code]
  const pose = {
    "--rest": `translate(${face.x}px, ${face.y}px)`,
    "--phase": `${-Number(code) * 1.37}s`,
  } as CSSProperties
  return (
    <svg ref={trackAvatar} viewBox="0 0 48 48" aria-hidden="true" data-avatar={code} style={pose}
      className={cn("shrink-0 overflow-visible select-none", sizes[size], className)}>
      <g className="agent-float">
        <g className="agent-body">
          <path d={face.shape} fill={face.color} stroke="#101725" strokeOpacity={code === "02" ? 0.22 : 0.08} />
          <g className="agent-eyes">
            <g transform={`rotate(${face.angle})`} fill="#101423">
              <g className="agent-blink">
                <rect x="-7.5" y="-6" width="5" height="12" rx="2.5" />
                <rect x="2.5" y="-6" width="5" height="12" rx="2.5" />
              </g>
            </g>
          </g>
          {code === "02" && (
            <g transform="translate(38 38)">
              <circle r="9" fill="#ff920e" />
              <path d="M0 -6Q1 -1 6 0Q1 1 0 6Q-1 1 -6 0Q-1 -1 0 -6" fill="white" />
            </g>
          )}
        </g>
      </g>
    </svg>
  )
}

export function AvatarPicker({ value, onChange, disabled }: {
  value: AvatarCode
  onChange: (code: AvatarCode) => void
  disabled?: boolean
}) {
  const group = useId()
  return (
    <fieldset disabled={disabled} className="@container min-w-0">
      <legend className="mb-2 text-sm font-medium">Agent avatar</legend>
      <div className="grid max-w-md grid-cols-4 gap-2 @sm:grid-cols-6">
        {AVATAR_CODES.map((code) => (
          <label key={code} title={faces[code].name} className="group relative">
            <input type="radio" className="peer sr-only" name={group} value={code} aria-label={faces[code].name}
              checked={value === code} onChange={() => onChange(code)} />
            <span className="flex aspect-square min-h-11 items-center justify-center rounded-xl border bg-muted/60 transition-colors group-hover:bg-accent peer-checked:border-signal peer-checked:bg-signal/10 peer-checked:ring-1 peer-checked:ring-signal peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring">
              <AgentAvatar index={0} avatar={code} className="size-[74%] max-w-12 motion-safe:transition-transform motion-safe:group-hover:scale-105" />
            </span>
            {value === code && (
              <span aria-hidden className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full bg-signal text-signal-foreground">
                <CheckIcon className="size-3" strokeWidth={3} />
              </span>
            )}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
