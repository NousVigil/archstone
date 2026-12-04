- **`@archstone/runtime`, `@archstone/agent`, `@archstone/cli`: the HTTP endpoint answers every
  request.** This applies to `archstone serve --http`, `createHttpHandler` and `mcpHandler()`: each
  request gets a complete response, and the response to a tool call that ran reports its outcome.
  Upgrading is recommended for anyone serving over HTTP.
