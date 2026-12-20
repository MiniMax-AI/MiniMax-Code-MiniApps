import { useEffect, useState } from 'react';

import { SettingsPanel } from './settings-panel';

const fileIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 3v5h5" />
    <path d="M19 21H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h9l6 6v11a1 1 0 0 1-1 1Z" />
    <path d="M12 12v5M9.5 14.5h5" />
  </svg>
);
const gearIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
  </svg>
);

export function Toolbar({ name, words, appearance, onAppearance, onOpen, onNew }: any) {
  const [menu, setMenu] = useState<'file' | 'settings' | null>(null);
  const toggle = (next: 'file' | 'settings') => setMenu(menu === next ? null : next);

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.tool-wrap')) return;
      setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  return (
    <div className="topbar">
      <span className="doc-name">{name || 'Editor'}</span>
      <span className="meta">{words} 字</span>
      <span className="spacer" />
      <div className="tool-wrap">
        <button className="icon-btn" title="文稿" aria-label="文稿" data-active={menu === 'file'} onClick={() => toggle('file')}>
          {fileIcon}
        </button>
        {menu === 'file' ? (
          <div className="menu">
              <button onClick={() => { setMenu(null); onOpen(); }}>打开文稿…</button>
              <button onClick={() => { setMenu(null); onNew(); }}>新建文稿…</button>
            </div>
        ) : null}
      </div>
      <div className="tool-wrap">
        <button className="icon-btn" title="设置" aria-label="设置" data-active={menu === 'settings'} onClick={() => toggle('settings')}>
          {gearIcon}
        </button>
        {menu === 'settings' ? <SettingsPanel value={appearance} onChange={onAppearance} /> : null}
      </div>
    </div>
  );
}
