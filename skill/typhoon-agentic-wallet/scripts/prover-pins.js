// The local prover, one build per operating system, published as assets of the GitHub release
// PROVER_RELEASE in typhoonmixer/typhoon-releases (the release's SHA256SUMS lists the same hashes).
// `install` downloads only the build for this machine; the command runs it only if its bytes are
// exactly the SHA-256 pinned here, so the download host is not trusted (see cli.js, `localProver`).
export const PROVER_RELEASE = "prover-3f265c8b95f3";
export const PROVER_DOWNLOAD = "https://github.com/typhoonmixer/typhoon-releases/releases/download";
/** The release asset (and the file saved in scripts/) for each `${process.platform}-${process.arch}`. */
export const PROVER_FILES = {
    "linux-x64": "typhoon-prover-linux-x64",
    "darwin-arm64": "typhoon-prover-macos-arm64",
    "darwin-x64": "typhoon-prover-macos-x64",
    "win32-x64": "typhoon-prover-windows-x64.exe",
};
export const PROVER_SHA256 = {
    "linux-x64": "e25e94753ffafe6e825135d8e3103fc190bdc90d8471c30303e0c8abf6b559ad",
    "darwin-arm64": "7d9d55d3fdecafe7058d219fdc99a41c9df0f86d3e2ec566b9373a1a8db10bee",
    "darwin-x64": "4fba4d7d4426c2a08cbb3ae82ab90005027c9b98db188c1e9413015d38e4df20",
    "win32-x64": "a1cec2c7565a6c0f2c77463958d721766003b1abc59034862ff1df9b9b05095d",
};
/** This machine's platform key, e.g. "linux-x64", "darwin-arm64" (macOS), "win32-x64" (Windows). */
export function proverPlatform() {
    return `${process.platform}-${process.arch}`;
}
