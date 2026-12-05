import { hostingNode } from '@/lib/inbounds/hosting-node';
import type { NodeRecord } from '@/schemas/node';

export interface IpLimitTarget {
  nodeId?: number | null;
  originNodeGuid?: string;
}

export interface IpLimitBox {
  key: string;
  // Empty for this panel itself; the caller names it.
  nodeName: string;
  // null: a node build that does not report fail2ban yet, never treated as unable.
  usable: boolean | null;
}

export function ipLimitBoxes(
  targets: readonly IpLimitTarget[],
  nodes: readonly NodeRecord[],
  masterUsable: boolean,
): IpLimitBox[] {
  const boxes = new Map<string, IpLimitBox>();
  for (const target of targets) {
    if (target.nodeId == null) {
      boxes.set('master', { key: 'master', nodeName: '', usable: masterUsable });
      continue;
    }
    const node = hostingNode(nodes, target.nodeId, target.originNodeGuid);
    // A direct node's guid may be shared with another row, so only its id identifies the box.
    const key = !node
      ? `unknown:${target.nodeId}:${target.originNodeGuid ?? ''}`
      : node.transitive
        ? `sub:${node.guid}`
        : `node:${node.id}`;
    boxes.set(key, {
      key,
      nodeName: node?.name || node?.address || `#${target.nodeId}`,
      usable: node?.fail2banUsable ?? null,
    });
  }
  return [...boxes.values()];
}
