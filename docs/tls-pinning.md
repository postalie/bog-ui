# Managed TLS fingerprint in bog-ui

The TLS tab of the inbound editor includes a certificate fingerprint wizard.
It creates a self-signed ECDSA P-256 **server leaf**, with critical `CA:FALSE`,
`DigitalSignature`, `serverAuth` and a SAN. The fingerprint is SHA-256 of the
leaf certificate DER, encoded as 64 hexadecimal characters. It is not an SPKI
hash, a CA fingerprint or a hash of PEM text.

## Use

1. Select the physical server and configure the listener and transport in
   Basics. Select TLS in Security. Save unrelated edits before opening the
   wizard for an existing inbound.
2. Set the client connection address, external port and client SNI separately.
   The certificate name defaults to `vpn.internal`, with 365 days of validity.
   A different client SNI does not request an ACME certificate for that name.
3. Choose direct TLS or the panel's managed nginx TLS passthrough. An external
   TLS terminator is unsupported because it presents a different certificate.
4. Apply. Existing inbounds are verified with an enabled, unexpired, attached
   user and the installed Xray binary. A newly created inbound gets no users
   or UUIDs: its initial status confirms the certificate endpoint only. Attach
   an existing user and apply from Edit for the complete transport check.
5. Reload the JSON subscription in your client. After explicit renewal, refresh
   static links, QR codes and profiles that contain the previous fingerprint.

Opening or closing the wizard, viewing the certificate, saving another setting
or changing SNI does not generate a replacement certificate. Retry reuses the
stored certificate. Changing its name or lifetime requires explicit renewal.
The wizard does not change transport paths, Host headers, UUIDs, quotas,
routing, sniffing or fingerprint impersonation settings.

## Verification and failure states

The physical node stores the key; the browser and master receive public
metadata and file references only. The native inbound/runtime service applies
the change to the selected node. That node must also have this bog-ui version.
Unavailable nodes fail the operation.

Before applying, the installed core checks the complete candidate configuration.
For nginx, the wizard checks the managed SNI map, rejects competing panel,
subscription, site and inbound routes, preserves PROXY protocol, tests the
candidate with `nginx -t`, and reloads the router. Custom maps must first be
reconciled with the panel's managed configuration.

Verification connects to the actual external address and SNI, checks the served
leaf fingerprint, validity and ALPN, then sends authenticated traffic through
a temporary Xray client. A wrong fingerprint must fail. Supported verifier
transports are TCP/raw, WebSocket, XHTTP, gRPC and HTTPUpgrade for VLESS, VMess,
Trojan and Shadowsocks; unsupported combinations are rejected.

`prepared` means stored but not enabled. `applied_on_node` means endpoint TLS
checked for a new inbound without users. `verified` means the complete
authenticated transport check passed. Failures attempt to restore the previous
inbound and nginx file. `rolled_back` confirms recovery; `intervention_required`
means recovery or a remote operation could not be confirmed. Inspect that job
and node before retrying. `out_of_sync` means a later edit changed the binding.

Host overrides are checked before applying. Resolve conflicting SNI, security,
address, verification, ECH or manual pin settings explicitly. The Host editor
offers **inherit** (empty pin list, follows the inbound) and **manual** pin
sources. Renewal with a conflicting manual Host pin is refused. No conflict
is resolved by enabling insecure certificate verification.

## Client formats

- Xray JSON exports `streamSettings.tlsSettings.pinnedPeerCertSha256` as the
  core's string field, without panel metadata or private certificate data.
  The reference validation core is Xray **26.11.9**.
- URI and QR exports use the existing protocol-specific serializer (`pcs` for
  VLESS/Trojan TLS parameters and the VMess JSON field). Import
  support is application/version dependent; a URI parameter alone does not
  prove enforcement. For Happ and Incy, verify the actual application's core
  and profile after import. No universal compatible app version is claimed.
- Mihomo exports the leaf hash as `fingerprint`, retaining `client-fingerprint`
  for uTLS impersonation. This mapping was checked against Mihomo **v1.19.19**
  `component/ca/fingerprint.go` and `adapter/outbound/vless.go`; it is not the
  `pin-sha256` SPKI field. Transport support still depends on the client version.
- Legacy Clash output omits profiles that require leaf pinning, preserving
  unrelated profiles. Use Xray JSON or a compatible Mihomo client for them.

## Storage and backup

Files live under `$XUI_DB_FOLDER/managed-tls/<certificate-id>/` in immutable
version directories. The directory is mode 0700, and key, certificate and
metadata files are mode 0600 on Linux. Renewal keeps old versions for rollback.
Metadata binds each version to its inbound; paths and ownership are validated
before reuse. A draft is bound after native inbound creation succeeds.

Back up the panel database **and** the complete `managed-tls` directory on each
physical node, plus the existing binary, nginx configuration and other
certificate stores. A database-only restore does not restore private keys.
Stop the service for a complete restore, restore both database and files with
their ownership and permissions, validate nginx, then start the service.
Never commit private keys or database backups to the source repository.
