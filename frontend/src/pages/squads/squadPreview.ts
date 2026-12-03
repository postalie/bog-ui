// Reads the facts a person checks first out of one client config of a squad preview.
export interface PreviewFacts {
  remark: string;
  proxy: string;
  balancer: { strategy: string; members: number } | null;
  rules: number;
  domainStrategy: string;
  dns: string[];
  logLevel: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function outboundAddress(outbound: Record<string, unknown>): string {
  const settings = isObject(outbound.settings) ? outbound.settings : {};
  const vnext = Array.isArray(settings.vnext) ? settings.vnext[0] : undefined;
  const servers = Array.isArray(settings.servers) ? settings.servers[0] : undefined;
  const target = isObject(vnext) ? vnext : isObject(servers) ? servers : settings;
  const address = typeof target.address === 'string' ? target.address : '';
  const port = typeof target.port === 'number' ? `:${target.port}` : '';
  return address ? `${address}${port}` : '';
}

export function previewFacts(config: unknown): PreviewFacts {
  const doc = isObject(config) ? config : {};
  const outbounds = (Array.isArray(doc.outbounds) ? doc.outbounds : []).filter(isObject);
  const routing = isObject(doc.routing) ? doc.routing : {};
  const balancers = (Array.isArray(routing.balancers) ? routing.balancers : []).filter(isObject);
  const dns = isObject(doc.dns) && Array.isArray(doc.dns.servers) ? doc.dns.servers : [];
  const log = isObject(doc.log) ? doc.log : {};

  const proxyOutbound = outbounds.find((ob) => ob.tag === 'proxy') ?? outbounds[0];
  const balancer = balancers[0];
  const selector = balancer && Array.isArray(balancer.selector) ? balancer.selector : [];
  const strategy =
    balancer && isObject(balancer.strategy) ? String(balancer.strategy.type ?? '') : '';

  return {
    remark: typeof doc.remarks === 'string' ? doc.remarks : '',
    proxy:
      proxyOutbound && !balancer
        ? [String(proxyOutbound.protocol ?? ''), outboundAddress(proxyOutbound)]
            .filter(Boolean)
            .join(' · ')
        : '',
    balancer: balancer ? { strategy, members: selector.length } : null,
    rules: Array.isArray(routing.rules) ? routing.rules.length : 0,
    domainStrategy: typeof routing.domainStrategy === 'string' ? routing.domainStrategy : '',
    dns: dns.map((server) =>
      typeof server === 'string' ? server : isObject(server) ? String(server.address ?? '') : '',
    ),
    logLevel: typeof log.loglevel === 'string' ? log.loglevel : '',
  };
}
