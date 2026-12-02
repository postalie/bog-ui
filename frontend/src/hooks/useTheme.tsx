import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { theme as antdTheme } from 'antd';
import type { ThemeConfig } from 'antd';

export type ThemeMode = 'light' | 'dark' | 'system';

const STORAGE_MODE = 'theme-mode';
// Written alongside `theme-mode` because older panel builds and third-party
// scripts still read the boolean.
const STORAGE_DARK = 'dark-mode';
const STORAGE_ULTRA = 'isUltraDarkThemeEnabled';
const SCHEME_QUERY = '(prefers-color-scheme: dark)';

function readBool(key: string, fallback: boolean): boolean {
  const raw = localStorage.getItem(key);
  if (raw === null) return fallback;
  return raw === 'true';
}

function systemPrefersDark(): boolean {
  try {
    return window.matchMedia(SCHEME_QUERY).matches;
  } catch {
    return false;
  }
}

function subscribeSystemScheme(onChange: () => void): () => void {
  const mql = window.matchMedia(SCHEME_QUERY);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}

/** Reads a stored preference, falling back to the legacy boolean panels wrote. */
function parseStoredMode(raw: string | null, legacyDark: boolean): ThemeMode {
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  return legacyDark ? 'dark' : 'light';
}

function readMode(): ThemeMode {
  try {
    return parseStoredMode(localStorage.getItem(STORAGE_MODE), readBool(STORAGE_DARK, true));
  } catch {
    return 'dark';
  }
}

function readUltra(): boolean {
  try {
    return readBool(STORAGE_ULTRA, false);
  } catch {
    return false;
  }
}

function resolveDark(mode: ThemeMode, systemDark: boolean): boolean {
  return mode === 'system' ? systemDark : mode === 'dark';
}

/** Ultra dark rides on dark, so leaving system always lands on light. */
function nextTheme(mode: ThemeMode, isUltra: boolean): { mode: ThemeMode; ultra: boolean } {
  if (mode === 'light') return { mode: 'dark', ultra: false };
  if (mode === 'dark') {
    return isUltra ? { mode: 'system', ultra: false } : { mode: 'dark', ultra: true };
  }
  return { mode: 'light', ultra: false };
}

/** i18n key naming the current mode, used for the toggle's label and tooltip. */
export function themeModeKey(mode: ThemeMode, isUltra: boolean): string {
  if (mode === 'system') return 'menu.themeSystem';
  if (mode === 'light') return 'menu.themeLight';
  return isUltra ? 'menu.themeUltraDark' : 'menu.themeDark';
}

