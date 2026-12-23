import { $, createEl, icon, makeButton, state } from './state.js';
import { motionEnter, motionFade, motionPreference, playMotion, setAnimatedText } from './motion.js';

let toastRevision = 0;

export function hideToast() {
  const toast = $('toast');
  if (toast.hidden) return;
  const revision = ++toastRevision;
  if (motionPreference.matches || typeof toast.animate !== 'function') {
    toast.hidden = true;
    return;
  }
  const animation = playMotion(toast, [
    { opacity: 1, transform: 'translateX(-50%) translateY(0)' },
    { opacity: 0, transform: 'translateX(-50%) translateY(6px)' }
  ], { duration: 120, easing: 'cubic-bezier(.2, 0, 0, 1)' });
  if (!animation) { toast.hidden = true; return; }
  animation.addEventListener('finish', () => {
    if (revision === toastRevision) toast.hidden = true;
  }, { once: true });
}

export function updateGlobalSaveState() {
  const node = $('saved-state');
  if (!node) return;
  const label = node.querySelector('span');
  if (!label) return;
  const count = state.dirtyFiles.size + state.ideaPointDrafts.size + (state.videoDirty ? 1 : 0) + (state.detailEditing ? 1 : 0);
  const saving = Boolean(state.savingFiles.size || state.detailSaving || state.videoSaving || state.materialSaving);
  const text = saving ? '正在保存…' : count ? `${count} 处未保存` : '所有更改已保存';
  setAnimatedText(label, text, true);
  node.dataset.state = saving ? 'saving' : count ? 'dirty' : 'saved';
  node.querySelector('use').setAttribute('href', saving ? '#i-file' : count ? '#i-file' : '#i-check');
  node.title = saving ? '内容正在写入本地工作区' : count ? '还有修改未保存' : '当前修改已保存';
}

export function showToast(message, isError = false, undoAction = null, actionLabel = '撤销') {
  const toast = $('toast');
  toastRevision += 1;
  const revision = toastRevision;
  toast.replaceChildren();
  toast.append(createEl('span', '', message));
  if (undoAction) {
    const undo = makeButton(actionLabel, 'button quiet', {}, () => {
      undo.disabled = true;
      try { undoAction(); } finally { hideToast(); }
    });
    toast.appendChild(undo);
  }
  toast.classList.toggle('error', isError);
  toast.setAttribute('role', isError ? 'alert' : 'status');
  toast.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  toast.hidden = false;
  playMotion(toast, [
    { opacity: 0, transform: 'translateX(-50%) translateY(8px)' },
    { opacity: 1, transform: 'translateX(-50%) translateY(0)' }
  ], { duration: 180, easing: 'cubic-bezier(.22, 1, .36, 1)' });
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => {
    if (revision === toastRevision) hideToast();
  }, undoAction ? 30000 : isError ? 5200 : 3000);
}

export function setBreadcrumb(label) {
  const breadcrumbs = $('breadcrumbs');
  breadcrumbs.replaceChildren(createEl('span', '', '工作区'), icon('arrow-right', true), createEl('span', 'crumb-current', label));
}

export function closeDrawers() {
  document.body.classList.remove('ai-open', 'nav-open');
  $('mobile-ai-toggle').setAttribute('aria-expanded', 'false');
  $('mobile-nav-toggle').setAttribute('aria-expanded', 'false');
}

export function openDialog(dialog) {
  delete dialog.dataset.closing;
  dialog.showModal();
  motionEnter(dialog, 8);
}

export function closeDialog(dialog) {
  if (!dialog.open || dialog.dataset.closing) return;
  if (motionPreference.matches || typeof dialog.animate !== 'function') { dialog.close(); return; }
  dialog.dataset.closing = 'true';
  const animation = playMotion(dialog, [
    { opacity: 1, transform: 'translateY(0) scale(1)' },
    { opacity: 0, transform: 'translateY(4px) scale(.99)' }
  ], { duration: 120, easing: 'cubic-bezier(.2, 0, 0, 1)' });
  const finish = () => {
    if (!dialog.open) return;
    dialog.close();
    delete dialog.dataset.closing;
  };
  if (animation) animation.addEventListener('finish', finish, { once: true });
  else finish();
}
