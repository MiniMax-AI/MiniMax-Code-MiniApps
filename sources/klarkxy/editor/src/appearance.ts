import { useEffect, useState } from 'react';

import { fontStack } from './fonts';

export type ThemeMode = 'system' | 'light' | 'dark';
export type Appearance = { theme: ThemeMode; font: string; customFont: string; size: number; width: 'narrow' | 'wide' };

const KEY = 'editor.appearance.v1';
const DEFAULTS: Appearance = { theme: 'system', font: 'georgia', customFont: '', size: 16.5, width: 'narrow' };

function load(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const font = saved.font === 'serif' ? 'georgia' : saved.font === 'sans' ? 'segoe' : saved.font;
    return { ...DEFAULTS, ...saved, font: font ?? DEFAULTS.font, customFont: saved.customFont ?? '' };
  } catch {
    return DEFAULTS;
  }
}

export function useAppearance() {
  const [settings, setSettings] = useState<Appearance>(load);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, []);

  useEffect(() => {
    const dark = settings.theme === 'dark' || (settings.theme === 'system' && systemDark);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.style.setProperty('--ed-font', fontStack(settings.font, settings.customFont));
    document.documentElement.style.setProperty('--ed-reading-size', settings.size + 'px');
    document.documentElement.style.setProperty('--ed-reading-width', settings.width === 'wide' ? '860px' : '720px');
    localStorage.setItem(KEY, JSON.stringify(settings));
  }, [settings, systemDark]);

  const resolvedTheme = settings.theme === 'dark' || (settings.theme === 'system' && systemDark) ? 'dark' : 'light';
  return { settings, setSettings, resolvedTheme };
}
