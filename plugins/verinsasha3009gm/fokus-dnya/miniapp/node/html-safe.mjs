// Общие правила очистки HTML карточек.
// Импортёр колоды и сервис карточек используют одну реализацию, чтобы в приложение
// не попадали скрипты, стили и обработчики событий из чужих файлов.

const ALLOWED_TAGS = new Set([
  'b', 'strong', 'i', 'em', 'u', 's', 'br', 'span', 'div', 'p', 'ruby', 'rt', 'rp',
  'ul', 'ol', 'li', 'code', 'pre', 'sup', 'sub', 'hr', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'h1', 'h2', 'h3', 'h4',
]);

export function escapeText(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(text) {
  return escapeText(text).replace(/"/g, '&quot;');
}

// Из текста карточки остаются только простые теги оформления; всё остальное вырезается.
// У span сохраняется только безопасный style: на нём держится разметка ударений в японских карточках.
export function sanitizeHtml(html) {
  let text = String(html || '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(/<(script|style|iframe|object|embed|svg|math|form|input|button)\b[\s\S]*?<\/\1>/gi, '');
  text = text.replace(/<(script|style|iframe|object|embed|svg|math|form|input|button)\b[^>]*\/?>/gi, '');
  text = text.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (match, tag, attrs) => {
    const name = tag.toLowerCase();
    if (!ALLOWED_TAGS.has(name)) return '';
    if (match[1] === '/') return '</' + name + '>';
    const kept = [];
    if (name === 'span') {
      const style = /style\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
      const value = style ? (style[1] !== undefined ? style[1] : style[2]) : '';
      const safe = value.replace(/url\s*\(|expression|javascript|@import|[<>]/gi, '').trim();
      if (safe) kept.push('style="' + escapeAttr(safe) + '"');
    }
    return '<' + name + (kept.length ? ' ' + kept.join(' ') : '') + '>';
  });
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
