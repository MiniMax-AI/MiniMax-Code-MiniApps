// The shell around BLACKICE's Analysis page: requests, live changes, the Host's theme, and small questions.
import { createAnalysisWorkspace } from './analysis.js';

const host = window.miniapp?.host;
const $ = id => document.getElementById(id);

async function api(path, method = 'GET', body) {
  const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) })
    .catch(() => { throw new Error('Analysis Workbench is not answering. Close it and open it again.'); });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error?.message || 'That did not work.');
  return value;
}

let toastTimer = 0;
function notify(message, problem = false) {
  clearTimeout(toastTimer);
  const text = document.createElement('p');
  text.textContent = message;
  $('toast').replaceChildren(text);
  $('toast').classList.toggle('problem', problem);
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, problem ? 9000 : 3000);
}

/** Resolves to whether the user agreed. Escape and Cancel both mean no. */
function ask(question, agree) {
  const dialog = $('ask');
  $('ask-text').textContent = question;
  $('ask-yes').textContent = agree;
  return new Promise(resolve => {
    let yes = false;
    $('ask-yes').onclick = () => { yes = true; dialog.close(); };
    $('ask-no').onclick = () => dialog.close();
    dialog.onclose = () => resolve(yes);
    dialog.showModal();
  });
}

const events = {
  subscribe(listener) {
    const stream = new EventSource('/api/events');
    let connected = false;
    // Whatever changed while the line was down is read again.
    stream.onopen = () => { if (connected) listener({ type: 'connection.reconnected' }); connected = true; };
    stream.onmessage = ({ data }) => listener(JSON.parse(data));
    addEventListener('pagehide', () => stream.close(), { once: true });
  },
};

const setTheme = theme => { document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark'; };
const system = matchMedia('(prefers-color-scheme: dark)');
const followSystem = () => setTheme(system.matches ? 'dark' : 'light');
followSystem();
if (host?.ui?.subscribe) {
  const display = host.ui.subscribe(({ theme }) => setTheme(theme), { onError: followSystem });
  addEventListener('pagehide', () => display.dispose(), { once: true });
} else system.addEventListener('change', followSystem);

const footer = document.createElement('a');
Object.assign(footer, { className: 'next-analysis-credit', href: 'https://github.com/MoonlightClarity/BLACKICE', target: '_blank', rel: 'noopener', textContent: 'The Analysis tab from BLACKICE', title: 'BLACKICE is a desktop app for working with AI models. This is its Analysis tab on its own.' });

createAnalysisWorkspace({
  mount: $('workspace'), api, events, notify, ask, footer,
  // The Host shows its own confirmation and adds the text to the chat input; nothing is sent.
  onAsk: host?.composer?.append && (text => host.composer.append(text).then(() => notify('Added to the chat input.'), error => {
    if (error?.code !== 'USER_CANCELLED') throw new Error('It could not be added to the chat. Open this app from a conversation and try again.');
  })),
}).enter();
