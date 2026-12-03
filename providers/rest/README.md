# @archstone/provider-rest

REST provider — the only place HTTP appears in the Archstone pipeline. Maps a capability
call's typed input to an HTTP request per a binding's connector config, and maps the HTTP
response back to a result (or a fail-closed OK/DEGRADED/VIOLATION status) via the binding's
response mapping.

Part of [Archstone](https://github.com/NousVigil/archstone), an open-source
Capability Platform — most users should install
[`@archstone/cli`](https://www.npmjs.com/package/@archstone/cli) instead of depending on
this package directly.

## Guarded fetch (Node only)

`@archstone/provider-rest/guarded-fetch` builds a `fetch` for running a binding you do not fully
trust. Pass it as `InvokeOptions.fetchImpl`; nothing changes unless you do.

```ts
import { createGuardedFetch } from "@archstone/provider-rest/guarded-fetch";

const fetchImpl = createGuardedFetch({ allowedHosts: ["api.example.com", "*.core.example.com"] });
```

- Only listed hosts are contacted: an exact hostname or IP literal, or `*.suffix`. An empty list
  sends nothing.
- An entry is compared as text, ignoring case, with the hostname as the URL parser writes it, and
  one written any other way matches nothing: use `::1` or `[::1]`, not `0:0:0:0:0:0:0:1`, and the
  punycode form `xn--bcher-kva.example`, not `bücher.example`. `new URL(url).hostname` shows the form.
- The address connected to is the one that was checked. Link-local, cloud metadata, unspecified,
  multicast and unrecognised ranges are always refused. Private and loopback addresses are allowed
  only for an exactly listed host, and plain `http` only to such an address.
- A redirect is an error. The whole exchange has 30 seconds and the body 5 MiB; both limits can
  only be lowered. An encoded body is refused. No connection is reused and no proxy is used.
- A refused request reads `request failed (<code>)`: `EHOSTNOTLISTED`, `EADDRESSREFUSED`,
  `EPLAINTEXTREFUSED`, `EREDIRECTREFUSED`, `ETIMEDOUT`, `ERESPONSETOOLARGE`, and others. Neither
  the result nor the log line carries a host or an address.

It limits where requests go, not what they say: a binding still reads whatever `env` it is given.

## License

Apache-2.0
