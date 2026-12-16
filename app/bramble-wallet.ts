import type { Plugin } from "vite"

// get-starknet v4's wallet picker lists installed wallets (any window.starknet_* object, which the
// Bramble extension injects as window.starknet_bramble) and offers "Install <wallet>" for the
// wallets in a private list inside its bundle (dist/ui.js). That list predates Bramble, the
// Starknet Foundation's wallet, so people without it were never offered it. This plugin adds
// Bramble's entry, taken from get-starknet v6's own list (@starknet-io/get-starknet-wallets 6.1.2).
// If a get-starknet update changes the bundle, the build fails here instead of silently dropping it.

const BRAMBLE = {
  id: "bramble",
  name: "Bramble",
  icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjggMTI4Ij48cmVjdCB3aWR0aD0iMTI4IiBoZWlnaHQ9IjEyOCIgZmlsbD0iI2ZmZjVlYyIvPjxwYXRoIGZpbGw9IiMyODI3MjkiIGZpbGwtcnVsZT0ibm9uemVybyIgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoMTQuMDggMTcuNjcwMikgc2NhbGUoMS40NzE3KSIgZD0iTSA0NS43MTEgMTkuNjYyIEMgNDkuNDg3IDE5Ljk0NSA1Mi45OTMgMjEuNjEyIDU1LjUxIDI0LjM2NSBDIDU4LjQwOSAyNy41MzcgNTkuNjMxIDMxLjc5NSA1OS4xMjYgMzYuMDUgQyA1OC4zMjEgNDIuNDY3IDU0LjIwNSA0Ny40NjggNDguNzAzIDUwLjYyOSBDIDU1Ljk4MyA0OC43MDQgNjAuNzI3IDQxLjczOSA2MS4xNTMgMzQuNDQ4IEMgNjEuNTA0IDI4LjQzOSA1OC42NTcgMjIuOTI1IDUzLjM4NiAxOS45NjkgQyA0OC40NzQgMTcuMjE1IDQyLjUyOCAxNy4zMDUgMzcuMjY3IDE5LjM4IEMgMzYuNDcxIDE4LjY4NSAzNS43OTkgMTcuOTM1IDM1LjE1IDE3LjAyOSBMIDI3Ljg5MiAxNy4zNjEgTCAyNy41ODQgMTcuMTcgQyAyNy41MTQgMTcuMTI2IDI3LjYxOSAxNi44ODMgMjcuNjc0IDE2LjgyIEwgMzMuNDY5IDEyLjcyMiBDIDMyLjY5MSA3LjI2MyAzNi4zMTMgMi45MzIgNDEuMTkzIDEuMDc5IEMgNDguNjU3IC0xLjc1NSA1Ny4wNDggMS4xNTMgNjEuMjQzIDcuOTI3IEMgNjMuNjA4IDExLjc0NCA2NC42NzcgMTYuMjI1IDY0LjMyNCAyMC43MjIgQyA2Ny4yMjMgMjQuOTUgNjguMjQ1IDMwLjE4OSA2Ny42OTggMzUuMjM1IEMgNjYuOTY0IDQxLjU2NSA2NC4wOSA0Ny40MDggNTkuNjc2IDUxLjk4MyBDIDU1LjExMyA1Ni43MTMgNDkuMTExIDU5LjY5NSA0Mi41NjIgNjAuNDIxIEMgMzkuNjY1IDYwLjc0MiAzNi44NSA2MC43MyAzMy45MzcgNjAuNDcgQyAzMC43NDIgNjAuMTg1IDI3LjY3NCA1OS42ODEgMjQuNTk4IDU5LjA0NiBMIDE0LjY0OCA2Mi45NjEgTCAwIDU2LjU2NiBMIDE3LjAzNSA0OC4xMjkgQyAxOC4zNzkgNDQuOTQ3IDE5Ljg2NCA0MS44NiAyMS41MjQgMzguODE2IEMgMjMuMDM2IDM2LjA3OSAyNC42MTggMzMuNDk1IDI2LjQ2NiAzMC45ODIgQyAzMS4wNzIgMjQuNzcyIDM3LjQyNiAxOS4wNDIgNDUuNzEgMTkuNjYzIEwgNDUuNzExIDE5LjY2MiBaIE0gNDAuMjc3IDkuMjE1IEMgMzkuMjI1IDkuNDYzIDM4LjY5NiAxMC40NiAzOC45ODQgMTEuNDUyIEMgMzkuMjMgMTIuMjk4IDQwLjE3NCAxMi44NiA0MS4wOTggMTIuNjM4IEMgNDIuMDIyIDEyLjQxNyA0Mi42MDEgMTEuNDc3IDQyLjM5NSAxMC41NTEgQyA0Mi4xOSA5LjYyNCA0MS4zMDIgOC45NzMgNDAuMjc3IDkuMjE0IEwgNDAuMjc3IDkuMjE1IFoiLz48L3N2Zz4=",
  downloads: {
    chrome: "https://chrome.google.com/webstore/detail/bramble-starknet-wallet/jcfafpefcpcejehepoednnollpeenpop",
  },
}

const LIST = "const wallets = ["

export function brambleWallet(): Plugin {
  return {
    name: "typhoon:bramble-wallet",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]@starknet-io[\\/]get-starknet[\\/]dist[\\/]ui\.js$/.test(id.split("?")[0])) return null
      if (code.split(LIST).length !== 2) {
        throw new Error("get-starknet's wallet list changed: update app/bramble-wallet.ts to keep Bramble in the wallet picker")
      }
      return { code: code.replace(LIST, `${LIST}\n  ${JSON.stringify(BRAMBLE)},`), map: null }
    },
  }
}
