import type { ApiSchemas } from "@/lib/api";

type Candidate = ApiSchemas["CandidateBaseUrlDTO"];

/** Names an address by where the agent runs, which is what people know. */
export function describeAddress({ kind, url }: Candidate): string {
  const host = url.replace(/^https?:\/\//, "");
  switch (kind as string) {
    case "loopback":
      return "On this computer";
    case "tailscale":
      return `On another computer, over Tailscale (${host})`;
    case "lan_ip":
      return `On another computer in this network (${host})`;
    case "mdns":
      return `On another computer in this network, by name (${host})`;
    default:
      return `Anywhere (${host})`;
  }
}

export function isThisComputer(url: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(url);
}

/** Returns the cleaned address, or what is wrong with it. */
export function checkAddress(raw: string): { url: string } | { error: string } {
  const cleaned = raw.trim();
  if (!/^https?:\/\//.test(cleaned)) {
    return { error: "The address must start with http:// or https://." };
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.search || parsed.hash) {
      return { error: "Leave out everything after ? or #." };
    }
  } catch {
    return { error: "This is not a web address." };
  }
  return { url: cleaned.replace(/\/+$/, "") };
}
