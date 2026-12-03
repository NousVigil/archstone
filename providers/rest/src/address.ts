// IP address classification for the guarded fetch. It is an allow-classification: an address is
// "public" or "private" only when it falls in a range recognised as such; everything else —
// including anything unparseable — is "refused".
//
// Node-only (imports node:net). Reachable from `./guarded-fetch` and never from the package root.

import { isIPv4, isIPv6 } from "node:net";

/**
 * - `public`  — globally routable unicast.
 * - `private` — loopback, RFC 1918, carrier-grade NAT (100.64/10) and IPv6 unique-local.
 * - `refused` — link-local, cloud metadata, unspecified, multicast, reserved, documentation,
 *   transition mechanisms that cannot be classified, and anything unrecognised.
 */
export type AddressClass = "public" | "private" | "refused";

/** Metadata endpoints that sit inside a range otherwise classified private or public. */
const METADATA_V4 = new Set([
  "100.100.100.200", // Alibaba Cloud
  "168.63.129.16", // Azure platform virtual IP
]);

function classifyV4(a: number, b: number, c: number, d: number): AddressClass {
  if (METADATA_V4.has(`${a}.${b}.${c}.${d}`)) return "refused";
  if (a === 0) return "refused"; // "this network", including the unspecified address
  if (a === 10 || a === 127) return "private";
  if (a === 100 && b >= 64 && b <= 127) return "private";
  if (a === 169 && b === 254) return "refused"; // link-local, including 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return "refused"; // IETF assignments, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return "refused"; // 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return "refused"; // benchmarking
  if (a === 198 && b === 51 && c === 100) return "refused"; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return "refused"; // TEST-NET-3
  if (a >= 224) return "refused"; // multicast, reserved, broadcast
  return "public";
}

/** The eight 16-bit groups of an address `isIPv6` accepted, with no zone id. */
function groupsOf(address: string): number[] {
  let text = address.toLowerCase();
  // A trailing dotted quad is two groups written another way.
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = "", tail] = text.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<string>(fill).fill("0"), ...right].map((g) => parseInt(g, 16));
}

/** Metadata endpoints inside the IPv6 unique-local range, as expanded groups. */
function isMetadataV6(g: number[]): boolean {
  // fd00:ec2::/32 — AWS instance and pod-identity endpoints.
  if (g[0] === 0xfd00 && g[1] === 0x0ec2) return true;
  const full = g.join(":");
  return (
    full === groupsOf("fd20:ce::254").join(":") || // Google Cloud
    full === groupsOf("fd00:c1::a9fe:a9fe").join(":") || // Oracle Cloud
    full === groupsOf("fd00:42::42").join(":") // Scaleway, as documented for cloud-init's datasource
  );
}

function classifyV6(g: number[]): AddressClass {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const embedded = (): AddressClass => classifyV4(g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff);

  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
    if (g5 === 0xffff) return embedded(); // ::ffff:a.b.c.d — IPv4-mapped
    if (g5 === 0 && g6 === 0 && g7 === 1) return "private"; // ::1
    return "refused"; // ::, and the deprecated IPv4-compatible form
  }
  if (g0 === 0x64 && g1 === 0xff9b) {
    // NAT64 well-known prefix: only a public embedded address is legitimate there (RFC 6052 §3.1).
    // Every other 64:ff9b:: form, the local-use 64:ff9b:1::/48 included, is refused.
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return embedded() === "public" ? "public" : "refused";
    return "refused";
  }
  if ((g0 & 0xfe00) === 0xfc00) return isMetadataV6(g) ? "refused" : "private"; // fc00::/7
  if ((g0 & 0xe000) === 0x2000) {
    if (g0 === 0x2001 && g1 < 0x0200) return "refused"; // 2001::/23 — IETF protocols, Teredo
    if (g0 === 0x2001 && g1 === 0x0db8) return "refused"; // documentation
    if (g0 === 0x2002) return "refused"; // 6to4
    if (g0 === 0x3fff && g1 < 0x1000) return "refused"; // documentation
    return "public";
  }
  return "refused"; // link-local, site-local, multicast, discard, and anything unassigned
}

export function classifyAddress(address: string): AddressClass {
  if (isIPv4(address)) {
    const [a, b, c, d] = address.split(".").map(Number) as [number, number, number, number];
    return classifyV4(a, b, c, d);
  }
  // A zone id only means something for a link-local address; refuse it rather than strip it.
  if (!address.includes("%") && isIPv6(address)) return classifyV6(groupsOf(address));
  return "refused";
}
