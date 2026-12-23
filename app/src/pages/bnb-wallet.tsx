import { useEffect, useState } from "react"
import {
  BrowserProvider,
  Contract,
  formatEther,
  getAddress,
  parseEther,
  type Eip1193Provider,
} from "ethers"
import {
  ArrowUpRightIcon,
  DownloadIcon,
  ShieldCheckIcon,
  WalletIcon,
} from "lucide-react"
import { NetworkMenu } from "@/components/network-menu"
import { AgentAvatar } from "@/components/typhoon/agent-avatar"
import { Logo } from "@/components/typhoon/storm"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { prepareAgent } from "@/lib/bnb-policy"
import deployment from "@/lib/bnb-testnet.json"

const rpcUrl = "https://bsc-testnet-rpc.publicnode.com"
const scan = "https://testnet.bscscan.com"
const registry = (
  import.meta.env.VITE_BNB_TESTNET_REGISTRY || deployment.registryTyphoon
)
  .trim()
  .toLowerCase()
const abi = [
  "function pool() view returns(address)",
  "function typhoonProgram() view returns(uint256)",
  "function isVault(address) view returns(bool)",
  "function createVault(address,bytes32,bytes32,bytes) returns(address)",
  "event VaultCreated(address indexed vault,address indexed owner,address indexed agent)",
]
type Provider = Eip1193Provider & {
  on?: (event: string, handler: () => void) => void
  removeListener?: (event: string, handler: () => void) => void
}
const injected = () => (window as Window & { ethereum?: Provider }).ethereum
const short = (address: string) => address.slice(0, 6) + "…" + address.slice(-4)
const storageKey = (owner: string) => "typhoon:97:" + registry + ":" + owner
type Session = { owner: string; balance: string; wrapped: string }
type Setup = {
  agentKey: string
  viewingKey: string
  vaultOwner: string
  vault?: string
  creationTx: string
}
function download(setup: Setup) {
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
export default function BnbWallet() {
  const [session, setSession] = useState<Session>()
  const [setup, setSetup] = useState<Setup>()
  const [vault, setVault] = useState("")
  const [busy, setBusy] = useState("")
  const [message, setMessage] = useState("")
  const [tx, setTx] = useState("")
  const [perTx, setPerTx] = useState("0.001")
  const [perDay, setPerDay] = useState("0.005")
  const [recipient, setRecipient] = useState("")
  const [withdraw, setWithdraw] = useState(false)
  const [amount, setAmount] = useState("")
  useEffect(() => {
    const provider = injected()
    const clear = () => {
      setSession(undefined)
      setVault("")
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

  async function run(action: "connect" | "create" | "wrap" | "fund" | "open") {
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
      if (action === "connect") {
        const last = localStorage.getItem(storageKey(owner))
        setVault(last || "")
        setMessage("")
      } else {
        const checkVault = async () => {
          const addr = getAddress(vault.trim())
          if (
            !(await reg.isVault(addr)) ||
            (await new Contract(
              addr,
              ["function owner() view returns(address)"],
              provider
            ).owner()) !== owner
          )
            throw Error("VAULT")
          return addr
        }
        if (action === "open") {
          const addr = await checkVault()
          localStorage.setItem(storageKey(owner), addr)
          const balance = await token.balanceOf(addr)
          setMessage("Public vault balance · " + formatEther(balance) + " WBNB")
        } else {
          setBusy("Confirm in your wallet…")
          if (action === "create") {
            const allowed = recipient.trim() ? getAddress(recipient.trim()) : ""
            if (allowed && BigInt(allowed) === 0n) throw Error("LIMIT")
            const agent = await prepareAgent(
              deployment.token1,
              perTx,
              perDay,
              allowed,
              withdraw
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
                l.topics[0] ===
                  reg.interface.getEvent("VaultCreated")!.topicHash
            )
            const event = reg.interface.parseLog(log)!
            if (
              event.args.owner !== owner ||
              event.args.agent !== agent.address
            )
              throw Error("VAULT")
            const addr = event.args.vault
            setSetup({ ...backup, vault: addr })
            setVault(addr)
            localStorage.setItem(storageKey(owner), addr)
            setMessage(
              "Vault created. Save the private setup before leaving this page."
            )
          } else {
            const value = parseEther(amount)
            if (value <= 0n) throw Error("LIMIT")
            const sent =
              action === "wrap"
                ? await token.deposit({ value })
                : await token.transfer(await checkVault(), value)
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
        }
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
        code === 4001 || code === "ACTION_REJECTED"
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
  const disabled = Boolean(busy)
  return (
    <>
      <header className="flex h-16 items-center justify-between gap-2 border-b px-4 sm:px-8">
        <div className="flex items-center gap-2 font-semibold">
          <Logo className="size-8" />
          <span className="hidden sm:inline">Typhoon</span>
        </div>
        <div className="flex items-center gap-2">
          <NetworkMenu locked={disabled} />
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => void run("connect")}
          >
            <WalletIcon />
            {session ? short(session.owner) : "Connect"}
          </Button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-8 sm:py-12">
        <p className="mb-2 text-xs font-semibold tracking-widest text-signal uppercase">
          BNB Chain testnet · 97
        </p>
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
          Agent payments
        </h1>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          Set WBNB spending limits for a Veil vault. Your agent proves payments
          locally and Typhoon sponsors settlement. Use test funds only.
        </p>
        {(busy || message || tx) && (
          <div
            className="mt-5 rounded-lg border bg-muted p-3 text-sm"
            role="status"
          >
            {busy || message}{" "}
            {tx && (
              <a
                className="underline"
                target="_blank"
                rel="noreferrer"
                href={scan + "/tx/" + tx}
              >
                View transaction
              </a>
            )}
          </div>
        )}
        {setup && (
          <section className="surface mt-5 grid gap-3 p-5">
            <h2 className="font-semibold">Save your agent’s private setup</h2>
            <p className="font-mono text-sm break-all">
              {setup.vault ??
                "Pending confirmation. The skill will check the creation receipt."}
            </p>
            <p className="text-sm text-muted-foreground">
              This file contains the agent’s signing and viewing keys. Keep a
              secure backup and give it only to your agent. Set file permissions
              to 0600. The browser keeps the keys only until you leave.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => download(setup)}>
                <DownloadIcon />
                Download setup
              </Button>
              <Button
                disabled={disabled}
                variant="outline"
                onClick={() => setSetup(undefined)}
              >
                I saved the file
              </Button>
            </div>
          </section>
        )}
        <div className="mt-7 grid items-start gap-5 md:grid-cols-[1.2fr_1fr]">
          <section className="surface grid gap-5 p-5 sm:p-6">
            <div className="flex items-center gap-3">
              <AgentAvatar index={0} size="lg" />
              <div>
                <h2 className="text-xl font-semibold">Create an agent</h2>
                <p className="text-sm text-muted-foreground">
                  Payment guardrails
                </p>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="grid gap-2 text-sm font-medium">
                WBNB per payment
                <Input
                  inputMode="decimal"
                  value={perTx}
                  onChange={(e) => setPerTx(e.target.value)}
                />
              </label>
              <label className="grid gap-2 text-sm font-medium">
                WBNB per UTC day
                <Input
                  inputMode="decimal"
                  value={perDay}
                  onChange={(e) => setPerDay(e.target.value)}
                />
              </label>
            </div>
            <label className="grid gap-2 text-sm font-medium">
              Allowed recipient
              <Input
                value={recipient}
                placeholder="0x… (optional)"
                onChange={(e) => setRecipient(e.target.value)}
              />
              <span className="text-xs font-normal text-muted-foreground">
                Leave blank to allow all eligible recipients.
              </span>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={withdraw}
                onChange={(e) => setWithdraw(e.target.checked)}
              />{" "}
              Allow public withdrawals
            </label>
            <Button
              disabled={disabled || !!setup}
              onClick={() => void run(session ? "create" : "connect")}
            >
              <ShieldCheckIcon />
              {session ? "Create vault" : "Connect EVM wallet"}
            </Button>
            <p className="text-xs text-muted-foreground">
              Your wallet pays for creation. Vault addresses and funding are
              public. These limits have no expiry.
            </p>
          </section>
          <div className="grid min-w-0 gap-5">
            <section className="surface grid gap-4 p-5 sm:p-6">
              <h2 className="text-xl font-semibold">Fund a vault</h2>
              <p className="text-sm text-muted-foreground">
                Get faucet tBNB, wrap it in your wallet, then send WBNB to your
                agent’s vault. Keep some tBNB for gas.
              </p>
              <a
                href="https://www.bnbchain.org/en/testnet-faucet"
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 text-sm font-medium underline"
              >
                BNB testnet faucet
                <ArrowUpRightIcon className="size-4" />
              </a>
              {session && (
                <>
                  <p className="text-sm break-words tabular-nums">
                    {session.balance} tBNB · {session.wrapped} WBNB
                  </p>
                  <label className="grid gap-2 text-sm font-medium">
                    Vault address
                    <Input
                      value={vault}
                      onChange={(e) => setVault(e.target.value)}
                      placeholder="0x…"
                    />
                  </label>
                  <Button
                    disabled={disabled || !vault}
                    variant="outline"
                    onClick={() => void run("open")}
                  >
                    Check vault balance
                  </Button>
                  <label className="grid gap-2 text-sm font-medium">
                    Amount
                    <Input
                      inputMode="decimal"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      placeholder="0.00"
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={disabled || !amount}
                      variant="outline"
                      onClick={() => void run("wrap")}
                    >
                      Wrap tBNB
                    </Button>
                    <Button
                      disabled={disabled || !amount || !vault}
                      onClick={() => void run("fund")}
                    >
                      Send WBNB
                    </Button>
                  </div>
                </>
              )}
            </section>
            <section className="surface grid gap-3 p-5 text-sm sm:p-6">
              <h2 className="font-semibold">Agent setup</h2>
              <p className="text-muted-foreground">
                Use the Linux x86-64 wallet skill to register, shield funds and
                send private payments.
              </p>
              <a
                href="https://github.com/typhoonmixer/typhoon-agentic-wallet-evm"
                className="underline"
                rel="noreferrer"
                target="_blank"
              >
                Get the EVM skill ↗
              </a>
              <div className="flex flex-wrap gap-3 text-xs">
                {Object.entries({
                  Registry: registry,
                  Veil: deployment.pool,
                  WBNB: deployment.token1,
                }).map(([name, address]) => (
                  <a
                    key={name}
                    href={scan + "/address/" + address}
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    {name} ↗
                  </a>
                ))}
              </div>
            </section>
          </div>
        </div>
      </main>
    </>
  )
}
