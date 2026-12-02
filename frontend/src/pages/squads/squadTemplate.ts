// Read and write the few client-template fields the squad page exposes as plain inputs, so a
// change there edits the same JSON the editor shows.
export type ClientTemplate = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseTemplate(text: string): ClientTemplate | null {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

export const stringifyTemplate = (template: ClientTemplate) => JSON.stringify(template, null, 2);

export function getDnsServers(template: ClientTemplate): string[] {
  const dns = template.dns;
  if (!isObject(dns) || !Array.isArray(dns.servers)) return [];
  return dns.servers.flatMap((server) => {
    if (typeof server === 'string') return [server];
    if (isObject(server) && typeof server.address === 'string') return [server.address];
    return [];
  });
}

export function setDnsServers(template: ClientTemplate, servers: string[]): ClientTemplate {
  const dns = isObject(template.dns) ? template.dns : {};
  return { ...template, dns: { ...dns, servers } };
}

export type LocalProxy = 'socks' | 'http';

function inboundsOf(template: ClientTemplate): unknown[] {
  return Array.isArray(template.inbounds) ? template.inbounds : [];
}

export function getLocalPort(template: ClientTemplate, protocol: LocalProxy): number | null {
  const inbound = inboundsOf(template).find((ib) => isObject(ib) && ib.protocol === protocol);
  return isObject(inbound) && typeof inbound.port === 'number' ? inbound.port : null;
}

// A cleared port drops the local listener; a port on a missing one adds it on loopback.
export function setLocalPort(
  template: ClientTemplate,
  protocol: LocalProxy,
  port: number | null,
): ClientTemplate {
  const inbounds = inboundsOf(template);
  const index = inbounds.findIndex((ib) => isObject(ib) && ib.protocol === protocol);
  let next: unknown[];
  if (port === null) {
    next = inbounds.filter((_, i) => i !== index);
  } else if (index >= 0) {
    next = inbounds.map((ib, i) => (i === index && isObject(ib) ? { ...ib, port } : ib));
  } else {
    const settings = protocol === 'socks' ? { auth: 'noauth', udp: true } : {};
    next = [
      ...inbounds,
      {
        tag: protocol === 'socks' ? 'mixed' : 'http',
        listen: '127.0.0.1',
        port,
        protocol,
        settings,
      },
    ];
  }
  return { ...template, inbounds: next };
}

export function getPath(template: ClientTemplate, section: string, key: string): string {
  const block = template[section];
  return isObject(block) && typeof block[key] === 'string' ? block[key] : '';
}

export function setPath(
  template: ClientTemplate,
  section: string,
  key: string,
  value: string,
): ClientTemplate {
  const block = isObject(template[section]) ? template[section] : {};
  return { ...template, [section]: { ...block, [key]: value } };
}
