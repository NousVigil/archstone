// The host-list matcher, shared by `invokeRest`'s caller-influenced-baseUrl allowlist and the
// guarded fetch (`./guarded-fetch`). Its own module so neither entry has to import the other.

// Lowercased defensively on both sides — hostnames are case-insensitive (RFC 4343), and a
// caller-supplied tenantId used inside ${caller.NAME} could otherwise bypass an allowlist
// entry authored in a different case.
//
// Exported deliberately, not incidentally: a deployer wiring up `allowedHosts` may want to
// validate/lint their own list against expected hostnames before passing it to `InvokeOptions`,
// so this is kept as stable public surface rather than folded into an unexported helper.
export function hostMatchesPattern(host: string, pattern: string): boolean {
  const h = host.toLowerCase();
  const p = pattern.toLowerCase();
  if (h === p) return true;
  if (p.startsWith("*.")) {
    // `p.slice(1)` keeps the leading "." from "*." (so "*.example.com".slice(1) === ".example.com").
    // That leading dot is load-bearing: without it, "evilexample.com".endsWith("example.com")
    // would be a false-positive prefix match. With it, only a real subdomain boundary matches —
    // "tenant-a.example.com".endsWith(".example.com") is true, "evilexample.com" is false.
    return h.endsWith(p.slice(1));
  }
  return false;
}
