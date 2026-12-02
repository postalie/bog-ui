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

export function setDnsServers(template: ClientTemplate, servers: unknown[]): ClientTemplate {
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

// Xray top-level config keys; a pasted object made only of these is merged section by section.
export const TEMPLATE_SECTIONS = [
  'log',
  'dns',
  'fakedns',
  'inbounds',
  'outbounds',
  'routing',
  'policy',
  'stats',
  'observatory',
  'burstObservatory',
  'api',
  'transport',
  'reverse',
  'metrics',
] as const;
const SECTION_SET = new Set<string>(TEMPLATE_SECTIONS);

// The squad keys arrive as this outbound, so the template must not define it.
export const PROXY_TAG = 'proxy';

const RULE_MATCHERS = [
  'domain',
  'ip',
  'port',
  'sourcePort',
  'source',
  'sourceIP',
  'localIP',
  'localPort',
  'user',
  'inboundTag',
  'protocol',
  'attrs',
  'process',
  'vlessRoute',
];

export class TemplateFragmentError extends Error {
  readonly key: string;
  constructor(key: string) {
    super(key);
    this.key = key;
  }
}

export interface TemplateAddition {
  rules: number;
  outbounds: number;
  inbounds: number;
  dnsServers: number;
  sections: string[];
}

const emptyAddition = (): TemplateAddition => ({
  rules: 0,
  outbounds: 0,
  inbounds: 0,
  dnsServers: 0,
  sections: [],
});

const isRule = (value: Record<string, unknown>) =>
  typeof value.outboundTag === 'string' || typeof value.balancerTag === 'string';
const isInbound = (value: Record<string, unknown>) =>
  typeof value.protocol === 'string' && ('port' in value || 'listen' in value);
const isOutbound = (value: Record<string, unknown>) => typeof value.protocol === 'string';
const isDnsServer = (value: Record<string, unknown>) =>
  typeof value.address === 'string' && !('protocol' in value);
const isSections = (value: Record<string, unknown>) =>
  Object.keys(value).length > 0 && Object.keys(value).every((key) => SECTION_SET.has(key));

// A rule with no matcher catches everything; rules added after it would never fire.
export function isCatchAllRule(rule: unknown): boolean {
  return isObject(rule) && !RULE_MATCHERS.some((key) => key in rule);
}

export function rulesOf(template: ClientTemplate): unknown[] {
  const routing = template.routing;
  return isObject(routing) && Array.isArray(routing.rules) ? routing.rules : [];
}

export function listOf(template: ClientTemplate, key: 'inbounds' | 'outbounds'): unknown[] {
  const list = template[key];
  return Array.isArray(list) ? list : [];
}

function withRules(template: ClientTemplate, rules: unknown[]): ClientTemplate {
  const routing = isObject(template.routing) ? template.routing : {};
  return { ...template, routing: { ...routing, rules } };
}

function insertRules(template: ClientTemplate, added: unknown[]): ClientTemplate {
  const rules = rulesOf(template);
  const at = rules.findIndex(isCatchAllRule);
  const next =
    at < 0 ? [...rules, ...added] : [...rules.slice(0, at), ...added, ...rules.slice(at)];
  let result = withRules(template, next);
  for (const rule of added) {
    if (isObject(rule) && (rule.outboundTag === 'direct' || rule.outboundTag === 'block')) {
      result = ensureStockOutbound(result, rule.outboundTag);
    }
  }
  return result;
}

const STOCK_OUTBOUNDS: Record<'direct' | 'block', Record<string, unknown>> = {
  direct: { tag: 'direct', protocol: 'freedom', settings: {} },
  block: {
    tag: 'block',
    protocol: 'blackhole',
    settings: { response: { type: 'http' } },
  },
};

function ensureStockOutbound(template: ClientTemplate, tag: 'direct' | 'block'): ClientTemplate {
  const outbounds = listOf(template, 'outbounds');
  if (outbounds.some((ob) => isObject(ob) && ob.tag === tag)) return template;
  return { ...template, outbounds: [...outbounds, STOCK_OUTBOUNDS[tag]] };
}

// Same tag replaces in place, so pasting a fixed outbound twice does not duplicate it.
function upsertTagged(list: unknown[], item: Record<string, unknown>): unknown[] {
  const index =
    typeof item.tag === 'string' ? list.findIndex((x) => isObject(x) && x.tag === item.tag) : -1;
  return index < 0 ? [...list, item] : list.map((x, i) => (i === index ? item : x));
}

function upsertList(
  template: ClientTemplate,
  key: 'inbounds' | 'outbounds',
  items: Record<string, unknown>[],
): ClientTemplate {
  if (key === 'outbounds' && items.some((item) => item.tag === PROXY_TAG)) {
    throw new TemplateFragmentError('bog.squad.tplProxyTag');
  }
  return {
    ...template,
    [key]: items.reduce(upsertTagged, listOf(template, key)),
  };
}

function addDnsServers(template: ClientTemplate, servers: unknown[]): ClientTemplate {
  const dns = isObject(template.dns) ? template.dns : {};
  const current = Array.isArray(dns.servers) ? dns.servers : [];
  return { ...template, dns: { ...dns, servers: [...current, ...servers] } };
}

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isObject(base) || !isObject(patch)) return patch;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) out[key] = deepMerge(base[key], value);
  return out;
}

