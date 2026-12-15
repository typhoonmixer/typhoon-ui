import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "@fontsource-variable/mona-sans"
import "@fontsource-variable/jetbrains-mono"
import "./index.css"
import { Analytics } from "@vercel/analytics/react"
import { Router } from "./router"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Router />
    <Analytics />
  </StrictMode>,
)
