import { useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';

import { NAV_GROUPS, isItemActive } from './navGroups';

// Every page except the overview opens with the same heading, taken from the navigation.
export default function PageHeading() {
  const { t } = useTranslation();
  const { pathname, hash } = useLocation();
  if (pathname === '/' || pathname === '') return null;
  for (const group of NAV_GROUPS) {
    const item = group.items.find((candidate) => isItemActive(candidate, pathname, hash));
    if (!item) continue;
    return (
      <div className="bog-heading">
        <span className="bog-eyebrow">{t(group.titleKey)}</span>
        <h1 className="bog-heading-title bog-display">{t(item.titleKey)}</h1>
        <p className="bog-heading-desc">{t(item.descKey)}</p>
      </div>
    );
  }
  return null;
}
