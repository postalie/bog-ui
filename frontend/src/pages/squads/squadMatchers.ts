// Domain matchers of a squad client route, edited as text: one per line, the way Xray lists them.
export const MATCHER_PREFIXES = ['domain:', 'full:', 'keyword:', 'regexp:', 'geosite:', 'ext:'];

const JSON_KEY = /^\s*"([A-Za-z]+)"\s*:/;
const DOMAIN_KEYS = new Set(['domain', 'domains']);

function isComment(line: string): boolean {
  return line.startsWith('#') || line.startsWith('//');
}

// Accepts what people paste: one per line, comma or space separated, or a JSON array cut out
// of a config ("domain": ["geosite:google", ...]). A regexp line is kept whole.
export function parseMatchers(text: string): string[] {
  const fromJson = matchersFromJson(text);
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
    // From a pasted rule only the domain list counts: "outboundTag": "direct" is no matcher.
    const key = JSON_KEY.exec(line);
    if (key) {
      if (!DOMAIN_KEYS.has(key[1])) continue;
      line = line.slice(key[0].length).trim();
    }
    const bare = line.replace(/^["']+/, '').replace(/["']?,?$/, '');
    if (bare.startsWith('regexp:')) {
      push(bare);
      continue;
    }
    for (const token of line.split(/[\s,]+/)) {
      push(token.replace(/["'[\]{}();]/g, ''));
    }
  }
  return out;
}

// A whole rule, a list of rules or a plain JSON array of strings pasted in one piece.
function matchersFromJson(text: string): string[] | null {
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
      return [...collect(record.domain ?? []), ...collect(record.domains ?? [])];
    }
    return [];
  };
  if (typeof value !== 'object' || value === null) return null;
  return [...new Set(collect(value).filter(Boolean))];
}

export type MatcherIssue = 'tooLong' | 'badRegexp' | 'emptyValue';

// Mirrors what the server refuses (squad.go), plus an empty geosite:/ext: the core would reject.
export function matcherIssue(matcher: string): MatcherIssue | null {
  if (matcher.length > 512) return 'tooLong';
  const prefix = MATCHER_PREFIXES.find((p) => matcher.startsWith(p));
  if (prefix && matcher.length === prefix.length) return 'emptyValue';
  if (prefix === 'regexp:') {
    try {
      new RegExp(matcher.slice(prefix.length));
    } catch {
      return 'badRegexp';
    }
  }
  return null;
}
