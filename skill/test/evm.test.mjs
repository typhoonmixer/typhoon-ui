// The card wallet's Ethereum side (scripts/evm.js): addresses, EIP-191 and EIP-712 signatures, the
// SIWE text. The vectors were computed with viem 2 (privateKeyToAccount: address, signMessage,
// signTypedData) and @signinwithethereum/siwe 4.2.1 (the library Laso's x402 sign-in uses), on
// 2026-12-19; any change to evm.js that changes them breaks Laso sign-in or payment.
//
//   node --test skill/test/*.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import {
    BASE,
    checksumAddress,
    evmAddressOf,
    evmPrivateKey,
    personalSign,
    signTransferWithAuthorization,
    siweMessage,
    usdcText,
    usdcUnits,
} from "../typhoon-agentic-wallet/scripts/evm.js";

const VECTORS = {
    "1": {
        address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf",
        personal: "0x82787eb8eefeb3b99180d762c4c51b88b6a85dfae203ce7b76ba813a4108855a0bea7b549eeb8648d0f1d8adafb9e34d10480b634f7e5c741cbdb1697e3be0b91b",
        eip712: "0xa45ad022b64d2b6063b7575088313cfc92fb02a336133769eff50c4fc5a8516327a2023538578729707c1eace1e3b092ca7b8a1910fed5f477079290fce0ceae1b",
    },
    c0ffee: {
        address: "0xF5A5E415061470A8b9137959180901aEa72450a4",
        personal: "0x4804f18c3b01edf2ea94216559e90bea0e33e76f49c5f545542bff178fcfb8ca36757eb3262ad1e999ee8268e701dd58d29301d536177b207bde0b91fbdf22a81c",
        eip712: "0x11216cb0d83ff3b440c359d185bb26b1bc3a75f447a3504632cd961bdb0a47f44dc587c58f534c2274e8a93cba1ceb5e6cb06333c858e62c17a4784effb336901b",
    },
    "4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318": {
        address: "0x2c7536E3605D9C16a7a3D7b1898e529396a65c23",
        personal: "0x6b8d0b72e1a7c2c8ca3d1d8d190281623227931492c189045cce4d25255f981f07737fb740be38b91b3d0709a0e323f5f4c7bf72f3a9c2fab215f51bac7eb4cc1b",
        eip712: "0x95df3f75119f00317a61f78970b472ea8989ced620e9de6f9be3862336594c821ca5d228b82b5fc599ce68ccddbda46b92a9d31216f88c69641977bcfad34ff81c",
    },
};
const MESSAGE = "Sign in to Laso Finance\nnonce 123";
const DOMAIN = { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: BASE.USDC };
const transfer = (from) => ({ from, to: "0x3291e96b3bff7ed56e3ca8364273c5b4654b2b37", value: 5000000n, validAfter: 0n, validBefore: 1797000300n, nonce: `0x${"ab".repeat(32)}` });

test("addresses, personal_sign and TransferWithAuthorization signatures match viem", () => {
    for (const [hex, v] of Object.entries(VECTORS)) {
        const key = BigInt(`0x${hex}`);
        assert.equal(evmAddressOf(key), v.address);
        assert.equal(personalSign(key, MESSAGE), v.personal);
        assert.equal(signTransferWithAuthorization(key, DOMAIN, transfer(v.address)), v.eip712);
    }
});

test("EIP-55 checksums, and keys outside secp256k1 are refused", () => {
    assert.equal(checksumAddress("0x7e5f4552091a69125d5dfcb7b8c2659029395bdf"), "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf");
    assert.throws(() => evmPrivateKey("0x0"), /not a valid secp256k1 key/);
    assert.throws(() => evmPrivateKey("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"), /not a valid secp256k1 key/);
    assert.throws(() => evmPrivateKey("hello"), /not a hex/);
    assert.equal(evmPrivateKey("0x01"), 1n);
});

test("the SIWE text is the one @signinwithethereum/siwe writes for Laso's challenge", () => {
    const info = {
        domain: "laso.finance",
        uri: "https://laso.finance/auth",
        version: "1",
        nonce: "8611a78a2a61d5ce1f2e4982aafcea6e",
        issuedAt: "2026-12-19T21:46:39.959Z",
        resources: ["https://laso.finance/auth"],
        expirationTime: "2026-12-19T21:51:39.959Z",
        statement: "Sign in to Laso Finance",
    };
    assert.equal(
        siweMessage(info, VECTORS["1"].address, 8453),
        "laso.finance wants you to sign in with your Ethereum account:\n0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf\n\nSign in to Laso Finance\n\nURI: https://laso.finance/auth\nVersion: 1\nChain ID: 8453\nNonce: 8611a78a2a61d5ce1f2e4982aafcea6e\nIssued At: 2026-12-19T21:46:39.959Z\nExpiration Time: 2026-12-19T21:51:39.959Z\nResources:\n- https://laso.finance/auth",
    );
});

test("dollars and USDC base units", () => {
    assert.equal(usdcUnits("24.99"), 24_990_000n);
    assert.equal(usdcUnits("$5"), 5_000_000n);
    assert.equal(usdcUnits("1000.5"), 1_000_500_000n);
    assert.throws(() => usdcUnits("1.234"), /not a dollar amount/);
    assert.throws(() => usdcUnits("-5"), /not a dollar amount/);
    assert.equal(usdcText(24_990_000n), "24.99");
    assert.equal(usdcText(52_514n), "0.05");
});
