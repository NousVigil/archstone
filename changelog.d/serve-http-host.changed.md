- **Breaking: `archstone serve --http` now binds loopback by default (`@archstone/cli`).** It
  listens on `127.0.0.1` instead of every interface. A client on the same host that connects to
  `127.0.0.1` needs no change. If you reach the server from another host, through a container port
  mapping, or over IPv6, say where to listen with `--host <addr>` or `ARCHSTONE_HTTP_HOST`: in a
  container that is `--host 0.0.0.0` (publish the port as `-p 127.0.0.1:8787:8787` when a proxy on
  the Docker host fronts it), and `--host ::1` for IPv6 loopback. A client whose `localhost` resolves
  only to `::1` should connect to `127.0.0.1`, or the server should be run with `--host ::1`. The
  server speaks plain HTTP, so terminate TLS in a reverse proxy or ingress in front of it.
