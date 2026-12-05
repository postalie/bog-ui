// One "address" field stands for scheme, host, port and base path of a node's panel.
export interface NodeEndpoint {
  scheme: 'http' | 'https';
  address: string;
  port: number;
  basePath: string;
}

// Accepts "https://1.2.3.4:23456/secret/", "1.2.3.4:23456/secret" or "node.example.com";
// https is assumed when no scheme is typed, and its default port when none is given.
export function parseNodeEndpoint(input: string): NodeEndpoint | null {
  const raw = input.trim();
  if (!raw) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  const scheme = url.protocol.replace(/:$/, '').toLowerCase();
  if (scheme !== 'https' && scheme !== 'http') return null;
  const address = url.hostname.replace(/^\[|\]$/g, '');
  if (!address) return null;
  const port = url.port ? Number(url.port) : scheme === 'https' ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  let basePath = url.pathname || '/';
  if (!basePath.startsWith('/')) basePath = `/${basePath}`;
  if (!basePath.endsWith('/')) basePath = `${basePath}/`;
  return { scheme, address, port, basePath };
}

export function formatNodeEndpoint(e: Partial<NodeEndpoint>): string {
  if (!e.address) return '';
  const scheme = e.scheme || 'https';
  const host = e.address.includes(':') ? `[${e.address}]` : e.address;
  const defaultPort = scheme === 'https' ? 443 : 80;
  const port = e.port && e.port !== defaultPort ? `:${e.port}` : '';
  let basePath = e.basePath || '/';
  if (!basePath.startsWith('/')) basePath = `/${basePath}`;
  if (!basePath.endsWith('/')) basePath = `${basePath}/`;
  return `${scheme}://${host}${port}${basePath}`;
}

const privateV4 = [
  [10, 0, 8],
  [172, 16, 12],
  [192, 168, 16],
  [127, 0, 8],
  [169, 254, 16],
  [100, 64, 10],
] as const;

// A node on a private or loopback address needs "allow private address" to be reachable.
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const n = v4.slice(1).map(Number);
    const value = ((n[0] << 24) | (n[1] << 16) | (n[2] << 8) | n[3]) >>> 0;
    return privateV4.some(([a, b, bits]) => {
      const net = ((a << 24) | (b << 16)) >>> 0;
      const mask = (0xffffffff << (32 - bits)) >>> 0;
      return (value & mask) === (net & mask);
    });
  }
  if (h.includes(':')) {
    return h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
  }
  return false;
}
