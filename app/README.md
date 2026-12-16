# Typhoon app

Owner console for Typhoon: connect a wallet, create the agent's vault, set encrypted guardrails,
control the agent, fund the vault, and hand the agent its configuration.

Stack: React 19 · TypeScript · Vite · Tailwind CSS v4 · shadcn/ui (radix-nova, re-themed) · lucide-react · sonner.

Design: see [Design](#design) below. Tokens live in `src/index.css`; Typhoon's own components live in
`src/components/typhoon/`.

```bash
npm install
npm run dev        # http://localhost:5173
npm run build && npm run preview
npm test           # units
```

The app follows the connected wallet's Starknet network. Contract addresses are built in per chain
(see `src/lib/typhoon/deployments.ts`). `.env` may override those for development (`VITE_REGISTRY`,
`VITE_POOL`). There is no RPC setting: the app reads through the wallet's node, else a built-in public node. Every `VITE_*` value is compiled into the public bundle, so never put a secret (such as an RPC API key) in one.

## Layout

- `src/lib/typhoon/` — all chain logic, ported from the original app: `store.tsx` (wallet, registry
  reads, owner calls, key generation, encryption; plus a display-only session activity log), `describe.ts` (plain-language
  guardrails preview), `guardrails.ts` (draft → Guardrails),
  `handoff.ts` (agent.env, funding snippet), `deployments.ts`, `format.ts`.
- `src/pages/` — Overview (`overview.tsx`), Agents (`agents.tsx`, with the selected agent's settings
  from `agent.tsx`), Add agent (`vault.tsx`), Guardrails, Funding, Agent setup (`developer.tsx`).
- `src/components/ui/` — shadcn/ui components (add more with `npx shadcn@latest add <name>`).
- `src/components/typhoon/` — app components: layout primitives, gates and skeletons, status dial,
  avatars, agent switcher, registry banners, hand-off card, address, copy and refresh buttons.

## Design

"Eye of the storm": a calm console where the agent's state is the first thing you read.

- **Colour.** Navy and steel from the logo; its crimson eye (`--signal`) only marks the brand, focus,
  the current selection and things that need attention. Status colours (`--success`, `--warning`,
  `--destructive`, `--faint`) and the six agent hues are tuned to at least 4.5:1 on every surface they
  sit on, in both themes. The theme toggle also sets the browser's `theme-color`, and `index.html`
  applies the saved theme before the first paint.
- **Type.** Mona Sans Variable for everything (`.display` and `.heading` widen it to 112% and 108%),
  JetBrains Mono only for addresses. Headings get a little word spacing because Mona Sans' semibold
  space is narrow. `.num` uses its lining digits; its tabular set looks like code (footed 1, dotted 0).
- **Signature.** `StatusDial` draws the logo's three arms around the agent's state; it turns only while
  the agent can pay, and stays still with reduced motion. `AgentAvatar` gives each agent initials and
  one of six hues, the same everywhere.
- **Layout.** `<main>` is a size container (`@container/main`): page grids go to two columns at
  `@4xl/main`, by the space the page really has (sidebar open or not). Panels and tables lay
  themselves out with their own container queries. Tablets start with the sidebar as an icon rail.
- **Building blocks** (`layout.tsx`): `PageHeader`, `Section`, `SettingCard` (pass `level={2}` when it
  sits right under the page title), `Steps`, `Panel`, `Ledger`, `IconTile`. Loading states use
  `PageSkeleton` in the shape of the page that's coming (`overview`, `form`, `agent`).
- **Words.** Plain language for agent owners, sentence case, the agent's name once per context.
  UI copy uses typographic apostrophes (’); the setup file (`handoff.ts`) stays plain ASCII because
  agents parse it. Numbers and their units are joined by non-breaking spaces.
- **Access.** Skip link, landmarks, real links for page changes (`hrefOf`), an ARIA combobox for token
  search, `role="status"` for progress, and a warning before leaving with unsaved guardrails.
  axe-core (WCAG 2.1 AA) reports no violations on any page, in either theme, at desktop or phone width.
