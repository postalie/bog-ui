import { Tag, Tooltip } from 'antd';
import { TeamOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { useSquadsQuery } from '@/api/queries/useSquads';

// Shows which squads give this outbound to their clients as an external key.
export default function HandoutBadge({ tag }: { tag?: string }) {
  const { t } = useTranslation();
  const { squads } = useSquadsQuery();
  if (!tag) return null;
  const names = squads
    .filter((squad) =>
      squad.items.some((item) => item.type === 'external' && item.outboundTag === tag),
    )
    .map((squad) => squad.name);
  if (names.length === 0) return null;
  return (
    <Tooltip title={`${t('pages.xray.outbound.handedOutBy')}: ${names.join(', ')}`}>
      <Tag color="blue" icon={<TeamOutlined aria-hidden />}>
        {names.length === 1 ? names[0] : `${t('menu.squads')}: ${names.length}`}
      </Tag>
    </Tooltip>
  );
}
