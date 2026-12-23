// Stable on-chain IDs. Append new entries without renumbering or reusing existing codes.
export const AVATAR_CODES = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"] as const
export type AvatarCode = (typeof AVATAR_CODES)[number]

export function defaultAvatar(index: number): AvatarCode {
  return AVATAR_CODES[index % AVATAR_CODES.length]
}

export function cleanAgentLabel(label: string): string {
  return Array.from(label.replace(/\s+/g, " ").trim()).slice(0, 40).join("")
}

// Two literal backslashes and a hash, inside the existing encrypted name field.
const separator = String.raw`\\#`

export function encodeProfile(label: string, avatar: AvatarCode): string {
  return cleanAgentLabel(label) + separator + avatar
}

/** Parse once at the storage boundary. Only a recognized final suffix is metadata.
 * Also accept a single backslash for clients that escaped the separator once. */
export function decodeProfile(stored: string): { label: string; avatar?: AvatarCode } {
  const name = stored.trim()
  const code = name.slice(-2)
  const avatar = AVATAR_CODES.find((id) => id === code)
  if (avatar) {
    for (const delimiter of [separator, String.raw`\#`]) {
      const suffix = delimiter + avatar
      if (name.endsWith(suffix) && name.length > suffix.length) {
        return { label: cleanAgentLabel(name.slice(0, -suffix.length)), avatar }
      }
    }
  }
  return { label: cleanAgentLabel(name) }
}
