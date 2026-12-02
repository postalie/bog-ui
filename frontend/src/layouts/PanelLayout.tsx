import { useEffect, useLayoutEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router';
import { ConfigProvider } from 'antd';

import { useWebSocketBridge } from '@/api/websocketBridge';
import { usePageTitle } from '@/hooks/usePageTitle';
import { useTheme } from '@/hooks/useTheme';
import CommandPalette from '@/components/command-palette/CommandPalette';
import TopNav from './TopNav';
import { preloadPanelPages } from '@/routes/panelRoutes';
import PageHeading from './PageHeading';

const FOG_IN: Keyframe[] = [
  { opacity: 0, filter: 'blur(14px)', transform: 'translateY(-10px)' },
  { opacity: 1, filter: 'blur(0)', transform: 'none' },
];

// Only the content area fogs in on a page or section switch, settling from above: moving it
// down would make the page briefly taller and flash a scrollbar. The header is never touched.
function usePageFog() {
  const { pathname, hash } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);
  useLayoutEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const main = mainRef.current;
    if (!main || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    main.getAnimations().forEach((animation) => animation.cancel());
    main.animate(FOG_IN, {
      duration: 560,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    });
    window.scrollTo({ top: 0 });
  }, [pathname, hash]);
  return mainRef;
}

export default function PanelLayout() {
  useWebSocketBridge();
  usePageTitle();
  const { antdThemeConfig } = useTheme();
  const mainRef = usePageFog();
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1500));
    idle(() => preloadPanelPages());
  }, []);
  return (
    <ConfigProvider theme={antdThemeConfig}>
      <div className="bog-shell">
        <TopNav />
        <main ref={mainRef} className="bog-main">
          <PageHeading />
          <Outlet />
        </main>
      </div>
      <CommandPalette />
    </ConfigProvider>
  );
}
