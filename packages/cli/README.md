# @archstone/cli

The `archstone` command — compiles a Capability Definition Language (CDL) manifest to a
target-agnostic IR and serves it as MCP tools an AI agent can call.

Part of [Archstone](https://github.com/NousVigil/archstone), an open-source
**Capability Platform**: a company describes what it can do in CDL (business only, no
integration code); Archstone compiles that to IR; an emitter turns the IR into tools an
agent can discover and call.

## Install

```bash
npm install -g @archstone/cli
```

## Usage

```bash
# Draft a manifest from an OpenAPI document (or from Postgres: --source postgres --dsn-env <VAR>)
archstone init openapi.yaml --out manifest

# Compile a manifest: parse -> validate -> lower to IR, print a human report.
# --exposure shows what a model sees and what it never sees
archstone apply path/to/manifest [--exposure]

# Compile a manifest to a standalone IR artifact (archstone.ir.json by default)
archstone build path/to/manifest [--out path]

# Serve the compiled tools to an AI agent as MCP over stdio, or over HTTP with a bearer token
archstone serve path/to/manifest
archstone serve --http path/to/manifest --token <value>

# Replay a binding's golden fixture against the live backend; detect provider drift
archstone verify path/to/manifest

# What changed for an agent between two declarations; exits 1 if a change is breaking
archstone diff <before> <after>

# Offline pre-production checks
archstone doctor path/to/manifest

# Declare a field the backend started returning (interactive)
archstone adopt path/to/manifest

# Record a contract for existing read bindings, one live request each (interactive)
archstone record path/to/manifest

# Read your own execution audit records; nothing is uploaded
archstone audit <file...>
```

A manifest directory contains `capabilities.yaml`, `*.capability.yaml`, `*.resource.yaml`,
and `bindings/*.binding.yaml` — see the
[main repository README](https://github.com/NousVigil/archstone#readme) and
`examples/manifests/` for the full format and worked examples.

## License

Apache-2.0
