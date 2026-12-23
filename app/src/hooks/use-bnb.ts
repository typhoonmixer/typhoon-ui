import { useEffect, useState } from "react"
import {
  BrowserProvider,
  Contract,
  formatEther,
  getAddress,
  parseEther,
  type Eip1193Provider,
} from "ethers"
import { prepareAgent, openPolicy, sealPolicy } from "@/lib/bnb-policy"
import {
  decodeProfile,
  encodeProfile,
  type AvatarCode,
} from "@/lib/agent-profile"
import { navigate } from "@/lib/router"
import deployment from "@/lib/bnb-testnet.json"

const rpcUrl = "https://bsc-testnet-rpc.publicnode.com"
export const scan = "https://testnet.bscscan.com"
export const registry = (
  import.meta.env.VITE_BNB_TESTNET_REGISTRY || deployment.registryTyphoon
)
  .trim()
  .toLowerCase()
const abi = [
  "function encryptedPolicy(address) view returns(bytes)",
  "function replacePolicy(address,bytes32,bytes)",
  "event Settled(address indexed vault,uint256 sequence,uint256 kind)",
  "function pool() view returns(address)",
  "function typhoonProgram() view returns(uint256)",
  "function vaultOf(address) view returns(address)",
  "function isVault(address) view returns(bool)",
  "function createVault(address,bytes32,bytes32,bytes) returns(address)",
  "event VaultCreated(address indexed vault,address indexed owner,address indexed agent)",
]
type Provider = Eip1193Provider & {
  on?: (event: string, handler: () => void) => void
  removeListener?: (event: string, handler: () => void) => void
}
const injected = () => (window as Window & { ethereum?: Provider }).ethereum
export const short = (address: string) =>
  address.slice(0, 6) + "…" + address.slice(-4)
const storageKey = (owner: string) => "typhoon:97:" + registry + ":" + owner
type Session = { owner: string; balance: string; wrapped: string }
type Setup = {
  agentKey: string
  viewingKey: string
  vaultOwner: string
  vault?: string
  creationTx: string
}
export function download(setup: Setup) {
  const file = new Blob(
    [
      JSON.stringify(
        { ...setup, rpcUrl, deployment: "bnb-testnet.json", sponsor: true },
        null,
        2
      ),
    ],
    { type: "application/json" }
  )
  const link = document.createElement("a")
  link.href = URL.createObjectURL(file)
  link.download = "setup.secret.json"
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 5000)
}
type Activity = { title: string; hash: string; block: number }
type Selected = {
  address: string
  balance: string
  paused: boolean
  policyHash: string
  events: Activity[]
  unavailable: boolean
}
const defaults = {
  perTx: "0.001",
  perWindow: "0.005",
  recipient: "",
}
const vaultAbi = [
  "function owner() view returns(address)",
  "function paused() view returns(bool)",
  "function setPaused(bool)",
  "function policyHash() view returns(bytes32)",
  "function viewingCommitment() view returns(bytes32)",
]
const operations = [
  "",
  "Private payments activated",
  "WBNB shielded",
  "Private payment",
  "Public withdrawal",
]

function profiles(owner: string) {
  const result: Record<string, string> = {}
  try {
    for (const [addr, label] of Object.entries(
      JSON.parse(localStorage.getItem(storageKey(owner) + ":profiles") || "{}")
    )) {
      if (typeof label === "string") result[getAddress(addr)] = label
    }
  } catch {
    /* An unreadable local label cannot establish ownership. */
  }
  return result
}

