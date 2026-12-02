import { lazy } from 'react';
import type { ComponentType } from 'react';
import {
  ApartmentOutlined,
  ApiOutlined,
  ClusterOutlined,
  CrownOutlined,
  DashboardOutlined,
  ExportOutlined,
  GlobalOutlined,
  ImportOutlined,
  SettingOutlined,
  SwapOutlined,
  TeamOutlined,
  ToolOutlined,
} from '@ant-design/icons';

const pageLoaders = {
  index: () => import('@/pages/index/IndexPage'),
  inbounds: () => import('@/pages/inbounds/InboundsPage'),
  clients: () => import('@/pages/clients/ClientsPage'),
  squads: () => import('@/pages/squads/SquadsPage'),
  nodes: () => import('@/pages/nodes/NodesPage'),
  hosts: () => import('@/pages/hosts/HostsPage'),
  settings: () => import('@/pages/settings/SettingsPage'),
  xray: () => import('@/pages/xray/XrayPage'),
  apiDocs: () => import('@/pages/api-docs/ApiDocsPage'),
  sponsors: () => import('@/pages/sponsors/SponsorsPage'),
};

const IndexPage = lazy(pageLoaders.index);
const InboundsPage = lazy(pageLoaders.inbounds);
const ClientsPage = lazy(pageLoaders.clients);
const SquadsPage = lazy(pageLoaders.squads);
const NodesPage = lazy(pageLoaders.nodes);
const HostsPage = lazy(pageLoaders.hosts);
const SettingsPage = lazy(pageLoaders.settings);
const XrayPage = lazy(pageLoaders.xray);
const ApiDocsPage = lazy(pageLoaders.apiDocs);
const SponsorsPage = lazy(pageLoaders.sponsors);

// Warm every page chunk once the panel is idle, so a page switch never transitions into a spinner.
export function preloadPanelPages() {
  for (const load of Object.values(pageLoaders)) {
    load().catch(() => undefined);
  }
}

export interface PanelRoute {
  path: string;
  titleKey: string;
  icon: ComponentType;
  component: ComponentType;
}

// The router, the sidebar, the page titles and the command palette all read this list, so a
// page cannot go missing from one of them.
export const PANEL_ROUTES: PanelRoute[] = [
  { path: '/', titleKey: 'menu.dashboard', icon: DashboardOutlined, component: IndexPage },
  { path: '/inbounds', titleKey: 'menu.inbounds', icon: ImportOutlined, component: InboundsPage },
  { path: '/clients', titleKey: 'menu.clients', icon: TeamOutlined, component: ClientsPage },
  { path: '/squads', titleKey: 'menu.squads', icon: ApartmentOutlined, component: SquadsPage },
  { path: '/nodes', titleKey: 'menu.nodes', icon: ClusterOutlined, component: NodesPage },
  { path: '/hosts', titleKey: 'menu.hosts', icon: GlobalOutlined, component: HostsPage },
  { path: '/outbound', titleKey: 'menu.outbounds', icon: ExportOutlined, component: XrayPage },
  { path: '/routing', titleKey: 'menu.routing', icon: SwapOutlined, component: XrayPage },
  { path: '/settings', titleKey: 'menu.settings', icon: SettingOutlined, component: SettingsPage },
  { path: '/xray', titleKey: 'menu.xray', icon: ToolOutlined, component: XrayPage },
  { path: '/api-docs', titleKey: 'menu.apiDocs', icon: ApiOutlined, component: ApiDocsPage },
  { path: '/sponsors', titleKey: 'menu.sponsors', icon: CrownOutlined, component: SponsorsPage },
];

export const PANEL_ROUTE_PATHS = PANEL_ROUTES.map((route) => route.path);

export const PANEL_TITLE_KEYS: Record<string, string> = Object.fromEntries(
  PANEL_ROUTES.map((route) => [route.path, route.titleKey]),
);