function mergeSections(
  template: ClientTemplate,
  patch: Record<string, unknown>,
  added: TemplateAddition,
): ClientTemplate {
  let result = template;
  for (const [key, value] of Object.entries(patch)) {
    if ((key === 'inbounds' || key === 'outbounds') && Array.isArray(value)) {
      const items = value.filter(isObject);
      result = upsertList(result, key, items);
      added[key] += items.length;
    } else if (key === 'routing' && isObject(value)) {
      const { rules, balancers, ...rest } = value;
      result = { ...result, routing: deepMerge(result.routing, rest) };
      if (Array.isArray(balancers)) {
        const routing = result.routing as Record<string, unknown>;
        const current = Array.isArray(routing.balancers) ? routing.balancers : [];
        result = {
          ...result,
          routing: {
            ...routing,
            balancers: balancers.filter(isObject).reduce(upsertTagged, current),
          },
        };
      }
      if (Array.isArray(rules)) {
        result = insertRules(result, rules);
        added.rules += rules.length;
      }
      if (Object.keys(rest).length > 0 || Array.isArray(balancers)) added.sections.push(key);
    } else if (key === 'dns' && isObject(value)) {
      const { servers, ...rest } = value;
      result = { ...result, dns: deepMerge(result.dns, rest) };
      if (Array.isArray(servers)) {
        result = addDnsServers(result, servers);
        added.dnsServers += servers.length;
      }
      if (Object.keys(rest).length > 0) added.sections.push(key);
    } else {
      result = { ...result, [key]: deepMerge(result[key], value) };
      added.sections.push(key);
    }
  }
  return result;
}

// Users paste `"routing": {...}` or `{...}, {...}` cut out of a bigger config; braces are optional.
export function parseFragment(text: string): unknown {
  const trimmed = text.trim().replace(/,\s*$/, '');
  for (const candidate of [trimmed, `{${trimmed}}`, `[${trimmed}]`]) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // try the next wrapping
    }
  }
  throw new TemplateFragmentError('bog.squad.tplPasteInvalid');
}

// Puts each pasted piece where Xray expects it and reports what went in.
export function addFragment(
  template: ClientTemplate,
  fragment: unknown,
): { template: ClientTemplate; added: TemplateAddition } {
  const added = emptyAddition();
  const pieces = Array.isArray(fragment) ? fragment : [fragment];
  if (pieces.length === 0 || !pieces.every(isObject)) {
    throw new TemplateFragmentError('bog.squad.tplPasteUnknown');
  }
  let result = template;
  const rules = pieces.filter(isRule);
  const inbounds = pieces.filter((p) => !isRule(p) && isInbound(p));
  const outbounds = pieces.filter((p) => !isRule(p) && !isInbound(p) && isOutbound(p));
  const servers = pieces.filter((p) => !isRule(p) && !isOutbound(p) && isDnsServer(p));
  const sections = pieces.filter(
    (p) => !isRule(p) && !isOutbound(p) && !isDnsServer(p) && isSections(p),
  );
  if (
    rules.length + inbounds.length + outbounds.length + servers.length + sections.length !==
    pieces.length
  ) {
    throw new TemplateFragmentError('bog.squad.tplPasteUnknown');
  }
  if (rules.length > 0) result = insertRules(result, rules);
  if (inbounds.length > 0) result = upsertList(result, 'inbounds', inbounds);
  if (outbounds.length > 0) result = upsertList(result, 'outbounds', outbounds);
  if (servers.length > 0) result = addDnsServers(result, servers);
  added.rules += rules.length;
  added.inbounds += inbounds.length;
  added.outbounds += outbounds.length;
  added.dnsServers += servers.length;
  for (const patch of sections) result = mergeSections(result, patch, added);
  added.sections = [...new Set(added.sections)];
  return { template: result, added };
}

