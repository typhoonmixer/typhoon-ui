import type { ReactNode } from "react"

/** Decorative linework, kept separate from the wallet's data. */
export function WalletBanner({ children }: { children: ReactNode }) {
  return (
    <div className="wallet-banner relative isolate overflow-hidden rounded-2xl p-6 text-white sm:p-8">
      <svg
        viewBox="-240 -240 480 480"
        className="pointer-events-none absolute top-1/2 right-[-14rem] -z-10 size-[32rem] -translate-y-1/2 opacity-20 @2xl/main:right-[-7rem] @2xl/main:opacity-60 @4xl/main:right-[-2rem] @4xl/main:opacity-100"
        fill="none"
        aria-hidden
      >
        {Array.from({ length: 66 }, (_, i) => (
          <ellipse
            key={i}
            cx={i * 0.65}
            rx={36 + i * 3.9}
            ry={30 + i * 2.05}
            transform={`rotate(${i * 2.8 - 55})`}
            stroke={i < 13 ? "#ff99ba" : "#a1d2ff"}
            strokeWidth="0.9"
            strokeOpacity={0.92 - i * 0.01}
          />
        ))}
      </svg>
      <div className="flex min-w-0 flex-col gap-5 @2xl/main:max-w-[72%] @4xl/main:max-w-[63%]">{children}</div>
    </div>
  )
}
