// starknet.js signers that make the STRK20 SDK produce Typhoon-authorized proofs.
//
// The STRK20 SDK (`createPrivateTransfers({ account: { address, signer } })`) builds the virtual
// transaction for the vault and calls `signer.signTransaction([compile_actions call], details)`.
// These signers receive the full `compile_actions` calldata — every note, recipient and amount —
// so the agent signer can re-run the guardrails locally on exactly what it is about to sign.
import { CallData, ec, hash, num, } from "starknet";
import { decodeCompileCalldata } from "./actions.js";
import { actionsHash, agentAuthorizationHash, ownerAuthorizationHash } from "./auth.js";
import { ROLE_AGENT, ROLE_OWNER } from "./constants.js";
import { derivePublicKey } from "./crypto.js";
import { TyphoonError } from "./guardrails.js";
const big = (x) => BigInt(num.toHex(x));
const hex = (x) => num.toHex(x);
const COMPILE_ACTIONS = big(hash.getSelectorFromName("compile_actions"));
/** Extracts the single `compile_actions` call the pool will validate, refusing anything else. */
function compileCalldataOf(transactions, vault, pool) {
    if (transactions.length !== 1)
        throw new TyphoonError("TY_EXPECTED_ONE_CALL");
    const [call] = transactions;
    if (big(call.contractAddress) !== pool)
        throw new TyphoonError("TY_WRONG_POOL");
    const entry = call.entrypoint.startsWith("0x") ? big(call.entrypoint) : big(hash.getSelectorFromName(call.entrypoint));
    if (entry !== COMPILE_ACTIONS)
        throw new TyphoonError("TY_WRONG_SELECTOR");
    const calldata = CallData.toCalldata(call.calldata ?? []).map(big);
    if (calldata[0] !== vault)
        throw new TyphoonError("TY_WRONG_USER");
    return calldata;
}
/** The AI agent's signer. Signatures are `['agent', r, s]`. */
export class TyphoonAgentSigner {
    opts;
    key;
    vault;
    pool;
    preflight;
    /**
     * Run on every transaction's actions after `preflight`, before it is signed and proven: the
     * agent's check that no note it spends is already spent at the chain's head.
     */
    checkInputs;
    /** The last `compile_actions` calldata and signature it signed (see `Agent.vaultRefusal`). */
    lastSigned;
    constructor(opts) {
        this.opts = opts;
        this.key = big(opts.agentPrivateKey);
        this.vault = big(opts.vault);
        this.pool = big(opts.pool);
        this.preflight = opts.preflight;
    }
    async getPubKey() {
        return hex(derivePublicKey(this.key));
    }
    async signTransaction(transactions, details) {
        const calldata = compileCalldataOf(transactions, this.vault, this.pool);
        const { actions } = decodeCompileCalldata(calldata);
        if (this.preflight)
            await this.preflight(actions, calldata);
        if (this.checkInputs)
            await this.checkInputs(actions);
        const chainId = this.opts.chainId ?? details.chainId;
        const messageHash = agentAuthorizationHash({
            chainId,
            vault: this.vault,
            pool: this.pool,
            actionsHash: actionsHash(calldata),
        });
        const sig = ec.starkCurve.sign(hex(messageHash), hex(this.key));
        const signature = [hex(ROLE_AGENT), hex(sig.r), hex(sig.s)];
        this.lastSigned = { calldata, signature };
        return signature;
    }
    async signMessage(_typedData, _accountAddress) {
        throw new Error("TyphoonAgentSigner only signs STRK20 transactions of its vault");
    }
    async signDeployAccountTransaction(_t) {
        throw new Error("TyphoonAgentSigner only signs STRK20 transactions of its vault");
    }
    async signDeclareTransaction(_t) {
        throw new Error("TyphoonAgentSigner only signs STRK20 transactions of its vault");
    }
}
/**
 * The human's signer for vault actions outside the guardrails: registering the vault in STRK20,
 * shielding funds into it, or pulling everything back. Signatures are `['owner', r, s]` by the
 * vault's owner key — no wallet prompt and no wallet address.
 */
export class TyphoonOwnerSigner {
    opts;
    key;
    vault;
    pool;
    constructor(opts) {
        this.opts = opts;
        this.key = big(opts.ownerPrivateKey);
        this.vault = big(opts.vault);
        this.pool = big(opts.pool);
    }
    async getPubKey() {
        return hex(derivePublicKey(this.key));
    }
    async signTransaction(transactions, details) {
        const calldata = compileCalldataOf(transactions, this.vault, this.pool);
        const messageHash = this.hashFor(this.opts.chainId ?? details.chainId, calldata);
        const sig = ec.starkCurve.sign(hex(messageHash), hex(this.key));
        return [hex(ROLE_OWNER), hex(sig.r), hex(sig.s)];
    }
    /** The hash the owner key signs (for verification and tests). */
    hashFor(chainId, compileCalldata) {
        return ownerAuthorizationHash({
            chainId,
            vault: this.vault,
            pool: this.pool,
            actionsHash: actionsHash(compileCalldata),
        });
    }
    async signMessage(_typedData, _accountAddress) {
        throw new Error("TyphoonOwnerSigner only signs STRK20 transactions of its vault");
    }
    async signDeployAccountTransaction(_t) {
        throw new Error("not supported");
    }
    async signDeclareTransaction(_t) {
        throw new Error("not supported");
    }
}
