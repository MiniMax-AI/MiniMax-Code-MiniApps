import { DEFAULT_API_BASE, DEFAULT_GIT_CLONE_URL, DEFAULT_RAW_BASE, validateHttpsUrl } from '../../miniapp/node/http-utils.mjs';
import { kvList, openModal } from './dialogs.js';
import { h, icon } from './dom.js';
import type { Bootstrap, GitInfo, SettingsPatch } from './types.js';
import { bilingual, t, toast, toastError } from './ui.js';

type FieldOptions = { id: string; label: string; type?: string; value?: string | number; min?: number;
  max?: number; mono?: boolean; full?: boolean; hint?: string; placeholder?: string;
  choices?: { value: string; label: string }[] };
function fieldBlock(options: FieldOptions) {
  const input =
    options.type === 'select'
      ? h(
          'select',
          { class: 'field-select', id: options.id },
          ...(options.choices || []).map((choice) =>
            h('option', { value: choice.value, selected: choice.value === options.value }, choice.label),
          ),
        )
      : h('input', {
          class: `field-input${options.mono ? ' is-mono' : ''}`,
          id: options.id,
          type: options.type || 'text',
          value: options.value ?? '',
          placeholder: options.placeholder || '',
          autocomplete: 'off',
          spellcheck: 'false',
          min: options.min,
          max: options.max,
        });

  return h(
    'div',
    { class: `field${options.full ? ' is-full' : ''}` },
    h('label', { class: 'field-label', for: options.id }, options.label),
    input,
    options.hint ? h('span', { class: 'field-hint', text: options.hint }) : null,
  );
}

