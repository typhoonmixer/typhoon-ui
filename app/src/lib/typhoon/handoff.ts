import { hex } from "./format.ts"
import { normalizeChainId, paymasterUrl, type NetworkConfig } from "./deployments.ts"

/** The agent identity handed off: its vault signing key. */
export interface HandoffAgent {
  agentIndex: bigint
  agentPrivateKey: bigint
}

/**
 * The public Starknet JSON-RPC 0.10 node written to the setup file, by chain. The app's own
 * VITE_RPC_URL can carry a private API key, so it is never handed to the agent. The owner can
 * change TYPHOON_RPC_URL in the file later.
 */
const PUBLIC_RPC: Record<string, string> = {
  SN_MAIN: "https://api.zan.top/public/starknet-mainnet/rpc/v0_10",
  SN_SEPOLIA: "https://api.zan.top/public/starknet-sepolia/rpc/v0_10",
}

function publicRpcUrl(chainId: string): string {
  return PUBLIC_RPC[normalizeChainId(chainId)] || "<a Starknet JSON-RPC endpoint>"
}

/**
 * The agent.env the human hands to the agent. The agent stores these keys (in its secret store)
 * and uses them as today. They are derived from the owner's vault-keys signature only so the
 * owner can never lose them: the Agent page regenerates this file by re-signing.
 */
export function handoffEnv(
  settings: NetworkConfig,
  vault: bigint | undefined,
  viewingKey: bigint | undefined,
  agent: HandoffAgent | undefined,
  which?: { index: number; label: string }
): string {
  // The file is for one vault (one agent). A wallet may have several, each with its own file.
  const label = which ? which.label.replace(/[\r\n]+/g, " ").trim() : ""
  return [
    "# Typhoon agent configuration. Store it in your agent's secret store, not a shared repo.",
    ...(which
      ? [
          `# For ${label || `Agent ${which.index + 1}`}: vault number ${which.index} of your wallet. Each of your`,
          "# vaults has its own setup file; give each agent only its own.",
        ]
      : []),
    "# The keys below are derived from your wallet's signature. Your agent stores and uses them;",
    "# if this file is lost, open Typhoon > Agents, choose this agent, click \"Download setup file\" and sign.",
    "# Your agent picks this file up by itself (typhoon-agentic-wallet skill: connect); never paste it in a chat.",
    "# A public Starknet node (JSON-RPC 0.10). You can replace it with your own node's URL.",
    `TYPHOON_RPC_URL=${publicRpcUrl(settings.chainId)}`,
    `TYPHOON_CHAIN_ID=${settings.chainId}`,
    `TYPHOON_REGISTRY=${settings.registry}`,
    `TYPHOON_POOL=${settings.pool}`,
    "# The vault is the STRK20 account the agent spends from (owned by your wallet).",
    `TYPHOON_VAULT=${vault !== undefined ? hex(vault) : ""}`,
    "# Secret. The vault's STRK20 viewing key: reads the vault's private notes and your guardrails.",
    `TYPHOON_VIEWING_KEY=${viewingKey !== undefined ? hex(viewingKey) : "<download the setup file again from the Agents page>"}`,
    "# Secret. Authorizes the agent's payments from the vault; rotate or remove it from the Agent page.",
    `TYPHOON_AGENT_KEY=${agent ? hex(agent.agentPrivateKey) : "<none: rotate the agent key on the Agent page>"}`,
    `TYPHOON_AGENT_KEY_INDEX=${agent ? agent.agentIndex.toString() : ""}`,
    "# Typhoon's paymaster: sends the agent's transactions and pays their gas. Each one pays its fees",
    "# (the pool's and Typhoon's) out of the vault's private STRK.",
    `TYPHOON_PAYMASTER_URL=${paymasterUrl() || "<Typhoon's paymaster URL>"}`,
    "# The agent proves its payments and finds its funds on its own machine, so the viewing key",
    "# never leaves it. Each setting below sends the viewing key to that service, which could then",
    "# read the vault's whole history. Set one only where the agent's machine can't do the work",
    "# (not Linux x86-64, or under 4 GB of free memory), and only with a service you trust.",
    "# TYPHOON_PROVER_URL=",
    "# TYPHOON_DISCOVERY_URL=",
  ].join("\n")
}

