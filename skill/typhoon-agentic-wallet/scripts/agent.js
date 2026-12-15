// The agent side: know its limits, then declare a payment or a contract interaction and run it
// through the STRK20 SDK as one guarded proof and one atomic settle. The agent can decrypt the
// guardrails to know its limits (`limits`), but cannot change or get around them: only the proof
// decides.
//
//   1. pick the proving block (latest - 10, as STRK20 requires) and find the vault's next free
//      spend-record slot (whether a slot is taken is public; only the viewing key decrypts it);
//   2. declare the payment (`GuardedPayment`: what leaves the vault, to whom), or the contract
//      interaction (which DeFi protocol's STRK20 adapter, what goes in, the least that must come
//      back into the vault's open note);
//   2b. run the derive's checks locally on the decrypted guardrails and latest spend record
//      (`checkGuardrails`): a payment they refuse fails at once, with the same code, no proof made;
//   3. build with the STRK20 SDK: the transfer + `.computeAndInvoke(declaration)`; the SDK asks
//      the TyphoonAgentSigner to sign, which first checks the compiled actions match the
//      declaration (the same check the vault makes);
//   4. the SDK proves: the guardrails derive decrypts the guardrails, enforces them and computes
//      the new spend record; a violation means no proof, and the error names the rule;
//   5. Typhoon's paymaster submits `apply_actions` with the proof and pays the pool's fee: verification,
//      transfer, record write and, for an interaction, the protocol call settle together or not
//      at all.
//
// Two protocol uses take another shape, because the pool allows one call per transaction:
//   - a bridge out (Privacy Bridge) is two transactions. The first is guarded like a payment: the
//     amount leaves the vault's notes for the registry, the derive counts it and checks the
//     recipient, and the settle puts it back into a new note of the vault's, reserved for exactly
//     that burn (`execute`). The second spends that note on that burn and nothing else (`release`),
//     which the vault checks against the reservation and the registry against the guardrails.
//   - a claim of a transfer bridged in only brings value in (`claim`): the vault lets it create
//     notes of its own and nothing else, and the owner must list the protocol.
//   - a shadow account (StarkWare's Shadow Accounts, ./shadow.ts) is funded by a guarded
//     transaction (`execute`: the derive recomputes the account from the vault's identity and
//     counts the amount), then used by calls that only bring value in (`shadowCall`): the shadow
//     account makes the agent's calls (any app: Typhoon does not check them), and pays what it
//     holds back into the vault's notes.
import { hash, num } from "starknet";
import { buyParamsCalldata, checkAgentInflow, checkAgentRelease, checkAgentTransaction, encodeGuardedPayment, vaultSlotId, } from "./actions.js";
import { TyphoonReader, getAgentFee, getPoolPublicKey } from "./chain.js";
import { PROVING_BLOCK_LAG } from "./constants.js";
import { computeIdentityKey, computeNoteId, derivePublicKey, randomFelt, reservationHash, shadowAccountAddress, stateSlotId, } from "./crypto.js";
import { GENESIS_STATE, TyphoonError, hasUsdcLimits, isFairExchange, typhoonErrorFrom } from "./guardrails.js";
import { decryptContacts, resolveRecipient } from "./contacts.js";
import { checkPayment, paidBy, recipientUsdcLimit, checkProtocolUse, computeLimits, decryptGuardrails, decryptSpendState } from "./limits.js";
import { shadowInvokeData } from "./shadow.js";
import { TyphoonAgentSigner } from "./signer.js";
import { TransactionUnconfirmedError, confirmTransaction } from "./submitter.js";
const big = (x) => BigInt(num.toHex(x));
const hex = (x) => num.toHex(x);
/** The open-note id the declaration names before the STRK20 SDK has created the note. */
const NOTE_ID_PENDING = 0n;
export class TyphoonAgent {
    cfg;
    reader;
    signer;
    vault;
    registry;
    pool;
    viewingKey;
    constructor(cfg) {
        this.cfg = cfg;
        this.vault = big(cfg.vault);
        this.registry = big(cfg.registry);
        this.pool = big(cfg.pool);
        this.viewingKey = big(cfg.viewingKey);
        this.reader = new TyphoonReader(cfg.provider, cfg.registry);
        this.signer = new TyphoonAgentSigner({
            agentPrivateKey: cfg.agentPrivateKey,
            vault: cfg.vault,
            pool: cfg.pool,
            chainId: cfg.chainId,
        });
    }
    /** The proving block STRK20's sequencer will accept: latest - 10. */
    async provingBlock() {
        return BigInt(await this.cfg.provider.getBlockNumber()) - BigInt(PROVING_BLOCK_LAG);
    }
    /** Next free slot of the vault's spend record. Only checks which slots are taken. */
    async nextSlot(block) {
        let index = 0n;
        while (await this.reader.isSlotWritten(vaultSlotId(this.vault, this.viewingKey, this.registry, index), block))
            index++;
        return index;
    }
    /**
     * The vault's status as of a proving block that already has every agent transaction settled so
     * far. A proof is made at latest - 10, so a payment sent within ten blocks of the last one would
     * otherwise pick the note that one spent and its spend-record slot, and its settle would fail
     * on-chain (the pool's write-once slot is taken). The spend record tells: when its next slot at
     * the proving block is already written at the latest block, this waits (at most `timeoutMs`)
     * until the proving block has it.
     */
    async settledStatus(timeoutMs = 10 * 60_000) {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const s = await this.status();
            const next = vaultSlotId(this.vault, this.viewingKey, this.registry, s.agentTransactions);
            if (!(await this.reader.isSlotWritten(next, "latest")))
                return s;
            if (Date.now() > deadline) {
                throw new Error(`the last agent transaction is not ${PROVING_BLOCK_LAG} blocks deep after ${timeoutMs / 1000} s`);
            }
            await new Promise((resolve) => setTimeout(resolve, 3_000));
        }
    }
    /** The vault's public state, as of the proving block. Nothing here comes from the guardrails. */
    async status(provingBlock) {
        const at = provingBlock ?? (await this.provingBlock());
        // A JS number is a block number to starknet.js (a bigint would be a block hash, and an object
        // like { block_number } is silently read as "latest").
        const block = Number(at);
        const info = await this.reader.getVaultInfo(this.vault, block);
        // A vault of another deployment (say, a testnet configuration against mainnet) is refused
        // before anything is read from the registry it does not belong to.
        if (info.registry !== this.registry || info.pool !== this.pool) {
            throw new TyphoonError("TY_WRONG_REGISTRY", `the vault's registry is ${hex(info.registry)} and pool ${hex(info.pool)}; configured: ${hex(this.registry)}, ${hex(this.pool)}`);
        }
        if (derivePublicKey(this.viewingKey) !== info.viewingPublicKey)
            throw new TyphoonError("TY_VIEWING_KEY_MISMATCH");
        return {
            vault: this.vault,
            owner: info.owner,
            provingBlock: at,
            paused: info.paused,
            agentsPaused: await this.reader.areAgentsPaused(block),
            agentActive: info.agentPublicKey !== 0n && info.agentPublicKey === big(await this.signer.getPubKey()),
            guardrailsSet: (await this.reader.getGuardrailsVersion(this.vault, block)) !== 0n,
            agentTransactions: await this.nextSlot(block),
        };
    }
    /**
     * What this agent may still do, as of the proving block of its next payment: the owner's
     * guardrails, decrypted with the vault's viewing key, applied to the vault's latest spend record
     * with the derive's rules. It only informs: the proof of each payment still decides.
     */
    async limits(status) {
        const s = status ?? (await this.status());
        const { policy, state } = await this.readGuardrails(s);
        let contacts = [];
        try {
            contacts = await this.readContacts(s, policy);
        }
        catch {
            // Names only help the agent read its owner; the limits stand without them.
        }
        return {
            ...computeLimits(policy, state, {
                block: s.provingBlock,
                paused: s.paused,
                agentActive: s.agentActive,
                agentsPaused: s.agentsPaused,
            }),
            contacts,
        };
    }
    /**
     * The names the owner gave the recipients it lets the agent pay ("john" → 0x…), decrypted with the
     * viewing key. Only names of addresses in the guardrails' allowlist are returned.
     */
    async contacts(status) {
        const s = status ?? (await this.status());
        return this.readContacts(s, (await this.readGuardrails(s)).policy);
    }
    /** The address `to` means: a hex address, or the name of an allowed recipient (`resolveRecipient`). */
    async resolveRecipient(to, status) {
        if (/^0x[0-9a-fA-F]+$/.test(to.trim()))
            return { address: BigInt(to.trim()) };
        return resolveRecipient(to, await this.contacts(status));
    }
    async readContacts(s, policy) {
        const block = Number(s.provingBlock);
        const [encrypted, contacts] = await Promise.all([
            this.reader.getEncryptedGuardrails(this.vault, block),
            this.reader.getContacts(this.vault, block),
        ]);
        return decryptContacts({ viewingKey: this.viewingKey, encrypted, contacts, recipients: policy.recipients });
    }
    /**
     * Runs the guardrails derive's checks on a planned payment, locally, before anything is proven:
     * a payment the guardrails refuse throws the `TyphoonError` the proof would fail with. The
     * derive runs at the proving block: the SNIP-36 virtual OS gives the transaction the base
     * block's info (`get_block_number()` is the proving block), so this checks at that block.
     */
    async checkGuardrails(plan) {
        const { policy, state } = await this.readGuardrails(plan.status);
        // Tokens without a rule of their own, under the limits for all tokens: price them as the
        // derive will, at the proving block, so a payment over the USDC limits (or of a token that
        // cannot be priced) is refused before anything is proven.
        let usdcValues;
        const refreshPrices = [];
        // A recipient with a limit of its own: every token of the payment is priced, as the derive does.
        const recipientLimited = recipientUsdcLimit(policy, paidBy(plan.payment)) !== undefined;
        if (hasUsdcLimits(policy) || recipientLimited) {
            usdcValues = [];
            const totals = new Map();
            for (const o of plan.payment.outflows)
                totals.set(o.token, (totals.get(o.token) ?? 0n) + o.amount);
            for (const [token, amount] of totals) {
                if (!recipientLimited && policy.tokenRules.some((r) => r.token === token))
                    continue;
                const priced = await this.reader.usdcValueOf(token, amount, Number(plan.status.provingBlock));
                if (priced.needsRefresh)
                    refreshPrices.push(token);
                usdcValues.push({ token, amount: priced.value });
            }
        }
        checkPayment(policy, state, plan.status.provingBlock, { ...plan.payment, ...(usdcValues ? { usdcValues } : {}) });
        // A shadow account's funding: only on an anonymizer Typhoon enabled (whose calls it checks).
        const funding = plan.payment.fundShadow;
        if (funding && !(await this.reader.getShadowAnonymizer(funding.anonymizer, Number(plan.status.provingBlock))).enabled) {
            throw new TyphoonError("TY_SHADOW_NOT_ENABLED", hex(funding.anonymizer));
        }
        // A contract interaction: what comes back must be worth what goes in, less 5%, at the prices
        // the registry kept (`is_fair_exchange` in the derive). Both tokens are priced, rule or not.
        const interaction = plan.payment.interaction;
        if (interaction) {
            const block = Number(plan.status.provingBlock);
            const [priceIn, priceOut] = await Promise.all([
                this.reader.priceOf(interaction.tokenIn, block),
                this.reader.priceOf(interaction.tokenOut, block),
            ]);
            if (priceIn.needsRefresh)
                refreshPrices.push(interaction.tokenIn);
            if (priceOut.needsRefresh)
                refreshPrices.push(interaction.tokenOut);
            if (!isFairExchange(interaction.amountIn, priceIn.priceX128, interaction.minOut, priceOut.priceX128)) {
                throw new TyphoonError("TY_MIN_OUT_TOO_LOW", `at least ${interaction.minOut} back for ${interaction.amountIn}`);
            }
        }
        return { refreshPrices: [...new Set(refreshPrices)] };
    }
    /**
     * Refuses, before anything is built or proven, a use of `protocol` the guardrails would refuse:
     * the owner does not list it, or the agent's authorization expired.
     */
    async checkProtocol(protocol, status) {
        const s = status ?? (await this.status());
        this.assertAgentMayAct(s);
        const { policy } = await this.readGuardrails(s);
        checkProtocolUse(policy, s.provingBlock, big(protocol));
    }
    /** The owner's guardrails and the vault's latest spend record, decrypted at the proving block. */
    async readGuardrails(s) {
        if (!s.guardrailsSet)
            throw new TyphoonError("TY_GUARDRAILS_UNSET");
        const block = Number(s.provingBlock);
        const policy = decryptGuardrails({
            owner: s.owner,
            viewingKey: this.viewingKey,
            encrypted: await this.reader.getEncryptedGuardrails(this.vault, block),
        });
        let state = GENESIS_STATE;
        if (s.agentTransactions > 0n) {
            // The derive reads the record of the previous slot; so does this.
            const identityKey = computeIdentityKey(this.vault, this.viewingKey, this.registry);
            const index = s.agentTransactions - 1n;
            state = decryptSpendState(identityKey, index, await this.reader.getStateSlot(stateSlotId(identityKey, index), block));
        }
        return { policy, state };
    }
    /**
     * Declares the payment or the contract interaction. Whether the guardrails allow it is decided
     * inside the proof.
     */
    plan(status, intent) {
        this.assertAgentMayAct(status);
        const common = { vault: this.vault, viewingKey: this.viewingKey, index: status.agentTransactions, salt: randomFelt() };
        let payment;
        if (intent.kind === "bridge-out") {
            if (intent.amount <= 0n)
                throw new Error("amount must be positive");
            if (intent.maxFee >= intent.amount)
                throw new Error("the most Circle may keep must be below the amount");
            const bridgeOut = this.bridgeOutOf(intent, NOTE_ID_PENDING);
            payment = { ...common, outflows: [{ token: bridgeOut.token, amount: bridgeOut.amount }], recipients: [], withdraws: false, bridgeOut };
        }
        else if (intent.kind === "shadow-fund") {
            if (intent.amount <= 0n)
                throw new Error("amount must be positive");
            const fundShadow = this.shadowFundingOf(intent);
            payment = { ...common, outflows: [{ token: fundShadow.token, amount: fundShadow.amount }], recipients: [], withdraws: false, fundShadow };
        }
        else if (intent.kind === "interact") {
            if (intent.amountIn <= 0n)
                throw new Error("amountIn must be positive");
            if (intent.minOut <= 0n)
                throw new Error("minOut must be positive: the least the vault accepts back");
            const interaction = this.interactionOf(intent, NOTE_ID_PENDING);
            if (interaction.adapter === this.vault)
                throw new Error("the adapter cannot be the vault");
            payment = {
                ...common,
                outflows: [{ token: interaction.tokenIn, amount: interaction.amountIn }],
                recipients: [],
                withdraws: false,
                interaction,
            };
        }
        else {
            if (intent.amount <= 0n)
                throw new Error("amount must be positive");
            const token = big(intent.token);
            const recipient = big(intent.recipient);
            const outgoing = recipient !== this.vault;
            payment = {
                ...common,
                outflows: outgoing ? [{ token, amount: intent.amount }] : [],
                recipients: outgoing ? [recipient] : [],
                withdraws: outgoing && intent.kind === "withdraw",
            };
        }
        return { status, payment, declaration: this.declare(payment) };
    }
    bridgeOutOf(intent, noteId) {
        return {
            adapter: big(intent.adapter),
            token: big(intent.token),
            amount: intent.amount,
            mintRecipient: intent.mintRecipient,
            maxFee: intent.maxFee,
            minFinalityThreshold: intent.minFinalityThreshold,
            destinationDomain: intent.destinationDomain,
            noteId,
        };
    }
    /** The funding of the vault's own shadow account the intent names: the account, recomputed here as the derive does. */
    shadowFundingOf(intent) {
        const anonymizer = big(intent.anonymizer);
        return {
            anonymizer,
            dappName: intent.dappName,
            nonce: intent.nonce,
            account: shadowAccountAddress(this.vault, this.viewingKey, anonymizer, intent.dappName, intent.nonce),
            token: big(intent.token),
            amount: intent.amount,
        };
    }
    interactionOf(intent, noteId) {
        return {
            adapter: big(intent.adapter),
            calldata: intent.calldata(noteId).map(big),
            tokenIn: big(intent.tokenIn),
            amountIn: intent.amountIn,
            tokenOut: big(intent.tokenOut),
            minOut: intent.minOut,
        };
    }
    declare(payment) {
        return {
            contractAddress: hex(this.registry),
            computeAdditionalData: encodeGuardedPayment(payment).map(hex),
            invokeAdditionalData: [],
        };
    }
    /**
     * The interaction's final declaration, once the STRK20 SDK created the vault's open note for
     * its output: the planned one, its adapter calldata naming that note.
     */
    declareInteraction(plan, intent, args) {
        const noteId = onlyOpenNote(args, intent.kind === "interact" ? intent.tokenOut : intent.token);
        plan.payment =
            intent.kind === "interact"
                ? { ...plan.payment, interaction: this.interactionOf(intent, noteId) }
                : { ...plan.payment, bridgeOut: this.bridgeOutOf(intent, noteId) };
        plan.declaration = this.declare(plan.payment);
        return plan.declaration;
    }
    /**
     * Declares, proves and settles one guarded payment or contract interaction, and resolves only
     * once the settle transaction succeeded on-chain. `privateTransfers` is the STRK20 SDK instance
     * created for this vault with `agent.signer` (see `createAgentPrivateTransfers`); `paymaster`
     * (submitter.js) sends the transaction and pays its gas; the transaction pays Typhoon's fee and
     * the pool's out of the vault's private STRK. A guardrail
     * refusal comes back as a `TyphoonError` naming the rule: from `checkGuardrails` before
     * proving, from the proof itself, or from the settle's revert. A settle that was sent but whose
     * result could not be read comes back as a `TransactionUnconfirmedError` carrying its hash: it
     * may still go through, so it must not be paid again blindly. `status`, if given, fixes the
     * proving block (the one the discovery provider reads the pool at, so the SDK never picks a
     * note the proof cannot see yet). An interaction needs `open`, the STRK20 SDK's `Open` marker.
     */
    async execute(intent, deps) {
        let plan = this.plan(deps.status ?? (await this.settledStatus()), intent);
        // A payment the guardrails refuse stops here, before a proof is built (10-60 s saved).
        const { refreshPrices } = await this.checkGuardrails(plan);
        if (refreshPrices.length > 0) {
            // The derive prices with the Ekubo average the registry kept: have it keep the current
            // price (anyone may; the paymaster sends it), then prove at a block after that.
            const transactionHash = await deps.paymaster.relay(refreshPrices.map((token) => ({ contractAddress: num.toHex(this.registry), entrypoint: "refresh_price", calldata: [num.toHex(token)] })));
            await confirmTransaction(this.reader.provider, transactionHash);
            // Proofs are made at latest - 10: wait until the proving block has the kept price.
            const deadline = Date.now() + 10 * 60_000;
            for (;;) {
                plan = this.plan(await this.settledStatus(), intent);
                if ((await this.checkGuardrails(plan)).refreshPrices.length === 0)
                    break;
                if (Date.now() > deadline)
                    throw new TyphoonError("TY_PRICE_STALE", "the refreshed price did not reach the proving block in time");
                await new Promise((resolve) => setTimeout(resolve, 3_000));
            }
        }
        // A bridge out also prepays its release's fee.
        const moves = intent.kind === "bridge-out" ? 2n : 1n;
        // A guarded transaction pays Typhoon's fee to the registry: the guardrails derive sets it
        // and the registry's settle sends it to the treasury (unpaid, the settle reverts).
        const fees = { ...(await this.feesAt(plan.status.provingBlock, deps, moves)), treasury: this.registry };
        // The signer checks the actions the STRK20 SDK compiled match the declaration before signing.
        this.signer.preflight = (actions) => {
            checkAgentTransaction(this.vault, this.registry, this.viewingKey, actions, fees);
        };
        try {
            const builder = deps.privateTransfers.build({
                autoDiscover: { notes: "refresh", channels: "refresh" },
                autoSelectNotes: "naive",
                autoSetup: true,
                provingBlockId: { block_number: Number(plan.status.provingBlock) },
            });
            if (intent.kind === "bridge-out") {
                const open = deps.open;
                if (open === undefined)
                    throw new Error("a bridge out needs the STRK20 SDK's Open marker (deps.open)");
                // The amount goes from the vault's notes to the registry, which the settle puts back into
                // the vault's open note, reserved for the burn.
                builder
                    .with(intent.token, (t) => {
                    t.withdraw({ recipient: this.registry, amount: intent.amount });
                    t.transfer({ recipient: this.vault, amount: open });
                })
                    .computeAndInvoke((args) => this.declareInteraction(plan, intent, args));
            }
            else if (intent.kind === "shadow-fund") {
                // The amount goes from the vault's notes to the vault's own shadow account; nothing comes back.
                const funding = plan.payment.fundShadow;
                builder
                    .with(funding.token, (t) => t.withdraw({ recipient: funding.account, amount: funding.amount }))
                    .computeAndInvoke(() => plan.declaration);
            }
            else if (intent.kind === "interact") {
                const open = deps.open;
                if (open === undefined)
                    throw new Error("a contract interaction needs the STRK20 SDK's Open marker (deps.open)");
                // The input goes from the vault's notes to the adapter; the output into the vault's own
                // open note, which the registry's settle fills with what the adapter paid back.
                builder
                    .with(intent.tokenIn, (t) => t.withdraw({ recipient: intent.adapter, amount: intent.amountIn }))
                    .with(intent.tokenOut, (t) => t.transfer({ recipient: this.vault, amount: open }))
                    .computeAndInvoke((args) => this.declareInteraction(plan, intent, args));
            }
            else {
                builder
                    .with(intent.token, (t) => intent.kind === "transfer"
                    ? t.transfer({ recipient: intent.recipient, amount: intent.amount })
                    : t.withdraw({ recipient: intent.recipient, amount: intent.amount }))
                    .computeAndInvoke(() => plan.declaration);
            }
            this.addFees(builder, fees, moves);
            const transactionHash = await this.submit(builder.surplusTo(this.vault), deps.paymaster);
            return { transactionHash, plan };
        }
        catch (error) {
            if (error instanceof TransactionUnconfirmedError)
                throw error;
            throw typhoonErrorFrom(error) ?? error;
        }
        finally {
            this.signer.preflight = undefined;
        }
    }
    /** A bridge out's reservation, once `execute` settled it: what `release` spends. */
    reservationOf(plan) {
        const bridge = plan.payment.bridgeOut;
        if (!bridge || bridge.noteId === NOTE_ID_PENDING)
            throw new Error("not a settled bridge out");
        return { noteId: bridge.noteId, bridge };
    }
    /**
     * A bridge out's second transaction: spends the note `execute` reserved on exactly the burn it
     * reserved it for, through the bridge's adapter. It writes no spend record (the reservation
     * was counted). The proving block must be at or after the reservation's block, for the STRK20
     * SDK to find the note. Refused, before proving, if the owner since removed the protocol, the
     * recipient or withdrawals, or the agent's key expired; and if the note is no longer reserved
     * for this burn (say another payment spent it, which cancels the bridge out: the funds stay in
     * the vault).
     */
    async release(reservation, deps) {
        const status = deps.status ?? (await this.status());
        this.assertAgentMayAct(status);
        const { bridge, noteId } = reservation;
        const { policy } = await this.readGuardrails(status);
        checkProtocolUse(policy, status.provingBlock, bridge.adapter, { mintRecipient: bridge.mintRecipient });
        const calldata = buyParamsCalldata(bridge);
        const block = Number(status.provingBlock);
        const expected = reservationHash(this.vault, this.viewingKey, bridge.adapter, bridge.token, bridge.amount, calldata);
        if ((await this.reader.getReservation(noteId, block)) !== expected) {
            throw new TyphoonError("TY_NOT_RESERVED", "the note is not reserved for this burn (yet, at the proving block)");
        }
        const discover = deps.privateTransfers.discoverNotes;
        if (!discover)
            throw new Error("the STRK20 SDK instance cannot discover notes");
        const found = await discover.call(deps.privateTransfers, { tokens: [bridge.token], blockIdentifier: block });
        const note = found.notes.get(bridge.token)?.find((n) => big(n.id) === noteId);
        if (!note)
            throw new TyphoonError("TY_NOT_RESERVED", "the reserved note is spent, or not visible at the proving block yet");
        if (note.amount !== bridge.amount)
            throw new TyphoonError("TY_NOT_RESERVED", "the reserved note holds another amount");
        this.signer.preflight = async (actions) => {
            const release = checkAgentRelease(this.registry, actions);
            const spent = computeNoteId(release.note.channelKey, release.note.token, release.note.index);
            const hash = reservationHash(this.vault, this.viewingKey, release.adapter, release.token, release.amount, release.calldata);
            if (spent !== noteId || hash !== expected)
                throw new TyphoonError("TY_NOT_RESERVED");
        };
        try {
            const builder = deps.privateTransfers
                .build({ autoDiscover: { notes: "refresh", channels: "refresh" }, autoSetup: true, provingBlockId: { block_number: Number(status.provingBlock) } })
                .with(bridge.token, (t) => t.inputs(note).withdraw({ recipient: bridge.adapter, amount: bridge.amount }))
                .invoke(() => ({ contractAddress: hex(bridge.adapter), calldata: calldata.map(hex) }));
            // Typhoon's fee was paid by the bridge out; nothing else may be in it.
            return { transactionHash: await this.submit(builder, deps.paymaster) };
        }
        catch (error) {
            if (error instanceof TransactionUnconfirmedError)
                throw error;
            throw typhoonErrorFrom(error) ?? error;
        }
        finally {
            this.signer.preflight = undefined;
        }
    }
    /**
     * Claims value into the vault through a listed protocol (a transfer bridged in): the vault's
     * open note, filled by the protocol in the same transaction. Nothing leaves the vault, so
     * nothing counts against the limits; the owner must list the protocol and the agent be active.
     */
    async claim(intent, deps) {
        const status = deps.status ?? (await this.settledStatus());
        this.assertAgentMayAct(status);
        const protocol = big(intent.protocol);
        const token = big(intent.token);
        const open = deps.open;
        if (open === undefined)
            throw new Error("a claim needs the STRK20 SDK's Open marker (deps.open)");
        const { policy } = await this.readGuardrails(status);
        checkProtocolUse(policy, status.provingBlock, protocol);
        const fees = await this.feesAt(status.provingBlock, deps);
        this.signer.preflight = (actions) => {
            if (checkAgentInflow(this.vault, this.registry, actions, fees) !== protocol)
                throw new TyphoonError("TY_PAYMENT_MISMATCH", "another protocol");
        };
        let noteId;
        try {
            const builder = deps.privateTransfers
                .build({ autoDiscover: { notes: "refresh", channels: "refresh" }, autoSelectNotes: "naive", autoSetup: true, provingBlockId: { block_number: Number(status.provingBlock) } })
                .with(token, (t) => t.transfer({ recipient: this.vault, amount: open }))
                .computeAndInvoke((args) => {
                noteId = onlyOpenNote(args, token);
                return {
                    contractAddress: hex(protocol),
                    computeAdditionalData: intent.computeData.map(hex),
                    invokeAdditionalData: intent.invokeData(noteId).map(hex),
                };
            });
            this.addFees(builder, fees);
            const transactionHash = await this.submit(builder.surplusTo(this.vault), deps.paymaster);
            return { transactionHash, noteId: noteId };
        }
        catch (error) {
            if (error instanceof TransactionUnconfirmedError)
                throw error;
            throw typhoonErrorFrom(error) ?? error;
        }
        finally {
            this.signer.preflight = undefined;
        }
    }
    /**
     * Uses the vault's shadow account: it makes the intent's calls, then the shadow account contract
     * pays each token of `collect` back into a new note of the vault's, in the same transaction.
     * Nothing leaves the vault's notes, so nothing counts against the limits; the owner must list
     * Shadow Accounts and the agent be active. A call that brings nothing back still spends one of
     * the vault's notes into an equal one (the pool takes no transaction that writes nothing).
     */
    async shadowCall(intent, deps) {
        const status = deps.status ?? (await this.settledStatus());
        this.assertAgentMayAct(status);
        const anonymizer = big(intent.anonymizer);
        const tokens = intent.collect.map((c) => big(c.token));
        if (new Set(tokens).size !== tokens.length)
            throw new Error("bring each token back once");
        if (intent.calls.length === 0 && intent.collect.length === 0)
            throw new Error("nothing to do: no calls and nothing to bring back");
        const { policy } = await this.readGuardrails(status);
        checkProtocolUse(policy, status.provingBlock, anonymizer);
        const account = shadowAccountAddress(this.vault, this.viewingKey, anonymizer, intent.dappName, intent.nonce);
        const open = deps.open;
        if (intent.collect.length > 0 && open === undefined)
            throw new Error("bringing tokens back needs the STRK20 SDK's Open marker (deps.open)");
        const block = Number(status.provingBlock);
        // Nothing to bring back: one note of the vault's, spent into an equal one, is what the
        // transaction writes. Any token the owner set a rule for will do.
        let note;
        if (intent.collect.length === 0) {
            const discover = deps.privateTransfers.discoverNotes;
            if (!discover)
                throw new Error("the STRK20 SDK instance cannot discover notes");
            const ruled = policy.tokenRules.map((r) => r.token);
            const found = await discover.call(deps.privateTransfers, { tokens: ruled, blockIdentifier: block });
            const usable = ruled.flatMap((token) => (found.notes.get(token) ?? []).filter((n) => n.amount > 0n).map((n) => ({ token, note: n })));
            // A note a protocol filled (an open note) last: it may be reserved for a bridge out, which
            // spending it would cancel (the funds would stay in the vault).
            note = usable.find((u) => !u.note.open) ?? usable[0];
            if (!note)
                throw new Error("a shadow call that brings nothing back needs a note of the vault's to write; the vault has none");
        }
        let noteIds = [];
        const fees = await this.feesAt(status.provingBlock, deps);
        this.signer.preflight = (actions) => {
            if (checkAgentInflow(this.vault, this.registry, actions, fees) !== anonymizer)
                throw new TyphoonError("TY_PAYMENT_MISMATCH", "another protocol");
        };
        try {
            const builder = deps.privateTransfers.build({
                autoDiscover: { notes: "refresh", channels: "refresh" },
                autoSelectNotes: "naive",
                autoSetup: true,
                provingBlockId: { block_number: Number(status.provingBlock) },
            });
            if (note) {
                const { token, note: input } = note;
                builder.with(token, (t) => t.inputs(input).transfer({ recipient: this.vault, amount: input.amount }));
            }
            for (const c of intent.collect)
                builder.with(c.token, (t) => t.transfer({ recipient: this.vault, amount: open }));
            builder.computeAndInvoke((args) => {
                if (args.openNotes.length !== intent.collect.length) {
                    throw new TyphoonError("TY_PAYMENT_MISMATCH", "one open note of the vault's per token brought back");
                }
                const notes = intent.collect.map((c) => {
                    const matching = args.openNotes.filter((n) => big(n.token) === big(c.token));
                    if (matching.length !== 1)
                        throw new TyphoonError("TY_PAYMENT_MISMATCH", "one open note of the vault's per token brought back");
                    return { noteId: big(matching[0].noteId), token: big(c.token), policy: c.policy };
                });
                noteIds = notes.map((n) => n.noteId);
                return {
                    contractAddress: hex(anonymizer),
                    computeAdditionalData: [intent.dappName, intent.nonce].map(hex),
                    invokeAdditionalData: shadowInvokeData(intent.calls, notes).map(hex),
                };
            });
            this.addFees(builder, fees);
            const transactionHash = await this.submit(builder.surplusTo(this.vault), deps.paymaster);
            return { transactionHash, account, noteIds };
        }
        catch (error) {
            if (error instanceof TransactionUnconfirmedError)
                throw error;
            throw typhoonErrorFrom(error) ?? error;
        }
        finally {
            this.signer.preflight = undefined;
        }
    }
    assertAgentMayAct(status) {
        if (status.agentsPaused)
            throw new TyphoonError("TY_AGENTS_PAUSED");
        if (status.paused)
            throw new TyphoonError("TY_PAUSED");
        if (!status.agentActive)
            throw new TyphoonError("TY_NO_AGENT");
        if (!status.guardrailsSet)
            throw new TyphoonError("TY_GUARDRAILS_UNSET");
    }
    /**
     * What an agent transaction proven at `block` pays, privately: Typhoon's fee, as the vault
     * reads it there (`getAgentFee`); the paymaster pays the gas and the pool's fee. Refuses,
     * before proving, when the vault's private STRK does not cover it (`TY_NO_FEE_STRK`).
     */
    async feesAt(block, deps, moves = 1n) {
        const fee = await getAgentFee(this.cfg.provider, this.registry, block);
        const due = fee.amount * moves;
        const discover = deps.privateTransfers.discoverNotes;
        if (due > 0n && discover) {
            const found = await discover.call(deps.privateTransfers, { tokens: [fee.token], blockIdentifier: Number(block) });
            const held = (found.notes.get(fee.token) ?? []).reduce((sum, n) => sum + n.amount, 0n);
            if (held < due)
                throw new TyphoonError("TY_NO_FEE_STRK");
        }
        return fee;
    }
    /**
     * Typhoon's fee, withdrawn from the vault's STRK notes to `fees.treasury` (the rest comes back
     * as change): the registry for a guarded transaction, the treasury for an inflow.
     */
    addFees(builder, fees, moves = 1n) {
        if (fees.amount > 0n)
            builder.with(hex(fees.token), (t) => t.withdraw({ recipient: hex(fees.treasury), amount: fees.amount * moves }));
    }
    /**
     * Proves the built transaction, has the paymaster send it (it pays the gas and the pool's fee),
     * and resolves once it succeeded on-chain.
     */
    /** Whether the vault's private payments are on: the STRK20 pool has the vault's viewing key. */
    async privatePaymentsOn(block = "latest") {
        return (await getPoolPublicKey(this.reader.provider, this.pool, this.vault, block)) !== 0n;
    }
    /**
     * Turns on the vault's private payments, once: registers the vault's viewing key in the STRK20
     * pool (SetViewingKey and nothing else), signed with the agent key and proven on this machine.
     * The vault accepts it from its agent (vault.cairo `AgentCall::Register`: only the vault's own key,
     * never while paused, nothing moves, no Typhoon fee); Typhoon's paymaster pays the gas and the
     * pool's fee. Sends nothing when they are already on.
     */
    async register(deps) {
        if (await this.privatePaymentsOn())
            return { alreadyOn: true };
        const builder = deps.privateTransfers
            .build({ provingBlockId: { block_number: Number(deps.status.provingBlock) } })
            .register();
        try {
            return { alreadyOn: false, transactionHash: await this.submit(builder, deps.paymaster) };
        }
        catch (error) {
            if (error instanceof TransactionUnconfirmedError)
                throw error;
            throw typhoonErrorFrom(error) ?? error;
        }
    }
    async submit(builder, paymaster) {
        this.signer.lastSigned = undefined;
        let callAndProof;
        try {
            ({ callAndProof } = await builder.execute());
        }
        catch (error) {
            // The vault refuses an agent transaction by panicking in its custom signature check;
            // the pool then tries its two other signature paths, which the vault always refuses,
            // and reports only INVALID_SIGNATURE. Ask the vault itself why.
            throw (await this.vaultRefusal(error)) ?? error;
        }
        const transactionHash = await paymaster.settle(callAndProof.call, callAndProof.proof);
        // Sent is not paid: the settle can still revert (say the record slot was taken meanwhile).
        await confirmTransaction(this.reader.provider, transactionHash);
        return transactionHash;
    }
    /**
     * When proving failed with the pool's INVALID_SIGNATURE, the vault's own reason (a `TyphoonError`,
     * such as `TY_FEE_NOT_PAID` or `TY_PROTOCOL_NOT_ALLOWED`), read by calling the vault's
     * `is_custom_signature_valid` (a read, nothing is sent) with what the agent signed. Undefined
     * otherwise.
     */
    async vaultRefusal(error) {
        const text = error instanceof Error ? `${error.message} ${String(error.cause ?? "")}` : String(error);
        const signed = this.signer.lastSigned;
        if (!signed || !/INVALID_SIGNATURE|494e56414c49445f5349474e4154555245/i.test(text))
            return undefined;
        const calldata = [1n, this.pool, big(hash.getSelectorFromName("compile_actions")), BigInt(signed.calldata.length), ...signed.calldata, 0n, BigInt(signed.signature.length), ...signed.signature.map(big)];
        try {
            await this.reader.provider.callContract({ contractAddress: hex(this.vault), entrypoint: "is_custom_signature_valid", calldata: calldata.map(hex) });
            return undefined;
        }
        catch (refusal) {
            return typhoonErrorFrom(refusal);
        }
    }
}
/** The one open note the STRK20 SDK created for this transaction, of `token`: its id. */
function onlyOpenNote(args, token) {
    const notes = args.openNotes.filter((n) => big(n.token) === big(token));
    if (args.openNotes.length !== 1 || notes.length !== 1) {
        throw new TyphoonError("TY_PAYMENT_MISMATCH", "expected exactly one open note, for what comes back into the vault");
    }
    return big(notes[0].noteId);
}
/**
 * Wires the STRK20 SDK to a Typhoon vault. Pass its `createPrivateTransfers` factory and the
 * proving / discovery providers (instances or `{ url, ... }` configs).
 */
export function createAgentPrivateTransfers(createPrivateTransfers, agent, params) {
    return createPrivateTransfers({
        account: { address: hex(agent.vault), signer: agent.signer },
        viewingKeyProvider: { getViewingKey: async () => big(params.viewingKey) },
        provingProvider: params.provingProvider,
        discoveryProvider: params.discoveryProvider,
        poolContractAddress: hex(big(params.pool)),
    });
}
