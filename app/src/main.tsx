import { lazy, Suspense } from "react"
import { bnbSelected } from "@/components/network-menu"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "@fontsource-variable/mona-sans/wdth.css"
import "@fontsource-variable/jetbrains-mono"
import "./index.css"
import { Analytics } from "@vercel/analytics/react"
import { App } from "./App.tsx"
import { ThemeProvider } from "@/components/theme-provider.tsx"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { TyphoonProvider } from "@/lib/typhoon/store"

const BnbWallet = lazy(() => import("./pages/bnb-wallet"))

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider defaultTheme="light" storageKey="typhoon.theme">
      <TooltipProvider delayDuration={200}>
        {bnbSelected ? (
          <Suspense
            fallback={<p className="p-8">Opening BNB Chain testnet…</p>}
          >
            <BnbWallet />
          </Suspense>
        ) : (
          <TyphoonProvider>
            <App />
            <Toaster
              position="bottom-right"
              mobileOffset={{
                bottom: "calc(5rem + env(safe-area-inset-bottom))",
              }}
            />
          </TyphoonProvider>
        )}
        <Analytics />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>
)
