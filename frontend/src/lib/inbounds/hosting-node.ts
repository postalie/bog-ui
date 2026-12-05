import type { NodeRecord } from '@/schemas/node';

// hostingNode mirrors the backend NodeAddressBook.HostingAddress: a chained Master -> Node1 -> Node2
// inbound (nodeId=Node1, originNodeGuid=Node2) runs on Node2. Undefined for a master-local inbound.
export function hostingNode(
  nodes: readonly NodeRecord[],
  nodeId: number | null | undefined,
  originNodeGuid: string | undefined,
): NodeRecord | undefined {
  if (nodeId == null) return undefined;
  const withAddress = nodes.filter((n) => !!n.address);
  const direct = withAddress.find((n) => !n.transitive && n.id === nodeId);
  if (!direct) return undefined;
  // `node:<id>` is the master's synthNodeGuid key for a node whose own guid is shared or unusable.
  if (!originNodeGuid || originNodeGuid === direct.guid || originNodeGuid === `node:${direct.id}`) {
    return direct;
  }

  const directMatches = withAddress.filter((n) => !n.transitive && n.guid === originNodeGuid);
  if (directMatches.length === 1) return directMatches[0];

  const subNodes = withAddress.filter((n) => n.transitive && n.guid === originNodeGuid);
  return subNodes.find((n) => n.parentGuid === direct.guid) ?? subNodes[0] ?? direct;
}

export function hostingNodeAddress(
  nodes: readonly NodeRecord[],
  nodeId: number | null | undefined,
  originNodeGuid: string | undefined,
): string {
  return hostingNode(nodes, nodeId, originNodeGuid)?.address ?? '';
}
