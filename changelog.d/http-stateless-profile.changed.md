- **`@archstone/runtime`: the HTTP endpoint follows MCP's stateless profile more strictly.** It
  accepts `POST` and `DELETE` and answers other methods with `405`, and it refuses a batch whose
  request ids are not distinct, as MCP requires. MCP clients that follow the specification need
  no change.