export function useBnb() {
  const [selected, setSelected] = useState<Selected>()
  const [agents, setAgents] = useState<Record<string, string>>({})
  const [label, setLabel] = useState("")
  const [avatar, setAvatar] = useState<AvatarCode>("01")
  const [draft, setDraft] = useState(defaults)
  const [unlocked, setUnlocked] = useState<{
    view: string
    hash: string
    address: string
  }>()
  const [rules, setRules] = useState(defaults)
  const [address, setAddress] = useState("")
  const [amount, setAmount] = useState("")

  const [session, setSession] = useState<Session>()
  const [setup, setSetup] = useState<Setup>()

  const [busy, setBusy] = useState("")
  const [message, setMessage] = useState("")
  const [tx, setTx] = useState("")
  const profile = decodeProfile(agents[selected?.address || ""] || "Agent")
  const editable =
    !!selected &&
    unlocked?.hash === selected.policyHash &&
    unlocked.address === selected.address
  function disconnect() {
    setSession(undefined)
    setSelected(undefined)
    setAgents({})
    setUnlocked(undefined)
    setRules(defaults)
    setAmount("")
    setAddress("")
    setTx("")
    setMessage("")
    setLabel("")
    setDraft(defaults)
  }
  useEffect(() => {
    const provider = injected()
    const clear = () => {
      disconnect()
      setMessage("Wallet changed. Reconnect to continue.")
    }
    provider?.on?.("accountsChanged", clear)
    provider?.on?.("chainChanged", clear)
    return () => {
      provider?.removeListener?.("accountsChanged", clear)
      provider?.removeListener?.("chainChanged", clear)
    }
  }, [])
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    if (setup || busy) window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [setup, busy])

  async function run(
    action:
      | "connect"
      | "create"
      | "wrap"
      | "fund"
      | "open"
      | "refresh"
      | "pause"
      | "unlock"
      | "save",
    target?: string,
    file?: File
  ) {
    if (busy) return
    const raw = injected()
    if (!raw) {
      setMessage(
        "Open Typhoon in a browser with an EVM wallet such as MetaMask."
      )
      return
    }
    setMessage("")
    setBusy("Checking wallet…")
    setTx("")
    try {
      if (action === "connect") {
        await raw.request({ method: "eth_requestAccounts" })
        if (
          BigInt((await raw.request({ method: "eth_chainId" })) as string) !==
          97n
        ) {
          try {
            await raw.request({
              method: "wallet_switchEthereumChain",
              params: [{ chainId: "0x61" }],
            })
          } catch (error) {
            if ((error as { code?: number }).code !== 4902) throw error
            await raw.request({
              method: "wallet_addEthereumChain",
              params: [
                {
                  chainId: "0x61",
                  chainName: "BNB Smart Chain Testnet",
                  nativeCurrency: {
                    name: "Test BNB",
                    symbol: "tBNB",
                    decimals: 18,
                  },
                  rpcUrls: [rpcUrl],
                  blockExplorerUrls: [scan],
                },
              ],
            })
          }
        }
      }
      const provider = new BrowserProvider(raw, 97)
      if (
        (await provider.getNetwork()).chainId !== 97n ||
        registry !== deployment.registryTyphoon
      )
        throw Error("NETWORK")
      const signer = await provider.getSigner()
      const owner = await signer.getAddress()
      if (action !== "connect" && owner !== session?.owner)
        throw Error("NETWORK")
      const reg = new Contract(registry, abi, signer)
      const token = new Contract(
        deployment.token1,
        [
          "function balanceOf(address) view returns(uint256)",
          "function deposit() payable",
          "function transfer(address,uint256) returns(bool)",
        ],
        signer
      )
      const [pool, program] = await Promise.all([
        reg.pool(),
        reg.typhoonProgram(),
      ])
      if (
        pool.toLowerCase() !== deployment.pool ||
        program !== BigInt(deployment.typhoonProgram)
      )
        throw Error("NETWORK")
      const key = storageKey(owner)
      const known = profiles(owner)
      let current = target || selected?.address
      if (action === "connect") {
        const existing = await reg.vaultOf(owner)
        current = BigInt(existing) ? existing : undefined
        setSession({
          owner,
          balance: formatEther(await provider.getBalance(owner)),
          wrapped: formatEther(await token.balanceOf(owner)),
        })
        setAgents(known)
      }
      const checkVault = async () => {
        if (!current) throw Error("VAULT")
        const addr = getAddress(current.trim())
        const vault = new Contract(addr, vaultAbi, signer)
        if (!(await reg.isVault(addr)) || (await vault.owner()) !== owner)
          throw Error("VAULT")
        return vault
      }
      if (action === "create") {
        if (BigInt(await reg.vaultOf(owner))) {
          setMessage(
            "This wallet already has a vault. Open Agents to manage it."
          )
          return
        }
        const { perTx, perWindow, recipient } = draft
        setBusy("Confirm in your wallet…")
        const allowed = recipient.trim() ? getAddress(recipient.trim()) : ""
        if (allowed && BigInt(allowed) === 0n) throw Error("LIMIT")
        const agent = await prepareAgent(
          deployment.token1,
          perTx,
          perWindow,
          allowed
        )
        const sent = await reg.createVault(...agent.args)
        setTx(sent.hash)
        const backup = {
          creationTx: sent.hash,
          vaultOwner: owner,
          viewingKey: agent.viewingKey,
          agentKey: agent.agentKey,
        }
        setSetup(backup)
        setBusy("Waiting for the vault…")
        const receipt = await sent.wait()
        const log = receipt.logs.find(
          (l: { address: string; topics: string[] }) =>
            l.address.toLowerCase() === registry &&
            l.topics[0] === reg.interface.getEvent("VaultCreated")!.topicHash
        )
        const event = reg.interface.parseLog(log)!
        if (event.args.owner !== owner || event.args.agent !== agent.address)
          throw Error("VAULT")
        const addr = event.args.vault
        setSetup({ ...backup, vault: addr })
        current = addr
        known[addr] = encodeProfile(
          label.trim() || "Agent " + (Object.keys(known).length + 1),
          avatar
        )
        setDraft(defaults)
        setLabel("")
        setMessage(
          "Vault created. Save the private setup before leaving this page."
        )
        navigate("overview")
      } else if (action === "pause") {
        const vault = await checkVault()
        if ((await vault.paused()) !== selected?.paused) throw Error("STALE")
        const sent = await vault.setPaused(!selected?.paused)
        setTx(sent.hash)
        await sent.wait()
        setMessage(selected?.paused ? "Payments resumed." : "Payments paused.")
      } else if (action === "unlock" || action === "save") {
        const vault = await checkVault()
        const hash = await vault.policyHash()
        if (action === "unlock") {
          try {
            if (file && file.size > 65536) throw Error("SETUP")
            const view = file
              ? JSON.parse(await file.text()).viewingKey
              : setup?.viewingKey
            const policy = await openPolicy(
              view,
              await vault.viewingCommitment(),
              hash,
              await reg.encryptedPolicy(current),
              deployment.token1
            )
            setRules(policy)
            setUnlocked({ view, hash, address: current! })
            setMessage("Guardrails unlocked for this session.")
          } catch (error) {
            if (error instanceof Error && error.message === "UNSUPPORTED")
              throw error
            throw Error("SETUP", { cause: error })
          }
        } else {
          if (!editable || !unlocked || unlocked.hash !== hash)
            throw Error("STALE")
          const allowed = rules.recipient.trim()
            ? getAddress(rules.recipient.trim())
            : ""
          if (allowed && BigInt(allowed) === 0n) throw Error("LIMIT")
          const [next, data] = await sealPolicy(
            unlocked.view,
            deployment.token1,
            rules.perTx,
            rules.perWindow,
            allowed
          )
          if (
            !confirm(
              "Save these limits? Transfers already made in this window still count."
            )
          )
            return
          const sent = await reg.replacePolicy(current, next, data)
          setTx(sent.hash)
          await sent.wait()
          setUnlocked({ ...unlocked, hash: next })
          setMessage("Guardrails saved. A new daily budget has started.")
        }
      } else if (action === "wrap" || action === "fund") {
        const value = parseEther(amount)
        if (value <= 0n) throw Error("LIMIT")
        if (action === "fund") await checkVault()
        const sent =
          action === "wrap"
            ? await token.deposit({ value })
            : await token.transfer(current, value)
        setTx(sent.hash)
        setBusy("Confirming on BNB Chain…")
        await sent.wait()
        setAmount("")
        setMessage(
          action === "wrap"
            ? "Wrapped tBNB in your wallet."
            : "WBNB sent to the public vault. The agent can now shield it."
        )
      }
      if (current) {
        const vault = await checkVault()
        const addr = getAddress(current.trim())
        const [balance, paused, policyHash] = await Promise.all([
          token.balanceOf(addr),
          vault.paused(),
          vault.policyHash(),
        ])
        const events: Activity[] = []
        let unavailable = false
        try {
          const tip = await provider.getBlockNumber()
          const from = Math.max(deployment.deploy_block, tip - 999)
          const logs = await reg.queryFilter(
            reg.filters.Settled(addr),
            from,
            tip
          )
          for (const log of logs.reverse()) {
            const parsed = reg.interface.parseLog(log)
            if (parsed)
              events.push({
                hash: log.transactionHash,
                block: log.blockNumber,
                title: operations[Number(parsed.args.kind)] || "Settlement",
              })
          }
        } catch {
          unavailable = true
        }
        if (!known[addr])
          known[addr] = encodeProfile(
            "Agent " + (Object.keys(known).length + 1),
            "01"
          )
        if (selected?.address !== addr) {
          setUnlocked(undefined)
          setRules(defaults)
          setAmount("")
        }
        setSelected({
          address: addr,
          balance: formatEther(balance),
          paused,
          policyHash,
          events,
          unavailable,
        })
        setAgents(known)
        localStorage.setItem(key, addr)
        localStorage.setItem(key + ":profiles", JSON.stringify(known))
        if (action === "open") {
          setAddress("")
          navigate("overview")
        }
        if (action === "refresh")
          setMessage("Public vault balance · " + formatEther(balance) + " WBNB")
      }
      setSession({
        owner,
        balance: formatEther(await provider.getBalance(owner)),
        wrapped: formatEther(await token.balanceOf(owner)),
      })
    } catch (error) {
      const code = (error as { code?: string | number }).code
      const reason = error instanceof Error ? error.message : ""
      setMessage(
        reason === "STALE"
          ? "This vault changed. Refresh and try again."
          : reason === "SETUP"
            ? "Choose the original private setup file for this agent."
            : reason === "UNSUPPORTED"
              ? "Use the EVM skill to review these advanced limits. Your rules are unchanged."
              : code === 4001 || code === "ACTION_REJECTED"
                ? "Wallet request cancelled."
                : reason === "VAULT"
                  ? "Use a Typhoon vault owned by this wallet."
                  : reason === "LIMIT" || code === "INVALID_ARGUMENT"
                    ? "Check the address and amounts. The daily limit must cover one payment."
                    : reason === "NETWORK"
                      ? "Reconnect on BNB Chain testnet. Check the network and registry."
                      : "Could not confirm the request. Check your wallet and transaction history before retrying."
      )
    } finally {
      setBusy("")
    }
  }

  return {
    run,
    disconnect,
    session,
    selected,
    agents,
    profile,
    avatar,
    setAvatar,
    label,
    setLabel,
    draft,
    setDraft,
    editable,
    rules,
    setRules,
    address,
    setAddress,
    amount,
    setAmount,
    setup,
    setSetup,
    busy,
    message,
    tx,
  }
}
