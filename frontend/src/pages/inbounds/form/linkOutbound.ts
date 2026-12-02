import { fetchXrayConfig } from '@/hooks/useXraySetting';
import { parseOutboundLink } from '@/lib/xray/outbound-link-parser';

export interface LinkOutboundTemplate {
  tag: string;
  template: string;
  testUrl: string;
}

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

// Builds the Xray template with a share link appended as a new outbound (tag "ext-<name>"),
// ready for /panel/api/xray/update; a squad can then hand that outbound to its clients.
export async function templateWithLinkOutbound(
  link: string,
  name: string,
): Promise<LinkOutboundTemplate | null> {
  const outbound = await parseOutboundLink(link);
  if (!outbound) return null;
  const data = await fetchXrayConfig();
  const template = structuredClone(data.xraySetting) as { outbounds?: unknown[] };
  const outbounds = Array.isArray(template.outbounds) ? template.outbounds : [];
  const taken = new Set(outbounds.map((ob) => (ob as { tag?: string } | null)?.tag));
  const settings = (outbound.settings ?? {}) as { address?: string };
  const base = `ext-${slug(name) || slug(String(outbound.tag ?? '')) || slug(settings.address ?? '') || 'link'}`;
  let tag = base;
  for (let n = 2; taken.has(tag); n++) tag = `${base}-${n}`;
  outbound.tag = tag;
  template.outbounds = [...outbounds, outbound];
  return {
    tag,
    template: JSON.stringify(template, null, 2),
    testUrl: data.outboundTestUrl ?? '',
  };
}
