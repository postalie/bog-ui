export interface NavSection {
  to: string;
  titleKey?: string;
  label?: string;
}

export interface NavItem {
  to: string;
  titleKey: string;
  descKey: string;
  // Sections of one page, picked from the menu; the first is the page's default hash.
  sections?: NavSection[];
}

export interface NavGroup {
  key: string;
  titleKey: string;
  items: NavItem[];
}

// Every panel route appears in exactly one group; the command palette still lists them all.
export const NAV_GROUPS: NavGroup[] = [
  {
    key: 'pulse',
    titleKey: 'bog.nav.pulse',
    items: [
      {
        to: '/',
        titleKey: 'bog.nav.overview',
        descKey: 'bog.nav.overviewDesc',
      },
      { to: '/nodes', titleKey: 'menu.nodes', descKey: 'bog.nav.nodesDesc' },
    ],
  },
  {
    key: 'users',
    titleKey: 'bog.nav.users',
    items: [
      {
        to: '/clients',
        titleKey: 'menu.clients',
        descKey: 'bog.nav.clientsDesc',
      },
      { to: '/squads', titleKey: 'menu.squads', descKey: 'bog.nav.squadsDesc' },
    ],
  },
  {
    key: 'network',
    titleKey: 'bog.nav.network',
    items: [
      {
        to: '/inbounds',
        titleKey: 'menu.inbounds',
        descKey: 'bog.nav.inboundsDesc',
      },
      {
        to: '/outbound',
        titleKey: 'menu.outbounds',
        descKey: 'bog.nav.outboundsDesc',
      },
      {
        to: '/routing',
        titleKey: 'menu.routing',
        descKey: 'bog.nav.routingDesc',
      },
      {
        to: '/xray',
        titleKey: 'bog.nav.core',
        descKey: 'bog.nav.coreDesc',
        sections: [
          { to: '/xray#basic', titleKey: 'pages.xray.basicTemplate' },
          { to: '/xray#balancer', titleKey: 'pages.xray.Balancers' },
          { to: '/xray#dns', label: 'DNS' },
          { to: '/xray#advanced', titleKey: 'pages.xray.advancedTemplate' },
        ],
      },
    ],
  },
  {
    key: 'subscription',
    titleKey: 'bog.nav.subscription',
    items: [
      { to: '/hosts', titleKey: 'menu.hosts', descKey: 'bog.nav.hostsDesc' },
      {
        to: '/settings#subscription',
        titleKey: 'bog.nav.subSettings',
        descKey: 'bog.nav.subSettingsDesc',
        sections: [
          {
            to: '/settings#subscription',
            titleKey: 'pages.xray.basicTemplate',
          },
          { to: '/settings#subscription-formats', titleKey: 'menu.subFormats' },
        ],
      },
    ],
  },
  {
    key: 'system',
    titleKey: 'bog.nav.system',
    items: [
      {
        to: '/settings#domains',
        titleKey: 'bog.deployment.title',
        descKey: 'bog.nav.domainsDesc',
      },
      {
        to: '/settings#plugins',
        titleKey: 'bog.plugins.title',
        descKey: 'bog.nav.pluginsDesc',
      },
      {
        to: '/settings#general',
        titleKey: 'pages.settings.panelSettings',
        descKey: 'bog.nav.panelDesc',
      },
      {
        to: '/settings#security',
        titleKey: 'pages.settings.securitySettings',
        descKey: 'bog.nav.securityDesc',
      },
      {
        to: '/settings#telegram',
        titleKey: 'bog.nav.alerts',
        descKey: 'bog.nav.alertsDesc',
        sections: [
          {
            to: '/settings#telegram',
            titleKey: 'pages.settings.TGBotSettings',
          },
          { to: '/settings#email', titleKey: 'pages.settings.emailSettings' },
        ],
      },
      { to: '/api-docs', titleKey: 'menu.apiDocs', descKey: 'bog.nav.apiDesc' },
    ],
  },
];

const SUBSCRIPTION_HASHES = new Set(['#subscription', '#subscription-formats']);

export function isItemActive(item: NavItem, pathname: string, hash: string): boolean {
  const [path, itemHash] = item.to.split('#');
  const current = pathname === '' ? '/' : pathname;
  if (path !== current) return false;
  if (path !== '/settings') return true;
  const activeHash = hash || '#general';
  if (itemHash === 'subscription') return SUBSCRIPTION_HASHES.has(activeHash);
  if (itemHash === 'telegram') return ['#telegram', '#email'].includes(activeHash);
  return `#${itemHash}` === activeHash;
}

export function activeGroupKey(pathname: string, hash: string): string | null {
  for (const group of NAV_GROUPS) {
    if (group.items.some((item) => isItemActive(item, pathname, hash))) return group.key;
  }
  return null;
}

export function isSectionActive(
  section: NavSection,
  item: NavItem,
  pathname: string,
  hash: string,
): boolean {
  const [path, sectionHash] = section.to.split('#');
  if (path !== pathname || !item.sections) return false;
  const defaultHash = `#${item.sections[0].to.split('#')[1] ?? ''}`;
  return `#${sectionHash}` === (hash || defaultHash);
}
