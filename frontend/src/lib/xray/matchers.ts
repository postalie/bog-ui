// Xray rule matchers edited as text, one per line: domains (domain:, geosite:, ...) or IPs
// (CIDR, geoip:, ext:), the way a config file lists them.
export type MatcherKind = 'domain' | 'ip';

export const MATCHER_PREFIXES: Record<MatcherKind, string[]> = {
  domain: ['domain:', 'full:', 'keyword:', 'regexp:', 'geosite:', 'ext:'],
  ip: ['geoip:', 'ext:'],
};

// JSON keys whose arrays hold matchers of each kind; any other key's value is not one.
const LIST_KEYS: Record<MatcherKind, Set<string>> = {
  domain: new Set(['domain', 'domains']),
  ip: new Set(['ip', 'ips', 'expectIPs', 'expectedIPs', 'unexpectedIPs']),
};

const JSON_KEY = /^\s*"([A-Za-z]+)"\s*:/;

function isComment(line: string): boolean {
  return line.startsWith('#') || line.startsWith('//');
}

// Accepts what people paste: one per line, comma or space separated, or a JSON array cut out
// of a config ("domain": ["geosite:google", ...]). A regexp line is kept whole.
export function parseMatchers(text: string, kind: MatcherKind = 'domain'): string[] {
  const fromJson = matchersFromJson(text, kind);
  if (fromJson) return fromJson;
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (value: string) => {
    if (value && !seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  };
  for (const raw of text.split(/\r\n|\r|\n/)) {
    let line = raw.trim();
    if (!line || isComment(line)) continue;
    const key = JSON_KEY.exec(line);
    if (key) {
      if (!LIST_KEYS[kind].has(key[1])) continue;
      line = line.slice(key[0].length).trim();
    }
    const bare = line.replace(/^["']+/, '').replace(/["']?,?$/, '');
    if (kind === 'domain' && bare.startsWith('regexp:')) {
      push(bare);
      continue;
    }
    for (const token of line.split(/[\s,]+/)) {
      push(token.replace(/["'[\]{}();]/g, ''));
    }
  }
  return out;
}

// A whole rule or server, a list of them, or a plain JSON array of strings pasted in one piece.
function matchersFromJson(text: string, kind: MatcherKind): string[] | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const collect = (node: unknown): string[] => {
    if (typeof node === 'string') return [node.trim()];
    if (Array.isArray(node)) return node.flatMap(collect);
    if (node && typeof node === 'object') {
      const record = node as Record<string, unknown>;
      return [...LIST_KEYS[kind]].flatMap((key) => collect(record[key] ?? []));
    }
    return [];
  };
  if (typeof value !== 'object' || value === null) return null;
  return [...new Set(collect(value).filter(Boolean))];
}

export type MatcherIssue = 'tooLong' | 'badRegexp' | 'emptyValue' | 'badIp';

const IPV4_CIDR = /^(\d{1,3})(\.\d{1,3}){3}(\/\d{1,2})?$/;
const IPV6_CIDR = /^[0-9a-f:]+:[0-9a-f:.]*(\/\d{1,3})?$/i;

// Mirrors what the server refuses (squad.go), plus an empty prefix or a malformed IP the
// core would reject.
export function matcherIssue(matcher: string, kind: MatcherKind = 'domain'): MatcherIssue | null {
  if (matcher.length > 512) return 'tooLong';
  const prefix = MATCHER_PREFIXES[kind].find((p) => matcher.startsWith(p));
  if (prefix && matcher.length === prefix.length) return 'emptyValue';
  if (kind === 'ip') {
    if (prefix) return null;
    if (IPV4_CIDR.test(matcher)) {
      const [address, bits] = matcher.split('/');
      const octetsOk = address.split('.').every((octet) => Number(octet) <= 255);
      return octetsOk && (bits === undefined || Number(bits) <= 32) ? null : 'badIp';
    }
    return IPV6_CIDR.test(matcher) ? null : 'badIp';
  }
  if (prefix === 'regexp:') {
    try {
      new RegExp(matcher.slice(prefix.length));
    } catch {
      return 'badRegexp';
    }
  }
  return null;
}
