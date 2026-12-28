import test from 'node:test';
import assert from 'node:assert/strict';

import {
  escapeAttr,
  escapeText,
  furigana,
  plainToHtml,
  safeStyle,
  sanitizeHtml,
  stripSound,
} from '../miniapp/node/html-safe.mjs';

test('очистка: склеенные теги не собираются в рабочий', () => {
  assert.equal(sanitizeHtml('<<a/>img src=x onerror=alert(1)>'), '');

  const glued = sanitizeHtml('<a<img src=x onerror=alert(1)>>');
  assert.ok(!/<img/i.test(glued), glued);
  assert.ok(!/onerror/i.test(glued), glued);
});

test('очистка: обработчики и чужие атрибуты отбрасываются', () => {
  assert.equal(sanitizeHtml('<b onclick="alert(1)">x</b>'), '<b>x</b>');
  assert.equal(sanitizeHtml('<img src=x onerror=alert(1)>'), '');
  assert.equal(sanitizeHtml('<a href="https://evil.test">ссылка</a>'), 'ссылка');
});

test('очистка: небезопасные стили отбрасываются целиком', () => {
  assert.equal(sanitizeHtml('<span style="background:ururl(l(https://evil.test)">x</span>'), '<span>x</span>');
  assert.equal(sanitizeHtml('<span style="background:u\\72l(https://evil.test)">x</span>'), '<span>x</span>');
  assert.equal(sanitizeHtml('<span style="color:expression(alert(1))">x</span>'), '<span>x</span>');
});

test('очистка: разрешённое оформление сохраняется и нормализуется', () => {
  assert.equal(
    sanitizeHtml('<b>жирный</b> и <span style="color:#ff0000; font-weight:bold">цвет</span>'),
    '<b>жирный</b> и <span style="color: #ff0000; font-weight: bold">цвет</span>'
  );
  assert.equal(
    sanitizeHtml('<span style="text-decoration: underline; border-bottom: 2px solid #00ff00">x</span>'),
    '<span style="text-decoration: underline; border-bottom: 2px solid #00ff00">x</span>'
  );
});

test('очистка: script и style вырезаются вместе с содержимым', () => {
  assert.equal(sanitizeHtml('<script>alert(1)</script>текст'), 'текст');
  assert.equal(sanitizeHtml('<style>body{color:red}</style>текст'), 'текст');
  assert.equal(sanitizeHtml('до<iframe src="https://evil.test"></iframe>после'), 'допосле');
});

test('очистка: неизвестные теги убираются, текст остаётся', () => {
  assert.equal(sanitizeHtml('<custom>текст</custom>'), 'текст');
  assert.equal(sanitizeHtml('<div><a href="https://evil.test">ссылка</a></div>'), '<div>ссылка</div>');
});

test('очистка: комментарии удаляются', () => {
  assert.equal(sanitizeHtml('до<!-- <script>alert(1)</script> -->после'), 'допосле');
});

test('очистка: разметка чтения над словом сохраняется', () => {
  assert.equal(sanitizeHtml('<ruby>漢字<rt>かんじ</rt></ruby>'), '<ruby>漢字<rt>かんじ</rt></ruby>');
});

test('safeStyle: пропускает только разрешённые свойства и значения', () => {
  assert.equal(safeStyle('color: #ff0000'), 'color: #ff0000');
  assert.equal(safeStyle('color: rgb(10, 20, 30)'), 'color: rgb(10, 20, 30)');
  assert.equal(safeStyle('color: red'), 'color: red');
  assert.equal(safeStyle('font-weight: 700'), 'font-weight: 700');
  assert.equal(safeStyle('text-decoration: line-through'), 'text-decoration: line-through');
  assert.equal(safeStyle('border-bottom: 1px dashed #abc'), 'border-bottom: 1px dashed #abc');

  assert.equal(safeStyle('background: url(https://evil.test)'), '');
  assert.equal(safeStyle('background: ururl(l(https://evil.test)'), '');
  assert.equal(safeStyle('background: u\\72l(https://evil.test)'), '');
  assert.equal(safeStyle('color: expression(alert(1))'), '');
  assert.equal(safeStyle('color: red; background: url(x)'), 'color: red');
  assert.equal(safeStyle(''), '');
  assert.equal(safeStyle(undefined), '');
});

test('экранирование: спецсимволы и переводы строк', () => {
  assert.equal(escapeText('a < b & c > d'), 'a &lt; b &amp; c &gt; d');
  assert.equal(escapeAttr('"кавычки"'), '&quot;кавычки&quot;');
  assert.equal(plainToHtml('строка\nвторая'), 'строка<br>вторая');
});

test('разметка: чтение над словом и звуковые метки', () => {
  assert.equal(furigana('漢字[かんじ]'), '<ruby>漢字<rt>かんじ</rt></ruby>');
  assert.equal(stripSound('слово [sound:file.mp3]'), 'слово ');
});
