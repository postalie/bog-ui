import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Dropdown } from 'antd';
import type { MenuProps } from 'antd';
import {
  DesktopOutlined,
  LogoutOutlined,
  MoonFilled,
  MoonOutlined,
  SearchOutlined,
  SunOutlined,
  UserOutlined,
} from '@ant-design/icons';

import { HttpUtil } from '@/utils';
import { clearSession } from '@/api/sessionStore';
import { formatPanelVersion } from '@/lib/panel-version';
import { themeModeKey, useTheme } from '@/hooks/useTheme';
import { usePulse } from '@/hooks/usePulse';
import { useCommandPalette } from '@/components/command-palette/useCommandPalette';
import { NAV_GROUPS, activeGroupKey, isItemActive, isSectionActive } from './navGroups';
import type { NavGroup } from './navGroups';
import BogMark from './BogMark';
import './TopNav.css';

const SHORTCUT_MODIFIER = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent) ? '⌘' : 'Ctrl';
const CLOSE_DELAY_MS = 140;

export default function TopNav() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname, hash } = useLocation();
  const { mode, isDark, isUltra, cycleTheme } = useTheme();
  const { open: openPalette } = useCommandPalette();
  const { attentionCount, criticalCount, status } = usePulse();

  // The open menu is tied to the location it was opened on, so navigating closes it.
  const here = `${pathname}${hash}`;
  const [openState, setOpenState] = useState<{
    key: string;
    at: string;
  } | null>(null);
  const openKey = openState && openState.at === here ? openState.key : null;
  const setOpenKey = useCallback(
    (key: string | null) => setOpenState(key ? { key, at: here } : null),
    [here],
  );
  const closeTimer = useRef<number | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const indicatorAt = useRef<{ left: number; width: number } | null>(null);
  const headerRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const lastOpenKey = useRef<string | null>(null);
  const [headHidden, setHeadHidden] = useState(false);
  const [headFloating, setHeadFloating] = useState(false);
  const currentGroup = activeGroupKey(pathname, hash);
  const openGroup = NAV_GROUPS.find((group) => group.key === openKey) ?? null;
  // The last group stays rendered while the panel fades out, so it never empties mid-fade.
  const [shownKey, setShownKey] = useState<string | null>(null);
  if (openKey && openKey !== shownKey) setShownKey(openKey);
  const shownGroup = NAV_GROUPS.find((group) => group.key === (openKey ?? shownKey)) ?? null;

  // Brand, search and account slide away while scrolling down and come back on any scroll up.
  useEffect(() => {
    let lastY = window.scrollY;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const y = Math.max(window.scrollY, 0);
        setHeadFloating(y > 8);
        if (Math.abs(y - lastY) < 6) return;
        setHeadHidden(y > lastY && y > 80);
        lastY = y;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.cancelAnimationFrame(frame);
    };
  }, []);

  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const measure = () =>
      document.documentElement.style.setProperty('--bog-top-h', `${header.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpenKey(null), CLOSE_DELAY_MS);
  }, [cancelClose, setOpenKey]);

  useEffect(() => {
    if (!openKey) return;
    const onDown = (event: MouseEvent) => {
      if (!navRef.current?.contains(event.target as Node)) setOpenKey(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenKey(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [openKey, setOpenKey]);

  // The current-group chip slides between pills; positioned straight on the DOM node.
  useLayoutEffect(() => {
    const nav = navRef.current;
    const indicator = indicatorRef.current;
    if (!nav || !indicator) return;
    const place = () => {
      const target = currentGroup
        ? nav.querySelector<HTMLElement>(`[data-group="${currentGroup}"]`)
        : null;
      if (!target) {
        indicator.style.opacity = '0';
        return;
      }
      const next = { left: target.offsetLeft, width: target.offsetWidth };
      const prev = indicatorAt.current;
      indicatorAt.current = next;
      indicator.style.opacity = '1';
      indicator.style.width = `${next.width}px`;
      indicator.style.transform = `translateX(${next.left}px)`;
      const moved = prev && (prev.left !== next.left || prev.width !== next.width);
      if (moved && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        // Liquid hop: the chip stretches over both pills, then lets go of the old one.
        const from = Math.min(prev.left, next.left);
        const to = Math.max(prev.left + prev.width, next.left + next.width);
        indicator.getAnimations().forEach((animation) => animation.cancel());
        indicator.animate(
          [
            { transform: `translateX(${prev.left}px) scaleY(1)`, width: `${prev.width}px` },
            {
              transform: `translateX(${from}px) scaleY(0.86)`,
              width: `${to - from}px`,
              offset: 0.45,
            },
            { transform: `translateX(${next.left}px) scaleY(1)`, width: `${next.width}px` },
          ],
          { duration: 560, easing: 'cubic-bezier(0.65, 0, 0.35, 1)' },
        );
        indicator.animate(
          [
            { boxShadow: '0 0 0 0 transparent' },
            { boxShadow: '0 0 26px 2px var(--bog-indicator-glow)', offset: 0.7 },
            { boxShadow: '0 0 0 0 transparent' },
          ],
          { duration: 820, easing: 'ease-out' },
        );
      }
      // On phones the pill strip scrolls; keep the current group centred in view.
      if (nav.scrollWidth > nav.clientWidth) {
        nav.scrollTo({
          left: target.offsetLeft - (nav.clientWidth - target.offsetWidth) / 2,
          behavior: 'smooth',
        });
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [currentGroup, attentionCount]);

  // One shared panel morphs to the hovered group: it slides and resizes while the new
  // content enters from the side the pointer came from.
  useLayoutEffect(() => {
    const nav = navRef.current;
    const menu = menuRef.current;
    const pane = paneRef.current;
    if (!nav || !menu) return;
    if (!openKey || !pane) {
      lastOpenKey.current = null;
      return;
    }
    nav.style.setProperty('--bog-menu-top', `${nav.getBoundingClientRect().bottom}px`);
    const slot = nav.querySelector<HTMLElement>(`[data-group="${openKey}"]`);
    const width = pane.offsetWidth;
    const center = slot ? slot.offsetLeft + slot.offsetWidth / 2 : nav.clientWidth / 2;
    const from = lastOpenKey.current;
    menu.classList.toggle('is-snapping', !from);
    menu.style.setProperty('--bog-menu-x', `${center - width / 2}px`);
    menu.style.setProperty('--bog-menu-w', `${width}px`);
    menu.style.setProperty('--bog-menu-h', `${pane.offsetHeight}px`);
    if (
      from &&
      from !== openKey &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      const order = NAV_GROUPS.map((group) => group.key);
      const direction = order.indexOf(openKey) > order.indexOf(from) ? 1 : -1;
      pane.animate(
        [
          { opacity: 0, transform: `translateX(${direction * 46}px)`, filter: 'blur(6px)' },
          { opacity: 1, transform: 'none', filter: 'blur(0)' },
        ],
        { duration: 380, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
    }
    lastOpenKey.current = openKey;
    if (!from) window.requestAnimationFrame(() => menu.classList.remove('is-snapping'));
  }, [openKey]);

  const go = useCallback(
    (to: string) => {
      setOpenKey(null);
      navigate(to);
    },
    [navigate, setOpenKey],
  );

  const onGroupKey = (event: ReactKeyboardEvent, group: NavGroup) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpenKey(group.key);
      window.requestAnimationFrame(() => {
        menuRef.current?.querySelector<HTMLAnchorElement>('a')?.focus();
      });
    }
  };

  const themeIcon =
    mode === 'system' ? (
      <DesktopOutlined aria-hidden />
    ) : !isDark ? (
      <SunOutlined aria-hidden />
    ) : isUltra ? (
      <MoonFilled aria-hidden />
    ) : (
      <MoonOutlined aria-hidden />
    );

  const version = status.panelVersion ? formatPanelVersion(status.panelVersion) : '';

  const accountItems: MenuProps['items'] = [
    {
      key: 'theme',
      icon: themeIcon,
      label: `${t('menu.theme')}: ${t(themeModeKey(mode, isUltra))}`,
    },
    { type: 'divider' },
    {
      key: 'logout',
      icon: <LogoutOutlined aria-hidden />,
      label: t('logout'),
      danger: true,
    },
  ];

  const onAccountClick: MenuProps['onClick'] = async ({ key, domEvent }) => {
    if (key === 'theme') {
      domEvent.preventDefault();
      cycleTheme();
      return;
    }
    if (key === 'logout') {
      await HttpUtil.post('/logout');
      clearSession();
      window.location.href = window.X_UI_BASE_PATH || '/';
    }
  };

  return (
    <>
      <header
        ref={headerRef}
        className={`bog-top${headHidden ? ' is-hidden' : ''}${headFloating ? ' is-floating' : ''}`}
        onFocusCapture={() => setHeadHidden(false)}
      >
        <a
          className="bog-brand"
          href="#/"
          onClick={(event) => {
            event.preventDefault();
            go('/');
          }}
          aria-label="bog"
        >
          <BogMark />
          <span className="bog-brand-word">bog</span>
        </a>

        <div className="bog-top-right">
          <button type="button" className="bog-search" onClick={openPalette}>
            <SearchOutlined aria-hidden />
            <span className="bog-search-label">{t('bog.nav.search')}</span>
            <kbd>{SHORTCUT_MODIFIER}+K</kbd>
          </button>
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            menu={{ items: accountItems, onClick: onAccountClick }}
            popupRender={(menuNode) => (
              <div className="bog-account-menu">
                {version && <div className="bog-account-version">bog · {version}</div>}
                {menuNode}
              </div>
            )}
          >
            <button type="button" className="bog-avatar" aria-label={t('bog.nav.account')}>
              <UserOutlined aria-hidden />
            </button>
          </Dropdown>
        </div>
      </header>
      {/* Pinned on its own: only the capsule floats over the page, never a header band. */}
      <div className={`bog-pill-dock${headHidden ? ' is-head-hidden' : ''}`}>
        <nav ref={navRef} className="bog-pill" aria-label={t('bog.nav.label')}>
          <span ref={indicatorRef} className="bog-pill-indicator" aria-hidden />
          {NAV_GROUPS.map((group) => {
            const isOpen = openKey === group.key;
            const isCurrent = currentGroup === group.key;
            const badge = group.key === 'pulse' && attentionCount > 0 ? attentionCount : 0;
            return (
              <div
                key={group.key}
                className="bog-pill-slot"
                data-group={group.key}
                onMouseEnter={() => {
                  cancelClose();
                  setOpenKey(group.key);
                }}
                onMouseLeave={scheduleClose}
              >
                <button
                  type="button"
                  className={`bog-pill-btn${isCurrent ? ' is-current' : ''}${isOpen ? ' is-open' : ''}`}
                  aria-expanded={isOpen}
                  aria-controls="bog-menu"
                  onClick={() => setOpenKey(isOpen ? null : group.key)}
                  onKeyDown={(event) => onGroupKey(event, group)}
                >
                  {t(group.titleKey)}
                  {badge > 0 && (
                    <span
                      className={`bog-badge${criticalCount > 0 ? ' is-critical' : ''}`}
                      aria-label={t('bog.nav.attention', { count: badge })}
                    >
                      {badge}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
          <div
            id="bog-menu"
            ref={menuRef}
            className={`bog-menu${openGroup ? ' is-open' : ''}`}
            role="menu"
            tabIndex={-1}
            aria-hidden={!openGroup}
            inert={!openGroup}
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
          >
            <div className="bog-menu-clip">
              {shownGroup && (
                <div key={shownGroup.key} ref={paneRef} className="bog-menu-pane">
                  {shownGroup.items.map((item) => {
                    const active = isItemActive(item, pathname, hash);
                    const sections = item.sections;
                    return (
                      <div key={item.to} className={`bog-menu-entry${active ? ' is-active' : ''}`}>
                        <a
                          role="menuitem"
                          href={`#${item.to}`}
                          className="bog-menu-item"
                          aria-current={active && !sections?.length ? 'page' : undefined}
                          onClick={(event) => {
                            event.preventDefault();
                            go(item.to);
                          }}
                        >
                          <span className="bog-menu-title">{t(item.titleKey)}</span>
                          <span className="bog-menu-desc">{t(item.descKey)}</span>
                        </a>
                        {sections && sections.length > 1 && (
                          <div className="bog-menu-sections">
                            {sections.map((section) => {
                              const on = isSectionActive(section, item, pathname, hash);
                              return (
                                <a
                                  key={section.to}
                                  role="menuitem"
                                  href={`#${section.to}`}
                                  className={`bog-menu-section${on ? ' is-active' : ''}`}
                                  aria-current={on ? 'page' : undefined}
                                  onClick={(event) => {
                                    event.preventDefault();
                                    go(section.to);
                                  }}
                                >
                                  {section.titleKey ? t(section.titleKey) : section.label}
                                </a>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </nav>
      </div>
    </>
  );
}
