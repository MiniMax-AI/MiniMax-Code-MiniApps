// Общие правила очистки HTML карточек.
// Импортёр колоды и сервис карточек используют одну реализацию, чтобы в приложение
// не попадали скрипты, стили и обработчики событий из чужих файлов.

const ALLOWED_TAGS = new Set([
  'b', 'strong', 'i', 'em', 'u', 's', 'br', 'span', 'div', 'p', 'ruby', 'rt', 'rp',
  'ul', 'ol', 'li', 'code', 'pre', 'sup', 'sub', 'hr', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'h1', 'h2', 'h3', 'h4',
]);

// Теги, которые вырезаются вместе с содержимым.
const STRIPPED_TAGS = /^(script|style|iframe|object|embed|svg|math|form|input|button)$/i;

// У span остаётся только оформление из списка: на нём держится разметка ударений в японских карточках.
// Значения проверяются по шаблону, поэтому url(), expression, обратные слэши и любые другие
// способы подмешать код в стиль не проходят.
const STYLE_PROPERTIES = {
  color: /^#[0-9a-f]{3,8}$|^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$|^(?:black|white|red|green|blue|yellow|orange|purple|pink|brown|gray|grey|cyan|magenta|navy|teal|olive|maroon|silver|gold|lime|aqua|fuchsia|indigo|violet|salmon|tomato|crimson|darkred|darkblue|darkgreen|darkgray|darkgrey|lightgray|lightgrey|dimgray|dimgrey|beige|tan|khaki|plum|orchid|turquoise|steelblue|skyblue|royalblue|forestgreen|seagreen|slategray|slategrey|whitesmoke|ivory|azure|lavender|coral|chocolate|peru|sienna|firebrick|hotpink|deeppink|mediumblue|midnightblue)$/i,
  'font-weight': /^(normal|bold|[1-9]00)$/i,
  'text-decoration': /^(none|underline|line-through)$/i,
  'border-bottom': /^\d{1,2}px\s(solid|dashed|dotted)\s#[0-9a-f]{3,8}$/i,
};

export function escapeText(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(text) {
  return escapeText(text).replace(/"/g, '&quot;');
}

export function safeStyle(value) {
  const kept = [];
  String(value || '').split(';').forEach((part) => {
    const cut = part.indexOf(':');
    if (cut === -1) return;
    const name = part.slice(0, cut).trim().toLowerCase();
    const text = part.slice(cut + 1).trim();
    const pattern = STYLE_PROPERTIES[name];
    if (!pattern || !pattern.test(text)) return;
    kept.push(name + ': ' + text);
  });
  return kept.join('; ');
}

// Из текста карточки остаются только простые теги оформления; всё остальное вырезается.
// Очистка повторяется, пока текст не перестанет меняться: за один проход вырезанный тег
// может склеить соседние символы в новый опасный тег.
export function sanitizeHtml(html) {
  let text = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  for (let pass = 0; pass < 16; pass += 1) {
    const before = text;
    text = text.replace(/<(script|style|iframe|object|embed|svg|math|form|input|button)\b[\s\S]*?<\/\1>/gi, '');
    text = text.replace(/<(script|style|iframe|object|embed|svg|math|form|input|button)\b[^>]*\/?>/gi, '');
    text = text.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (match, tag, attrs) => {
      const name = tag.toLowerCase();
      if (STRIPPED_TAGS.test(name) || !ALLOWED_TAGS.has(name)) return '';
      if (match[1] === '/') return '</' + name + '>';
      if (name === 'span') {
        const style = /style\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
        const value = style ? (style[1] !== undefined ? style[1] : style[2]) : '';
        const safe = safeStyle(value);
        if (safe) return '<span style="' + escapeAttr(safe) + '">';
      }
      return '<' + name + '>';
    });
    if (text === before) break;
  }
  return text.trim();
}

// Запись вида 漢字[かんじ] превращается в чтение над словом.
export function furigana(text) {
  return String(text || '').replace(/([^\s\[\]<>]+)\[([^\[\]<>]+)\]/g, '<ruby>$1<rt>$2</rt></ruby>');
}

export function stripSound(text) {
  return String(text || '').replace(/\[sound:[^\]]*\]/gi, '');
}

// Текст, набранный руками, превращается в безопасный HTML: спецсимволы экранируются, переводы строк сохраняются.
export function plainToHtml(text) {
  return escapeText(String(text || '').replace(/\r\n?/g, '\n')).replace(/\n/g, '<br>');
}
