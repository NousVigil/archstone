# @archstone/schema

Schema Loader — loads and shape-validates a deployable Capability Definition Language (CDL)
manifest from disk (`capabilities.yaml`, `*.capability.yaml`, `*.resource.yaml`,
`bindings/*.binding.yaml`) against the canonical JSON Schema.

Part of [Archstone](https://github.com/NousVigil/archstone), an open-source
Capability Platform. This package is the first stage of the compiler pipeline
(`schema` → `compiler` → `runtime` → `cli`) — most users should install
[`@archstone/cli`](https://www.npmjs.com/package/@archstone/cli) instead of depending on
this package directly.

## Schema files

The JSON Schemas themselves are exported, as `@archstone/schema/schemas/<name>.schema.json` — for
example `@archstone/schema/schemas/cdl.schema.json`.

## License

Apache-2.0
