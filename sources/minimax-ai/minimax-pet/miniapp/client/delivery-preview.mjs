import { setLanguage, t } from './i18n.mjs';
import { renderMarkdown } from './markdown.mjs';

const title = document.querySelector('h1');
const scale = document.querySelector('.delivery-preview-scale');
const body = document.querySelector('.delivery-preview-body');
const status = document.querySelector('.delivery-preview-status');
const content = document.querySelector('.delivery-preview-content');
const previewPath = location.pathname;

async function checkedResponse(resource) {
  const response = await fetch(`${previewPath}/${resource}`);
  if (!response.ok) throw new Error('preview_unavailable');
  return response;
}

function showError() {
  content.replaceChildren();
  status.textContent = t('delivery.unavailable');
  status.hidden = false;
}

scale.addEventListener('click', () => {
  const original = content.classList.toggle('is-original');
  scale.textContent = t(original ? 'delivery.fit' : 'delivery.original');
  scale.setAttribute('aria-pressed', String(original));
  body.scrollLeft = original ? (body.scrollWidth - body.clientWidth) / 2 : 0;
  body.scrollTop = original ? (body.scrollHeight - body.clientHeight) / 2 : 0;
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.close();
});

async function loadPreview() {
  const { title: caption, kind, language, theme } = await (await checkedResponse('info')).json();
  setLanguage(language);
  document.documentElement.lang = language;
  if (theme) document.documentElement.dataset.theme = theme;
  title.textContent = caption;
  title.title = caption;
  document.title = caption;
  status.textContent = t('desk.loading');
  content.dataset.kind = kind;
  if (kind === 'image') {
    const image = document.createElement('img');
    image.alt = caption;
    image.addEventListener('load', () => {
      status.hidden = true;
      scale.textContent = t('delivery.original');
      scale.hidden = false;
    }, { once: true });
    image.addEventListener('error', showError, { once: true });
    content.append(image);
    image.src = `${previewPath}/content`;
    return;
  }
  const text = await (await checkedResponse('content')).text();
  status.hidden = true;
  if (kind === 'markdown') renderMarkdown(content, text);
  else {
    const pre = document.createElement('pre');
    pre.textContent = text;
    content.append(pre);
  }
}

void loadPreview().catch(showError);
