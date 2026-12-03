// The dns block of a client Xray config, edited without losing fields the editor does not show.
export type DnsServer = string | DnsServerObject;

export interface DnsServerObject {
  address: string;
  port?: number;
  domains?: string[];
  expectIPs?: string[];
  expectedIPs?: string[];
  skipFallback?: boolean;
  queryStrategy?: string;
  [key: string]: unknown;
}

export interface DnsBlock {
  servers?: DnsServer[];
  queryStrategy?: string;
  disableFallback?: boolean;
  disableCache?: boolean;
  [key: string]: unknown;
}

export const DNS_QUERY_STRATEGIES = ['UseIP', 'UseIPv4', 'UseIPv6', 'UseSystem'];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The setting holds a full dns block or a bare server array (internal/xray/dnsconf); '' is unset.
export function parseDnsBlock(text: string): DnsBlock | null | undefined {
  if (text.trim() === '') return null;
  try {
    const value: unknown = JSON.parse(text);
    if (Array.isArray(value)) return { servers: value as DnsServer[] };
    return isObject(value) ? (value as DnsBlock) : undefined;
  } catch {
    return undefined;
  }
}

export function stringifyDnsBlock(block: DnsBlock | null): string {
  return block ? JSON.stringify(block, null, 2) : '';
}

export type DnsServerKind = 'doh' | 'doq' | 'tcp' | 'udp' | 'local' | 'fakedns';

export function dnsServerAddress(server: DnsServer): string {
  return typeof server === 'string' ? server : (server.address ?? '');
}

export function dnsServerKind(address: string): DnsServerKind {
  const lower = address.toLowerCase();
  if (lower === 'fakedns') return 'fakedns';
  if (lower === 'localhost') return 'local';
  if (/^(https|h2c)(\+local)?:\/\//.test(lower)) return 'doh';
  if (lower.startsWith('quic+local://')) return 'doq';
  if (/^tcp(\+local)?:\/\//.test(lower)) return 'tcp';
  return 'udp';
}

export function dnsServerDomains(server: DnsServer): string[] {
  return typeof server === 'string' ? [] : (server.domains ?? []);
}

export function dnsServerExpectIPs(server: DnsServer): string[] {
  if (typeof server === 'string') return [];
  return server.expectIPs ?? server.expectedIPs ?? [];
}

// A server with nothing but an address is written back as a plain string, as Xray lists it.
export function compactDnsServer(server: DnsServerObject): DnsServer {
  const cleaned: DnsServerObject = { ...server };
  for (const key of Object.keys(cleaned)) {
    if (key === 'address') continue;
    const value = cleaned[key];
    if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
      delete cleaned[key];
    }
  }
  if (cleaned.skipFallback === false) delete cleaned.skipFallback;
  return Object.keys(cleaned).length === 1 ? cleaned.address : cleaned;
}

export function asDnsServerObject(server: DnsServer): DnsServerObject {
  return typeof server === 'string' ? { address: server } : { ...server };
}

export interface DnsPreset {
  key: string;
  label: string;
  address: string;
}

// IP-literal DoH endpoints need no bootstrap resolver to reach them.
export const DNS_PRESETS: DnsPreset[] = [
  { key: 'cloudflare-doh', label: 'Cloudflare DoH', address: 'https://1.1.1.1/dns-query' },
  { key: 'google-doh', label: 'Google DoH', address: 'https://8.8.8.8/dns-query' },
  { key: 'quad9-doh', label: 'Quad9 DoH', address: 'https://9.9.9.9/dns-query' },
  { key: 'adguard-doh', label: 'AdGuard DoH', address: 'https://94.140.14.14/dns-query' },
  { key: 'adguard-doq', label: 'AdGuard DoQ', address: 'quic+local://dns.adguard-dns.com' },
  { key: 'cloudflare-udp', label: 'Cloudflare 1.1.1.1', address: '1.1.1.1' },
  { key: 'google-udp', label: 'Google 8.8.8.8', address: '8.8.8.8' },
  { key: 'yandex-udp', label: 'Yandex 77.88.8.8', address: '77.88.8.8' },
  { key: 'localhost', label: 'localhost', address: 'localhost' },
  { key: 'fakedns', label: 'FakeDNS', address: 'fakedns' },
];

export const DNS_DOMAIN_SUGGESTIONS = [
  'geosite:category-ru',
  'geosite:private',
  'geosite:google',
  'geosite:youtube',
  'geosite:telegram',
  'domain:ru',
];
