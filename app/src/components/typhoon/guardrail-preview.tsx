import { CalendarDaysIcon, WalletIcon, ArrowUpRightIcon, BlocksIcon, CandlestickChartIcon, CircleDollarSignIcon, ShoppingBagIcon } from "lucide-react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"

const starknetExamples = [
  {
    id: "general", label: "Spending & wallets", icon: CircleDollarSignIcon,
    rule: "Spend up to $50 per payment, only to trusted wallets.",
    rows: [
      ["Market data", "$12.40", "Paid", "Trusted wallet"],
      ["New recipient", "$25.00", "Blocked", "Wallet isn’t on your list"],
    ],
  },
  {
    id: "defi", label: "Apps", icon: BlocksIcon,
    rule: "Allow staking on Endur and lending on Vesu. Keep swaps off.",
    rows: [
      ["Stake on Endur", "20 STRK", "Allowed", "Staking enabled"],
      ["Swap on Ekubo", "30 USDC", "Blocked", "App disabled"],
    ],
  },
  {
    id: "real-world", label: "Real-world", icon: ShoppingBagIcon,
    rule: "Allow prepaid cards up to $100. Ask before spending over $25.",
    rows: [
      ["Online order", "$60.00", "Review", "Needs your approval"],
      ["Gift card", "$15.00", "Blocked", "Service disabled"],
    ],
  },
  {
    id: "trading", label: "Trading", icon: CandlestickChartIcon,
    rule: "Buy ETH up to $50 automatically. Cap each position at $250.",
    rows: [
      ["Buy ETH", "$40.00", "Allowed", "Within your limits"],
      ["Buy ETH", "$300.00", "Blocked", "Above the position limit"],
    ],
  },
] as const

const bnbExamples = [
  {
    id: "general", label: "Per transfer", icon: CircleDollarSignIcon,
    rule: "Allow payments up to 0.001 WBNB each.",
    rows: [["Market data", "0.0005 WBNB", "Allowed", "Within the limit"], ["Compute time", "0.002 WBNB", "Blocked", "Above the limit"]],
  },
  {
    id: "daily", label: "Window limit", icon: CalendarDaysIcon,
    rule: "Limit spending to 0.005 WBNB every 86,400 blocks. This window, 0.001 WBNB remains.",
    rows: [["First payment", "0.001 WBNB", "Allowed", "Uses the remaining budget"], ["Next payment", "0.001 WBNB", "Blocked", "Window limit reached"]],
  },
  {
    id: "wallets", label: "Recipients", icon: WalletIcon,
    rule: "Send payments only to an address you choose.",
    rows: [["Trusted wallet", "0.001 WBNB", "Allowed", "Matches the saved address"], ["New wallet", "0.001 WBNB", "Blocked", "Different address"]],
  },
  {
    id: "withdraw", label: "Withdrawals", icon: ArrowUpRightIcon,
    rule: "Agents can send private transfers only. Public withdrawals are coming soon.",
    rows: [["Private payment", "0.001 WBNB", "Allowed", "Within your limits"], ["Withdrawal", "0.001 WBNB", "Blocked", "Withdrawals disabled"]],
  },
] as const

export function GuardrailPreview({bnb = false}: {bnb?: boolean}) {
  const examples = bnb ? bnbExamples : starknetExamples
  return (
    <section className="surface min-w-0 p-5 sm:p-6" aria-labelledby="preview-title">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 id="preview-title" className="heading text-lg">Guardrails in action</h2>
        <span className="rounded-md bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">Example only</span>
      </div>
      <Tabs defaultValue="general" className="@container gap-0">
        <TabsList aria-label="Guardrail examples" className="guardrail-tabs">
          {examples.map(({ id, label, icon: Icon }) => (
            <TabsTrigger key={id} value={id}>
              <Icon aria-hidden />{label}
            </TabsTrigger>
          ))}
        </TabsList>
        {examples.map(({ id, rule, rows }) => (
          <TabsContent key={id} value={id}>
            <p className="my-4 min-h-11 text-sm text-muted-foreground">{rule}</p>
            <ul>
              {rows.map(([what, amount, status, reason]) => (
                <li key={what + amount} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-t py-3 last:pb-0">
                  <span className="font-medium">{what}</span>
                  <span className="text-right font-semibold tabular-nums">{amount}</span>
                  <span className="text-xs text-muted-foreground">{reason}</span>
                  <span className={cn("text-right text-xs font-medium", status === "Blocked" ? "text-destructive" : status === "Review" ? "text-warning" : "text-success")}>{status}</span>
                </li>
              ))}
            </ul>
          </TabsContent>
        ))}
      </Tabs>
    </section>
  )
}