function applyDom(isDark: boolean, isUltra: boolean) {
  document.body.classList.remove('dark', 'light');
  document.body.classList.add(isDark ? 'dark' : 'light');
  // Native scrollbars read color-scheme, not the body class.
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  if (isUltra) {
    document.documentElement.setAttribute('data-theme', 'ultra-dark');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  const msg = document.getElementById('message');
  if (msg) {
    msg.classList.remove('dark', 'light');
    msg.classList.add(isDark ? 'dark' : 'light');
  }
}

// module load so the document is in the right theme before React mounts.
const initialMode = readMode();
const initialUltra = readUltra();
const initialDark = resolveDark(initialMode, systemPrefersDark());
applyDom(initialDark, initialUltra && initialDark);

// bog palette: near-black canvas, layered surfaces, one electric-blue accent.
const BASE_TOKENS = {
  fontFamily:
    "'Manrope Variable', 'Manrope', -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
  fontFamilyCode: "'JetBrains Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace",
  colorPrimary: '#3d6bff',
  colorInfo: '#3d6bff',
  colorLink: '#6f93ff',
  colorSuccess: '#2fd38a',
  colorWarning: '#ffb547',
  colorError: '#ff4d5e',
  borderRadius: 12,
  borderRadiusLG: 20,
  borderRadiusSM: 9,
  controlHeight: 38,
  fontSize: 14,
  wireframe: false,
};
const DARK_TOKENS = {
  ...BASE_TOKENS,
  colorBgBase: '#06070a',
  colorBgLayout: '#06070a',
  colorBgContainer: '#0e1016',
  colorBgElevated: '#161922',
  colorBorder: 'rgba(255, 255, 255, 0.10)',
  colorBorderSecondary: 'rgba(255, 255, 255, 0.06)',
  colorText: '#f3f5fa',
  colorTextSecondary: 'rgba(226, 231, 245, 0.72)',
  colorTextTertiary: 'rgba(200, 208, 228, 0.52)',
  colorTextQuaternary: 'rgba(200, 208, 228, 0.32)',
  colorFillSecondary: 'rgba(255, 255, 255, 0.06)',
  colorFillTertiary: 'rgba(255, 255, 255, 0.04)',
  colorFillQuaternary: 'rgba(255, 255, 255, 0.025)',
};
const ULTRA_DARK_TOKENS = {
  ...DARK_TOKENS,
  colorBgBase: '#000',
  colorBgLayout: '#000',
  colorBgContainer: '#08090c',
  colorBgElevated: '#111318',
};
const LIGHT_TOKENS = {
  ...BASE_TOKENS,
  colorPrimary: '#2f5cf0',
  colorInfo: '#2f5cf0',
  colorLink: '#2f5cf0',
  colorBgBase: '#f4f5f8',
  colorBgLayout: '#f4f5f8',
  colorBgContainer: '#ffffff',
  colorBgElevated: '#ffffff',
  colorBorder: 'rgba(12, 16, 28, 0.12)',
  colorBorderSecondary: 'rgba(12, 16, 28, 0.07)',
  colorText: '#0b0d12',
  colorTextSecondary: 'rgba(11, 13, 18, 0.70)',
  colorTextTertiary: 'rgba(11, 13, 18, 0.56)',
  colorTextDescription: 'rgba(11, 13, 18, 0.58)',
  colorTextPlaceholder: '#767676',
  colorError: '#d92d3f',
  colorErrorText: '#c81e30',
  colorSuccessText: '#13804f',
};
const SHARED_COMPONENT_TOKENS = {
  Button: {
    fontWeight: 650,
    primaryShadow: 'none',
    defaultShadow: 'none',
    dangerShadow: 'none',
    borderRadius: 999,
    borderRadiusLG: 999,
    borderRadiusSM: 999,
    paddingInline: 18,
  },
  Card: { borderRadiusLG: 24, headerFontSize: 17 },
  Modal: { borderRadiusLG: 24, titleFontSize: 18 },
  Drawer: { borderRadiusLG: 24 },
  Table: { headerBorderRadius: 14, cellPaddingBlock: 13 },
  Tabs: { titleFontSize: 14, horizontalItemGutter: 28 },
  Tag: { borderRadiusSM: 999 },
  Segmented: { borderRadius: 999, borderRadiusSM: 999, borderRadiusXS: 999 },
  Statistic: { contentFontSize: 22, titleFontSize: 12 },
  Menu: { itemBorderRadius: 12, subMenuItemBorderRadius: 12 },
  Dropdown: { borderRadiusLG: 18, paddingBlock: 9 },
  Popover: { borderRadiusLG: 18 },
  Tooltip: { borderRadius: 10 },
  Input: { activeShadow: '0 0 0 3px rgba(61, 107, 255, 0.18)' },
  Select: { optionSelectedFontWeight: 650 },
};
const DARK_COMPONENT_TOKENS = {
  ...SHARED_COMPONENT_TOKENS,
  Layout: {
    bodyBg: 'transparent',
    headerBg: 'transparent',
    footerBg: 'transparent',
    siderBg: '#0b0d12',
  },
  Table: {
    ...SHARED_COMPONENT_TOKENS.Table,
    headerBg: 'rgba(255, 255, 255, 0.03)',
    rowHoverBg: 'rgba(255, 255, 255, 0.03)',
  },
  Menu: {
    ...SHARED_COMPONENT_TOKENS.Menu,
    darkItemBg: '#0b0d12',
    darkSubMenuItemBg: '#0e1016',
    darkPopupBg: '#161922',
  },
  Modal: {
    ...SHARED_COMPONENT_TOKENS.Modal,
    contentBg: '#0e1016',
    headerBg: '#0e1016',
    footerBg: 'transparent',
  },
};
const LIGHT_COMPONENT_TOKENS = {
  ...SHARED_COMPONENT_TOKENS,
  Layout: { bodyBg: 'transparent', headerBg: 'transparent', footerBg: 'transparent' },
  Table: { ...SHARED_COMPONENT_TOKENS.Table, headerBg: 'rgba(12, 16, 28, 0.035)' },
};

// hashed:false drops the `:where(.css-<hash>)` wrapper antd puts around every
// rule. It costs nothing in specificity — `:where()` contributes zero, so the
// panel's own `.ant-*` overrides still win — and it removes roughly 5,700
// wrappers, 16% of the generated stylesheet, from what the browser has to parse.
//
// cssVar.key pins the CSS-variable scope. Every panel page mounts its own
// ConfigProvider (there is no root one), and without a fixed key each mints a
// fresh useId-derived scope, so navigating re-serialises and re-injects the whole
// token block under a new class instead of reusing the one already in the head.
const SHARED_STYLE_CONFIG = {
  hashed: false,
  cssVar: { key: 'xui' },
} as const;

export function buildAntdThemeConfig(isDark: boolean, isUltra: boolean): ThemeConfig {
  if (!isDark) {
    return {
      ...SHARED_STYLE_CONFIG,
      algorithm: antdTheme.defaultAlgorithm,
      token: LIGHT_TOKENS,
      components: LIGHT_COMPONENT_TOKENS,
    };
  }
  return {
    ...SHARED_STYLE_CONFIG,
    algorithm: antdTheme.darkAlgorithm,
    token: isUltra ? ULTRA_DARK_TOKENS : DARK_TOKENS,
    components: DARK_COMPONENT_TOKENS,
  };
}

export function pauseAnimationsUntilLeave(elementId: string): void {
  document.documentElement.setAttribute('data-theme-animations', 'off');
  const el = document.getElementById(elementId);
  if (!el) return;
  const restore = () => {
    document.documentElement.removeAttribute('data-theme-animations');
    el.removeEventListener('mouseleave', restore);
    el.removeEventListener('touchend', restore);
  };
  el.addEventListener('mouseleave', restore);
  el.addEventListener('touchend', restore);
}

interface ThemeContextValue {
  /** The stored preference: light, dark, or follow the OS. */
  mode: ThemeMode;
  /** Resolved appearance — `system` collapsed against the OS scheme. */
  isDark: boolean;
  /** Ultra dark is a variant of dark and never applies to light. */
  isUltra: boolean;
  /** Walks light → dark → ultra dark → system → light. */
  cycleTheme: () => void;
  antdThemeConfig: ThemeConfig;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  // Read at mount so a preference written by another tab or a test is honoured.
  const [mode, setModeState] = useState<ThemeMode>(readMode);
  const [ultraRequested, setUltraRequested] = useState<boolean>(readUltra);
  // Tracks the OS scheme live so `system` mode follows the user flipping their
  // desktop appearance without a reload.
  const systemDark = useSyncExternalStore(subscribeSystemScheme, systemPrefersDark, () => false);

  const isDark = resolveDark(mode, systemDark);
  const isUltra = ultraRequested && isDark;

  useLayoutEffect(() => {
    applyDom(isDark, isUltra);
    localStorage.setItem(STORAGE_MODE, mode);
    localStorage.setItem(STORAGE_DARK, String(isDark));
    localStorage.setItem(STORAGE_ULTRA, String(isUltra));
  }, [mode, isDark, isUltra]);

  const cycleTheme = useCallback(() => {
    const next = nextTheme(mode, isUltra);
    setModeState(next.mode);
    setUltraRequested(next.ultra);
  }, [mode, isUltra]);

  const antdThemeConfig = useMemo(() => buildAntdThemeConfig(isDark, isUltra), [isDark, isUltra]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      isDark,
      isUltra,
      cycleTheme,
      antdThemeConfig,
    }),
    [mode, isDark, isUltra, cycleTheme, antdThemeConfig],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
