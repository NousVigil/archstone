- **Breaking: a declared `human-approval` or `consent-required` token now refuses the call until
  its binding has a gate.** A manifest that declares either token and has no `approval:` or
  `consent:` block used to execute; every call is now refused, while `apply` only warns
  (`approval-gate-missing`, `consent-gate-missing`). Add the gate before upgrading. An exhaustive
  `switch` on the denial reason also needs the four new members: `approval_pending`,
  `approval_refused`, `consent_pending` and `consent_refused`. A runtime older than this release
  ignores a gate in a newer IR and executes, so upgrade the compiler, the runtime and
  `@archstone/agent` together. (#165)
