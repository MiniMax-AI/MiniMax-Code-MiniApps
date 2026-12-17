import { byId, icon, readStore, writeStore } from './dom.js';
import { normalizeLanguage } from './i18n.js';
import { i18n, t } from './ui.js';

const KEY = 'miniappMarket.prefs.v1';
type Theme = 'dark' | 'light';

export function createPreferences(onChange: () => void) {
  const saved = readStore(KEY);
  let theme: Theme = saved.theme === 'light' || saved.theme === 'dark' ? saved.theme
    : window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  let language = normalizeLanguage(saved.lang);
  let themeManual = Boolean(saved.themeManual);
  let langManual = Boolean(saved.langManual);
  const save = () => writeStore(KEY, { theme, lang: language, themeManual, langManual });

  function apply() {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = language;
    i18n.setLanguage(language);
  }

  function translate(browseOnly: boolean) {
    document.title = t('app.title');
    const subtitle = document.querySelector<HTMLElement>('.brand-sub');
    if (subtitle) subtitle.dataset.i18n = browseOnly ? 'app.browseOnly' : 'app.subtitle';
    for (const node of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
      if (node.dataset.i18n) node.textContent = t(node.dataset.i18n);
    }
    for (const attr of ['placeholder', 'title', 'aria-label']) {
      for (const node of document.querySelectorAll(`[data-i18n-${attr}]`)) {
        const key = node.getAttribute(`data-i18n-${attr}`);
        if (key) node.setAttribute(attr, t(key));
      }
    }
    byId('btn-lang').textContent = language === 'zh-Hans' ? 'EN' : '中';
    const themeButton = byId('btn-theme');
    themeButton.dataset.nextTheme = theme === 'dark' ? 'light' : 'dark';
    themeButton.replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon', 14));
  }

  function change(nextTheme: Theme, nextLanguage: string) {
    const normalized = normalizeLanguage(nextLanguage);
    if (nextTheme === theme && normalized === language) return;
    theme = nextTheme;
    language = normalized;
    apply();
    onChange();
  }

  apply();
  byId('btn-theme').addEventListener('click', () => {
    themeManual = true;
    change(theme === 'dark' ? 'light' : 'dark', language);
    save();
  });
  byId('btn-lang').addEventListener('click', () => {
    langManual = true;
    change(theme, language === 'zh-Hans' ? 'en' : 'zh-Hans');
    save();
  });

  return {
    translate,
    save,
    host({ theme: hostTheme, language: hostLanguage }: { theme: Theme; language: string }) {
      const valid = hostTheme === 'light' || hostTheme === 'dark';
      change(valid && !themeManual ? hostTheme : theme, !langManual && hostLanguage ? hostLanguage : language);
    },
  };
}
