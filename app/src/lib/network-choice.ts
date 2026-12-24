/** The network this page runs on, chosen in the network menu (`?network=bnb-testnet`). */
export const bnbSelected =
  typeof location !== "undefined" && new URLSearchParams(location.search).get("network") === "bnb-testnet"

/** BNB Chain testnet's id in the app's settings (`settings.chainId`), beside SN_MAIN and SN_SEPOLIA. */
export const BNB_TESTNET = "BNB_TESTNET"

export const isBnb = (chainId: string): boolean => chainId === BNB_TESTNET
