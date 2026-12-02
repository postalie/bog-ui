import { flattenXhttpExtra } from '@/schemas/protocols/stream/xhttp';
import { UTLS_FINGERPRINT_VALUES } from '@/schemas/primitives/options';

type Raw = Record<string, unknown>;

const ALPN_VALUES = new Set(['h3', 'h2', 'http/1.1']);
const FINGERPRINTS = new Set<string>(UTLS_FINGERPRINT_VALUES);
const HOST_CHECKED_NETWORKS = new Set(['ws', 'httpupgrade', 'xhttp']);
export const IMPORTABLE_PROTOCOLS = new Set([
  'vless',
  'vmess',
  'trojan',
  'shadowsocks',
  'hysteria',
]);

const asRecord = (value: unknown): Raw =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {};

/*
 * Copies a share link's transport onto our stream. theirs is the parsed outbound stream;
 * fresh(network) gives that network's inbound defaults, which the link's values override.
 */
export function importTransport(ours: Raw, theirs: Raw, fresh: (network: string) => Raw): Raw {
  const network = String(theirs.network ?? 'tcp');
  const key = `${network}Settings`;
  let slice = { ...fresh(network), ...asRecord(theirs[key]) };
  if (network === 'xhttp') slice = flattenXhttpExtra(slice) as Raw;
  // A hysteria link carries the client's own auth; ours lives on our clients.
  if (network === 'hysteria') delete slice.auth;
  // xray rejects a Host header other than the inbound's, so their domain would lock our clients out.
  if (HOST_CHECKED_NETWORKS.has(network)) {
    const ourSlice = asRecord(ours[key]);
    slice.host = typeof ourSlice.host === 'string' ? ourSlice.host : '';
  }
  const next: Raw = { network, security: ours.security, [key]: slice };
  for (const keep of ['tlsSettings', 'realitySettings', 'sockopt']) {
    if (ours[keep] !== undefined) next[keep] = ours[keep];
  }
  if (theirs.finalmask !== undefined) next.finalmask = theirs.finalmask;
  return next;
}

/*
 * Copies the link's TLS or REALITY details onto ours, which already has the right security
 * branch with our own keys. TLS keeps our SNI and certificates; REALITY takes their SNI as target.
 */
export function importSecurity(ours: Raw, theirs: Raw): Raw {
  const next: Raw = { ...ours };
  if (ours.security === 'tls') {
    const tls = asRecord(ours.tlsSettings);
    const link = asRecord(theirs.tlsSettings);
    const alpn = Array.isArray(link.alpn)
      ? link.alpn.filter((v): v is string => typeof v === 'string' && ALPN_VALUES.has(v))
      : [];
    const fingerprint = String(link.fingerprint ?? '');
    next.tlsSettings = {
      ...tls,
      ...(alpn.length ? { alpn } : {}),
      ...(typeof link.cipherSuites === 'string' && link.cipherSuites
        ? { cipherSuites: link.cipherSuites }
        : {}),
      settings: {
        ...asRecord(tls.settings),
        ...(FINGERPRINTS.has(fingerprint) ? { fingerprint } : {}),
      },
    };
  } else if (ours.security === 'reality') {
    const reality = asRecord(ours.realitySettings);
    const link = asRecord(theirs.realitySettings);
    const sni = String(link.serverName ?? '').trim();
    const fingerprint = String(link.fingerprint ?? '');
    const spiderX = String(link.spiderX ?? '');
    next.realitySettings = {
      ...reality,
      ...(sni ? { target: `${sni}:443`, serverNames: [sni] } : {}),
      settings: {
        ...asRecord(reality.settings),
        ...(sni ? { serverName: sni } : {}),
        ...(FINGERPRINTS.has(fingerprint) ? { fingerprint } : {}),
        ...(spiderX ? { spiderX } : {}),
      },
    };
  }
  return next;
}
