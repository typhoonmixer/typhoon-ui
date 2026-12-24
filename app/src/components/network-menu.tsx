import { CheckIcon, ChevronDownIcon, GlobeIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

import { bnbSelected } from "@/lib/network-choice"

export { bnbSelected }

const LOGOS = ["networks/starknet.webp", "networks/bnb.svg"]

function ChainLogo({ index }: { index: number }) {
  return (
    <img
      src={import.meta.env.BASE_URL + LOGOS[index]}
      alt=""
      width={16}
      height={16}
      className="size-4 shrink-0 rounded-full"
      draggable={false}
    />
  )
}

export function NetworkMenu({
  locked = false,
  otherChain,
  onMainnet,
  dirty,
}: {
  locked?: boolean
  otherChain?: string
  onMainnet?: () => void
  dirty?: boolean
}) {
  const choices = ["Starknet mainnet", "BNB Chain testnet"]
  const selected = otherChain ? -1 : Number(bnbSelected)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Network: ${otherChain ?? choices[selected]}`}
          disabled={locked}
          className="gap-1 px-2"
        >
          {selected >= 0 ? <ChainLogo index={selected} /> : <GlobeIcon className="sm:hidden md:block" />}
          <span className="hidden md:inline">
            {otherChain ?? choices[selected]}
          </span>
          <span className="hidden sm:inline md:hidden">
            {otherChain ? "Network" : bnbSelected ? "BNB test" : "Starknet"}
          </span>
          <ChevronDownIcon className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {choices.map((label, i) => (
          <DropdownMenuItem
            key={label}
            onSelect={() => {
              if (i === selected) return
              if (
                dirty &&
                !confirm(
                  "Switch networks and discard unsaved guardrail changes?"
                )
              )
                return
              if (i === 0 && onMainnet) {
                onMainnet()
                return
              }
              const url = new URL(location.href)
              url.hash = ""
              if (i) url.searchParams.set("network", "bnb-testnet")
              else url.searchParams.delete("network")
              location.assign(url)
            }}
          >
            <ChainLogo index={i} />
            <span className="flex-1 whitespace-nowrap">{label}</span>
            <CheckIcon className={i === selected ? "" : "invisible"} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
