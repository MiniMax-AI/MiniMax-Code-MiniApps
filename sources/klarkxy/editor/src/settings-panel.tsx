import { FONTS } from './fonts';

const THEMES = [
  { value: 'system', label: '跟随' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
] as const;

const WIDTHS = [
  { value: 'narrow', label: '标准' },
  { value: 'wide', label: '宽' },
] as const;

export function SettingsPanel({ value, onChange }: any) {
  const update = (patch: any) => onChange({ ...value, ...patch });
  return (
    <div className="settings">
      <div className="setting">
        <span>主题</span>
        <div className="segmented">
          {THEMES.map((item) => (
            <button key={item.value} data-active={value.theme === item.value} onClick={() => update({ theme: item.value })}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="setting">
        <span>字体</span>
        <div className="font-grid">
          {FONTS.map((font) => (
            <button key={font.id} data-active={value.font === font.id} style={{ fontFamily: font.stack }} onClick={() => update({ font: font.id })}>
              {font.label}
              <em>文 Aa</em>
            </button>
          ))}
          <button data-active={value.font === 'custom'} onClick={() => update({ font: 'custom' })}>
            自定义…
          </button>
        </div>
        {value.font === 'custom' ? (
          <input
            className="font-input"
            value={value.customFont}
            placeholder="例如 LXGW WenKai"
            onChange={(event) => update({ customFont: event.target.value })}
          />
        ) : null}
      </div>
      <div className="setting">
        <span>字号 <em>{value.size}px</em></span>
        <input type="range" min={14} max={22} step={0.5} value={value.size} onChange={(event) => update({ size: Number(event.target.value) })} />
      </div>
      <div className="setting">
        <span>版心</span>
        <div className="segmented">
          {WIDTHS.map((item) => (
            <button key={item.value} data-active={value.width === item.value} onClick={() => update({ width: item.value })}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