export function openSettings(bootstrap: Bootstrap, events: {
  git(signal: AbortSignal): Promise<GitInfo>;
  save(payload: SettingsPatch): Promise<void>;
  clear(): Promise<void>;
}) {
  const settings = bootstrap.settings;
  const sourceKey = bootstrap.pluginsDirSource === 'hostProfile' ? 'settings.sourceHostProfile' : 'settings.sourceUnresolved';
  let clearToken = false;
  const gitBadge = h('span', { class: 'badge-line', text: t('footer.syncing') });
  const gitHint = h('span', { class: 'field-hint' });
  const controller = new AbortController();

  const envSection = h(
    'section',
    { class: 'section' },
    h('div', { class: 'section-label' }, icon('folder', 12), t('settings.envTitle')),
    kvList([
      { label: t('settings.pluginsDir'), value: bootstrap.pluginsDir || '—', mono: true },
      { label: t('settings.pluginsDirSource'), value: t(sourceKey) },
    ]),
    h(
      'div',
      { class: 'inline-row', style: { marginTop: '8px' } },
      gitBadge,
      gitHint,
    ),
  );

  const methodField = fieldBlock({
    id: 'settings-method',
    label: t('settings.downloadMethod'),
    type: 'select',
    value: settings.downloadMethod || 'auto',
    choices: [
      { value: 'auto', label: t('settings.method.auto') },
      { value: 'git', label: t('settings.method.git') },
      { value: 'api', label: t('settings.method.api') },
    ],
  });

  const maxBackupsField = fieldBlock({
    id: 'settings-max-backups',
    label: t('settings.maxBackups'),
    type: 'number',
    value: settings.maxBackupsPerPlugin ?? 5,
    min: 1,
    max: 20,
    hint: t('settings.maxBackupsHint'),
  });

  const rawBaseField = fieldBlock({
    id: 'settings-raw-base',
    label: t('settings.rawBaseUrl'),
    value: settings.rawBaseUrl || '',
    placeholder: DEFAULT_RAW_BASE,
    hint: t('settings.rawBaseUrlHint'),
    mono: true,
    full: true,
  });

  const gitCloneField = fieldBlock({
    id: 'settings-git-clone',
    label: t('settings.gitCloneUrl'),
    value: settings.gitCloneUrl || '',
    placeholder: DEFAULT_GIT_CLONE_URL,
    hint: t('settings.gitCloneUrlHint'),
    mono: true,
    full: true,
  });

  const apiBaseField = fieldBlock({
    id: 'settings-api-base',
    label: t('settings.apiBaseUrl'),
    value: settings.apiBaseUrl || '',
    placeholder: DEFAULT_API_BASE,
    hint: t('settings.apiBaseUrlHint'),
    mono: true,
    full: true,
  });

  const tokenInput = h('input', {
    class: 'field-input is-mono',
    id: 'settings-token',
    type: 'password',
    value: '',
    placeholder: t('settings.tokenPlaceholder'),
    autocomplete: 'new-password',
    spellcheck: 'false',
  });

  const tokenState = h('span', {
    class: 'field-hint',
    text: settings.hasGithubToken ? t('settings.tokenSaved') : t('settings.tokenNone'),
  });

  const clearTokenButton = settings.hasGithubToken
    ? h(
        'button',
        {
          class: 'btn btn-secondary btn-sm',
          type: 'button',
          onclick: () => {
            clearToken = true;
            tokenInput.value = '';
            tokenInput.disabled = true;
            tokenState.textContent = t('settings.tokenClearQueued');
            if (clearTokenButton) clearTokenButton.disabled = true;
          },
        },
        icon('trash', 13),
        t('settings.tokenClear'),
      )
    : null;

  const tokenSection = h(
    'section',
    { class: 'section' },
    h('div', { class: 'section-label' }, icon('key', 12), t('settings.tokenTitle')),
    h(
      'div',
      { class: 'field is-full' },
      h('label', { class: 'field-label', for: 'settings-token' }, t('settings.token')),
      tokenInput,
      tokenState,
    ),
    clearTokenButton
      ? h('div', { class: 'inline-row', style: { marginTop: '7px' } }, clearTokenButton)
      : h('span', { class: 'field-hint', text: t('settings.tokenKeep') }),
  );

  const cacheSection = h(
    'section',
    { class: 'section' },
    h('div', { class: 'section-label' }, icon('database', 12), t('settings.cacheTitle')),
    h(
      'div',
      { class: 'inline-row' },
      h(
        'button',
        {
          class: 'btn btn-secondary btn-sm',
          type: 'button',
          onclick: async (event) => {
            const button = event.currentTarget;
            if (!(button instanceof HTMLButtonElement)) return;
            button.disabled = true;
            try {
              await events.clear();
              toast(t('toast.cacheCleared'), 'success');
            } catch (error) {
              toastError(error);
            } finally {
              button.disabled = false;
            }
          },
        },
        icon('refresh', 13),
        t('settings.clearCache'),
      ),
      h('span', { class: 'field-hint', text: t('settings.cacheHint') }),
    ),
  );

  const saveButton = h('button', { class: 'btn btn-primary', type: 'button' }, t('btn.save'));
  const cancelButton = h(
    'button',
    { class: 'btn btn-secondary', type: 'button', onclick: () => entry.close() },
    t('btn.cancel'),
  );

  const bodyNodes = [
    h('p', { class: 'modal-sub', text: t('settings.sub') }),
    envSection,
    h(
      'section',
      { class: 'section' },
      h('div', { class: 'section-label' }, icon('download', 12), t('settings.downloadTitle')),
      h(
        'div',
        { class: 'form-grid' },
        methodField,
        maxBackupsField,
        rawBaseField,
        gitCloneField,
        apiBaseField,
      ),
    ),
    tokenSection,
    cacheSection,
  ];

  const entry = openModal({
    title: t('settings.title'),
    bodyNodes,
    footerNodes: [cancelButton, h('span', { class: 'spacer' }), saveButton],
    wide: true,
    onClose: () => controller.abort(),
  });
  void events.git(controller.signal).then(result => {
    if (controller.signal.aborted) return;
    gitBadge.classList.add(result.gitAvailable ? 'is-ok' : 'is-warn');
    gitBadge.replaceChildren(icon(result.gitAvailable ? 'check' : 'alert', 11), result.gitAvailable
      ? t('settings.gitAvailable', { version: result.gitVersion ?? '' }) : t('settings.gitMissing'));
    gitHint.textContent = t(result.gitAvailable ? 'settings.gitHintOn' : 'settings.gitHintOff');
  }).catch(() => {
    if (!controller.signal.aborted) gitBadge.textContent = bilingual('Git status unavailable', '无法检查 Git 状态');
  });

  function fieldValue(id: string) {
    return entry.modal.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)?.value ?? '';
  }


  saveButton.addEventListener('click', async () => {
    const maxBackups = Number(fieldValue('settings-max-backups'));
    if (!Number.isFinite(maxBackups) || maxBackups < 1 || maxBackups > 20) {
      toast(t('settings.invalidNumber'), 'error');
      return;
    }
    const urls = {
      rawBaseUrl: fieldValue('settings-raw-base').trim(),
      gitCloneUrl: fieldValue('settings-git-clone').trim(),
      apiBaseUrl: fieldValue('settings-api-base').trim(),
    };
    try {
      for (const url of Object.values(urls)) validateHttpsUrl(url, { allowEmpty: true, allowLocalHttp: true });
    } catch {
      toast(t('settings.invalidUrl'), 'error');
      return;
    }

    const method = fieldValue('settings-method');
    const payload: SettingsPatch = {
      downloadMethod: method === 'git' || method === 'api' ? method : 'auto',
      rawBaseUrl: urls.rawBaseUrl,
      gitCloneUrl: urls.gitCloneUrl,
      apiBaseUrl: urls.apiBaseUrl,
      maxBackupsPerPlugin: Math.round(maxBackups),
    };
    const token = tokenInput.value.trim();
    if (token) payload.githubToken = token;
    if (clearToken) payload.clearGithubToken = true;

    saveButton.disabled = true;
    cancelButton.disabled = true;
    const originalLabel = saveButton.textContent;
    saveButton.textContent = t('btn.saving');
    try {
      await events.save(payload);
      toast(t('toast.settingsSaved'), 'success');
      if (clearToken) toast(t('toast.tokenCleared'), 'info');
      entry.close();
    } catch (error) {
      toastError(error);
      saveButton.disabled = false;
      cancelButton.disabled = false;
      saveButton.textContent = originalLabel;
    }
  });
  return entry;
}