export interface TemplatePreset {
  key: string;
  group: 'rules' | 'dns';
  fragment: unknown;
}

export const TEMPLATE_PRESETS: TemplatePreset[] = [
  {
    key: 'tplBlockAds',
    group: 'rules',
    fragment: {
      type: 'field',
      domain: ['geosite:category-ads-all'],
      outboundTag: 'block',
    },
  },
  {
    key: 'tplDirectPrivate',
    group: 'rules',
    fragment: [
      { type: 'field', ip: ['geoip:private'], outboundTag: 'direct' },
      { type: 'field', domain: ['geosite:private'], outboundTag: 'direct' },
    ],
  },
  {
    key: 'tplDirectRu',
    group: 'rules',
    fragment: [
      {
        type: 'field',
        domain: ['domain:ru', 'domain:su', 'domain:xn--p1ai', 'geosite:category-ru'],
        outboundTag: 'direct',
      },
      { type: 'field', ip: ['geoip:ru'], outboundTag: 'direct' },
    ],
  },
  {
    key: 'tplBlockTorrent',
    group: 'rules',
    fragment: { type: 'field', protocol: ['bittorrent'], outboundTag: 'block' },
  },
  {
    key: 'tplBlockQuic',
    group: 'rules',
    fragment: {
      type: 'field',
      network: 'udp',
      port: '443',
      outboundTag: 'block',
    },
  },
  {
    key: 'tplDnsCloudflare',
    group: 'dns',
    fragment: { address: 'https://1.1.1.1/dns-query' },
  },
  {
    key: 'tplDnsGoogle',
    group: 'dns',
    fragment: { address: 'https://8.8.8.8/dns-query' },
  },
  {
    key: 'tplDnsAdguard',
    group: 'dns',
    fragment: { address: 'https://94.140.14.14/dns-query' },
  },
];

// One line per rule / inbound / outbound / DNS server so a section reads without its JSON.
export function describeEntry(section: string, entry: unknown): string {
  if (typeof entry === 'string') return entry;
  if (!isObject(entry)) return JSON.stringify(entry);
  if (section === 'routing') {
    const match = RULE_MATCHERS.flatMap((key) => {
      const value = entry[key];
      if (value === undefined) return [];
      return [`${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`];
    });
    if (typeof entry.network === 'string') match.push(`network: ${entry.network}`);
    const target = entry.balancerTag ?? entry.outboundTag ?? '?';
    return `${match.join(' · ') || '*'} → ${String(target)}`;
  }
  if (section === 'dns') return String(entry.address ?? JSON.stringify(entry));
  const where =
    section === 'inbounds' ? ` ${String(entry.listen ?? '')}:${String(entry.port ?? '')}` : '';
  return `${String(entry.tag ?? '—')} · ${String(entry.protocol ?? '?')}${where}`;
}

// The list a section shows as rows, and how to write it back after a row is removed.
export function sectionEntries(template: ClientTemplate, section: string): unknown[] | null {
  if (section === 'routing') return rulesOf(template);
  if (section === 'inbounds' || section === 'outbounds') return listOf(template, section);
  if (section === 'dns') {
    const dns = template.dns;
    return isObject(dns) && Array.isArray(dns.servers) ? dns.servers : [];
  }
  return null;
}

export function removeEntry(
  template: ClientTemplate,
  section: string,
  index: number,
): ClientTemplate {
  const entries = sectionEntries(template, section);
  if (!entries) return template;
  const next = entries.filter((_, i) => i !== index);
  if (section === 'routing') return withRules(template, next);
  if (section === 'dns') return setDnsServers(template, next);
  return { ...template, [section]: next };
}

export function moveEntry(
  template: ClientTemplate,
  section: string,
  from: number,
  to: number,
): ClientTemplate {
  const entries = sectionEntries(template, section);
  if (!entries || to < 0 || to >= entries.length) return template;
  const next = [...entries];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  if (section === 'routing') return withRules(template, next);
  if (section === 'dns') return setDnsServers(template, next);
  return { ...template, [section]: next };
}
