# Unattended install

Unattended install of the 3x-ui panel, with **per-instance credentials
generated on first boot** (never `admin/admin`, never a shared session secret).
Works on amd64 and arm64. [`test/`](test/) holds the installer smoke tests run by CI.

## How it works

`install.sh` runs unattended when `XUI_NONINTERACTIVE=1` or stdin is not a TTY.
Each instance installs and configures itself with random credentials.

## Unattended install knobs

`install.sh` reads these env vars in non-interactive mode (all optional; unset ⇒
secure random / default):

`XUI_ROLE` (`node` installs a node: random port and path, a self-signed
certificate and a `node-admin` token, printed as the address and token the
master's Add node dialog takes), `XUI_USERNAME`, `XUI_PASSWORD`, `XUI_PANEL_PORT`, `XUI_WEB_BASE_PATH`,
`XUI_SSL_MODE` (`none`|`ip`|`domain`, default `none`), `XUI_DOMAIN`,
`XUI_ACME_EMAIL`, `XUI_ACME_HTTP_PORT` (ACME HTTP-01 listener port, default `80`),
`XUI_SSL_IPV6` (optional IPv6 address to add to an `ip`-mode cert),
`XUI_SERVER_IP` (fallback IP for the displayed access URL when auto-detection fails),
`XUI_DB_TYPE` (`sqlite`|`postgres`), `XUI_DB_DSN`.

Domain deployment (Debian/Ubuntu; replaces the `XUI_SSL_MODE` prompt when set):
`XUI_WEB_DOMAIN` (panel domain), `XUI_SUB_DOMAIN` and `XUI_INBOUND_DOMAIN`
(both default to the panel domain), `XUI_NGINX` (`true`|`false`, default `false`),
`XUI_ACME_EMAIL`. The domains' DNS records must already point to the server: the
installer runs `x-ui setting -deployment`, which issues Let's Encrypt certificates
with certbot (HTTP-01 on port 80) and, with `XUI_NGINX=true`, installs
`nginx libnginx-mod-stream` and sets up the nginx SNI router described below.
A failed deployment aborts an unattended install.

Interactive installs ask only for the panel domain and an optional ACME email and
always use the nginx router, so the panel ends up at `https://<domain>/<basePath>`.

## nginx SNI router on :443

nginx owns public port 443 with a `stream` server (`ssl_preread`) and routes each
TLS connection by its server name, without terminating it:

- panel and subscription domains → nginx's own TLS server on a loopback port
  (Let's Encrypt certificates, PROXY protocol in, real client IP kept), which
  proxies subscription paths to the subscription server and everything else to
  the panel; both listen on `127.0.0.1` only;
- every other name (the inbound domain, REALITY SNIs, no SNI at all) →
  `127.0.0.1:<nginxFrontPort>` with a PROXY protocol header. Create the 443 front
  inbound there with *Accept PROXY protocol* enabled. Until it exists, those
  connections are closed, so a scanner never sees the panel certificate.

`nginxFrontPort` is allocated once (a free loopback port) and shown in
Settings → Domains and in `x-ui setting -deployment` output.

Files: `/etc/nginx/x-ui-stream.conf` (the router), `/etc/nginx/conf.d/x-ui.conf`
(port-80 ACME/redirect blocks for x-ui's names only, plus the internal TLS
server), and a marked `stream { include /etc/nginx/x-ui-stream.conf; }` block at
the end of `nginx.conf`. If `nginx.conf` already has its own `stream {}` block,
add that include inside it instead. Other sites are never rewritten: the
deployment refuses when another nginx server, another program or a local inbound
already uses port 443 (or a non-nginx program holds port 80) and names it.
Turning nginx mode off removes the router again.

Another program that serves its own sites on this server (a bot, a second web app)
shares port 443 by name instead of fighting over it: it listens on a loopback port
with `ssl proxy_protocol` and drops a file into `/etc/nginx/x-ui-sni.d/*.conf` with
one `name 127.0.0.1:<port>;` line per domain, then reloads nginx. x-ui never
rewrites that directory, and a name x-ui itself routes keeps going to x-ui.

Installs from the previous nginx mode (nginx terminating TLS on :443 in an http
server) keep working unchanged after an upgrade; apply the domains once more in
Settings → Domains (or rerun `x-ui setting -deployment ... -nginx=true`) to switch
to the router.

The resulting credentials are written to `/etc/x-ui/install-result.env` (mode 600).
