- **`archstone serve --http --host <addr>`, and the `ARCHSTONE_HTTP_HOST` env var
  (`@archstone/cli`).** Chooses the listen address; the flag wins, an empty env var counts as unset,
  and a `--host` with no address, given twice or written `--host=<addr>` stops the start. The
  startup log now states the address actually bound, with the real port under `--port 0`, and warns
  on a non-loopback one. A failure to listen (port in use, unknown address or host name) is one
  line and exit 1.
