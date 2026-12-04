- **A guarded `fetch` for REST calls, in `@archstone/provider-rest/guarded-fetch` (Node only).**
  `createGuardedFetch({ allowedHosts })` returns a function to pass as `InvokeOptions.fetchImpl`.
  It contacts listed hosts only, checks the address it actually connects to (metadata and
  link-local addresses are always refused; private ones need an exact entry), refuses redirects and
  plain `http` to public addresses, and limits time and response size. A refusal reads
  `request failed (<code>)`. The package root and `invokeRest`'s defaults are unchanged.
