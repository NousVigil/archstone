# Deployable Manifests

> Like Kubernetes `deployment.yaml` — but for business capabilities.

---

## The iconic file

Every ecosystem has one file developers recognize:

| Ecosystem | Iconic file |
|---|---|
| OpenAPI | `openapi.yaml` |
| Terraform | `main.tf` |
| Docker | `docker-compose.yaml` |
| Kubernetes | `deployment.yaml` |
| **Archstone** | **`capabilities.yaml`** |

---

## File types

| Pattern | Schema | Role |
|---|---|---|
| **`capabilities.yaml`** | [`capabilities.schema.json`](../../packages/schema/schemas/capabilities.schema.json) | **Iconic company contract with the AI world** |
| `*.capability.yaml` | [`cdl.schema.json`](../../packages/schema/schemas/cdl.schema.json) | **One deployable capability** |
| `bindings/*.binding.yaml` | [`binding.schema.json`](../../packages/schema/schemas/binding.schema.json) | Implementation (how) |

---

## Example manifests (CDL 0.2)

- **`tourism/`** — the smallest one: the demo's single bound `tourism.search` capability.
- **`booking/`** — the original tourism example, now on CDL 0.2 (`effect`, `failures`, `ref`).
- **`bank/`** — the regulated-domain showcase: all three `effect` values, `failures`,
  `human-approval`, `lifecycle`, and `*.resource.yaml` Resource Definitions whose
  state is a `status` enum field + `date` timestamps.

- **`sql-reporting/`** — the same shape on a `sql` binding: a capability backed by Postgres, with
  isolation enforced by the database and checked by `archstone verify`. Needs a Postgres container
  to run end to end ([README](sql-reporting/README.md), and the
  [SQL connector guide](../../docs/guides/sql-connector.md) for each part); `apply` is offline.

All manifests validate against the [schemas](../../packages/schema/schemas/).

```
booking/                              bank/
├── capabilities.yaml                 ├── capabilities.yaml
├── tourism.search.capability.yaml    ├── banking.list-accounts.capability.yaml
├── tourism.book.capability.yaml      ├── banking.quote-transfer.capability.yaml
├── tourism.cancel.capability.yaml    ├── banking.initiate-transfer.capability.yaml
├── tourism.invoice.capability.yaml   ├── banking.generate-statement.capability.yaml
└── bindings/                         ├── banking.Account.resource.yaml
    └── tourism.search.binding.yaml   ├── banking.Beneficiary.resource.yaml
                                      ├── banking.Transfer.resource.yaml
                                      ├── banking.TransferQuote.resource.yaml
                                      ├── banking.Statement.resource.yaml
                                      └── bindings/
                                          └── banking.initiate-transfer.binding.yaml
```

### Company contract

[`capabilities.yaml`](booking/capabilities.yaml) declares:

- **Who:** `company.id: booking`
- **What:** list of capability IDs
- **Providers:** backend systems (`booking-api`, `crm`, `payment`)

This is the **catalog** — the company's promise to AI agents.

### Compile a manifest

`apply` takes the manifest directory, validates it and lowers it to IR. It is offline:

```bash
archstone apply examples/manifests/booking
```

From a checkout of this repository: `pnpm apply examples/manifests/booking`.

---

## Legacy CDL examples

Pre-manifest examples: [`../cdl/`](../cdl/) — superseded by `manifests/` layout.

---

*Manifests are deployable · `capabilities.yaml` is the iconic Archstone file*
