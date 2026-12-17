import { byId, h, icon, type createIcons } from './dom.js';
import { noticeNode } from './dialogs.js';
import { markdownNode } from './markdown.js';
import { statusOf, versionText, type Listing } from './model.js';
import { permissionEntries, permissionInfo } from './permissions.js';
import { branchPermissionsLabel, categoryLabel, creditOf, descOf, restriction, statusBadgeNode,
  titleOf, unknownPermissionsLabel } from './presentation.js';
import type { CapabilityCounts, CatalogItem, InstalledPlugin, LocalContext, PluginDetail, PreviewInput } from './types.js';
import { bilingual, t } from './ui.js';

const CAPABILITY_KEYS: [string, keyof CapabilityCounts][] = [
  ['skills', 'skillsCount'], ['mcpServers', 'mcpServersCount'], ['agents', 'agentsCount'],
  ['hooks', 'hooksCount'], ['hostBindings', 'bindingsCount'], ['apps', 'appsCount'],
];
type ReadmeLanguage = 'zh' | 'en';

function buildAuditPanel(item: CatalogItem | InstalledPlugin) {
  const perms = permissionEntries(item.permissions);
  const known = item.permissionsKnown;
  const panel = h('section', { class: 'panel' });
  panel.appendChild(
    h(
      'div',
      { class: 'panel-head' },
      icon('shield', 14),
      h('span', { class: 'panel-title', text: t('drawer.auditTitle') }),
      h('span', { class: 'panel-count', text: known ? String(perms.length) : '?' }),
    ),
  );

  const body = h('div', { class: 'panel-body' });
  body.appendChild(h('p', { class: 'panel-hint', text: t('drawer.auditHint') }));

  if (!known) {
    body.appendChild(h('p', { class: 'panel-hint', text: unknownPermissionsLabel() }));
  }
  if (item.kind === 'catalog' && item.permissionsProof === 'branch') {
    body.appendChild(h('p', { class: 'panel-hint', text: branchPermissionsLabel() }));
  }
  if (known && !perms.length) {
    body.appendChild(
      h('div', { class: 'zero-perms' }, icon('check', 15), h('span', { text: t('drawer.permNone') })),
    );
    body.appendChild(h('p', { class: 'panel-hint', text: t('drawer.permNoneHint') }));
  } else if (perms.length) {
    const list = h('ul', { class: 'perm-list' });
    for (const entry of perms) {
      const info = permissionInfo(entry.id, entry.risk);
      const label = t(info.labelKey, info.params);
      const description = t(info.descKey, info.params);
      list.appendChild(
        h(
          'li',
          { class: 'perm-item' },
          h(
            'div',
            { class: 'perm-main' },
            h(
              'div',
              { class: 'perm-name' },
              h('span', { class: 'perm-key', text: entry.id }),
              h('span', { class: 'perm-label', text: label }),
            ),
            h('div', { class: 'perm-desc', text: description }),
          ),
          h('span', { class: `risk is-${info.risk}` }, t(`perm.risk.${info.risk}`)),
        ),
      );
    }
    body.appendChild(list);
  }

  if (item.unknownPermissions.length) {
    body.appendChild(h('p', { class: 'panel-hint', text: item.unknownPermissions.join(', ') }));
  }
  const counts = CAPABILITY_KEYS.flatMap(([key, field]) => {
    const count = item.capabilities?.[field];
    return typeof count === 'number' && count > 0 ? [{ key, count }] : [];
  });
  const capBlock = h('div', { class: 'cap-block' }, h('div', { class: 'cap-title', text: t('drawer.capTitle') }));
  if (counts.length) {
    const list = h('div', { class: 'cap-list' });
    for (const entry of counts) {
      list.appendChild(
        h(
          'span',
          { class: 'cap-item' },
          icon('layers', 12),
          h('span', { text: t(`drawer.cap.${entry.key}`) }),
          h('strong', { text: String(entry.count) }),
        ),
      );
    }
    capBlock.appendChild(list);
  } else {
    capBlock.appendChild(h('p', { class: 'cap-none', text: item.capabilitiesKnown ? t('drawer.capNone')
      : bilingual('Capabilities unverified', '能力声明未核实') }));
  }
  body.appendChild(capBlock);

  panel.appendChild(body);
  return panel;
}

function buildReadmeSection(detail: PluginDetail | null, preferred: ReadmeLanguage, select: (language: ReadmeLanguage) => void) {
  const payload = detail?.readme;
  const zh = payload?.zh ?? '';
  const en = payload?.en ?? '';
  let active = preferred;
  let body = active === 'zh' ? zh : en;
  let missingNote = '';

  if (!body.trim()) {
    const other = active === 'zh' ? 'en' : 'zh';
    const alternate = other === 'zh' ? zh : en;
    if (alternate.trim()) {
      active = other;
      body = alternate;
      missingNote = preferred === 'zh' ? t('drawer.readmeMissingZh') : t('drawer.readmeMissingEn');
    }
  }

  const section = h('section', { class: 'section' });
  const tabs = h('div', { class: 'seg readme-tabs' });
  for (const entry of [
    { id: 'zh', label: t('drawer.readmeZh') },
    { id: 'en', label: t('drawer.readmeEn') },
  ] as const) {
    tabs.appendChild(
      h(
        'button',
        {
          class: 'seg-btn',
          type: 'button',
          'aria-pressed': active === entry.id ? 'true' : 'false',
          onclick: () => select(entry.id),
        },
        entry.label,
      ),
    );
  }

  section.appendChild(
    h('div', { class: 'readme-head' }, h('h3', { text: t('drawer.readmeTitle') }), tabs),
  );

  const activeSections = payload?.sections?.[active];
  const dataAccess = (activeSections?.dataAndAccess || payload?.dataAndAccessSection || '').trim();
  const testedEnv = (activeSections?.testedEnv || payload?.testedEnvSection || '').trim();

  if (dataAccess) {
    section.appendChild(
      h(
        'div',
        { class: 'callout' },
        icon('shield', 14),
        h(
          'div',
          { class: 'callout-body' },
          h('div', { class: 'callout-title', text: t('drawer.dataAccess') }),
          h('div', { class: 'callout-text' }, markdownNode(dataAccess)),
        ),
      ),
    );
  }

  if (testedEnv) {
    section.appendChild(
      h(
        'div',
        { class: 'callout is-neutral' },
        icon('info', 14),
        h(
          'div',
          { class: 'callout-body' },
          h('div', { class: 'callout-title', text: t('drawer.testedEnv') }),
          h('div', { class: 'callout-text' }, markdownNode(testedEnv)),
        ),
      ),
    );
  }

  if (missingNote && detail?.readmeLoaded) section.appendChild(h('p', { class: 'panel-hint', text: missingNote }));
  if (body.trim() || detail?.readmeLoaded) section.appendChild(markdownNode(body, t('drawer.readmeEmpty')));
  return section;
}


type DrawerData = {
  listing: Listing;
  detail: PluginDetail | null;
  detailLoading: boolean;
  detailError: boolean;
  context?: LocalContext;
  backupCount: number | null;
  busy: boolean;
  preview: PreviewInput | null;
  uninstall: InstalledPlugin | null;
  readmeLanguage: ReadmeLanguage | null;
  hasCommunityItem: boolean;
};

type DrawerEvents = {
  close(): void;
  preview(input: PreviewInput, item: CatalogItem): void;
  uninstall(item: InstalledPlugin): void;
  backups(): void;
  community(): void;
  retryDetail(): void;
  readmeLanguage(language: ReadmeLanguage): void;
};

function drawerActions(data: DrawerData, events: DrawerEvents) {
  const { listing, preview, uninstall } = data;
  const foot = h('div', { class: 'drawer-foot' });
  const status = statusOf(listing, data.context?.selfPluginId);
  const button = (label: string, style: string, onclick: () => void) =>
    h('button', { class: `btn ${style}`, type: 'button', onclick, disabled: data.busy }, label);
  if (status === 'self') {
    foot.append(h('span', { class: 'status-badge is-self' }, t('action.protected')),
      h('span', { class: 'spacer' }), h('p', { class: 'foot-note', text: t('drawer.selfNote') }));
    return foot;
  }
  if (listing.kind !== 'installed' && preview) {
    const item = listing.item;
    const label = preview.intent === 'update' ? t('action.update', { version: item.version ?? '' })
      : t(`action.${preview.intent}`);
    foot.append(button(label, preview.intent === 'reinstall' ? 'btn-secondary' : 'btn-primary',
      () => events.preview(preview, item)));
  }
  if (uninstall) foot.append(button(t('action.uninstall'), 'btn-danger', () => events.uninstall(uninstall)));
  foot.append(h('span', { class: 'spacer' }));
  if (data.backupCount) foot.append(h('button', { class: 'link-btn', type: 'button', onclick: events.backups },
    t(data.backupCount === 1 ? 'drawer.backupsLink' : 'drawer.backupsLinkPlural', { count: data.backupCount })));
  if (!preview && !uninstall) {
    const local = listing.kind === 'installed' ? listing.item : listing.installed;
    const message = restriction(data.context) || (local && !local.marketManaged ? t('drawer.unmanagedNote')
      : bilingual('Changes unavailable for this selection', '当前条目暂不可操作'));
    foot.append(h('p', { class: 'foot-note', text: message }));
  }
  return foot;
}

export function renderDrawer(data: DrawerData, events: DrawerEvents, iconBox: ReturnType<typeof createIcons>['iconBox']) {
  const { listing } = data;
  const item = data.detail?.item ?? listing.item;
  const { pluginId } = item;
  const title = titleOf(item);
  const credit = creditOf(item);
  const installed = listing.kind === 'installed' ? listing.item : listing.installed;
  const minHost = item.minHostVersion;
  const version = listing.kind === 'update' ? `${versionText(listing.installed.version)} → ${versionText(item.version)}`
    : versionText(item.version);
  const repoPath = item.kind === 'catalog' ? item.repoPath : '';

  const head = h(
    'div',
    { class: 'drawer-head' },
    h(
      'div',
      { class: 'drawer-top' },
      iconBox(pluginId, title, 'drawer-icon', listing.kind === 'catalog'),
      h(
        'div',
        { class: 'drawer-title-wrap' },
        h('h2', { class: 'drawer-title', text: title }),
        h(
          'div',
          { class: 'drawer-sub' },
          h('code', { text: pluginId }),
          credit ? h('span', { text: '·' }) : null,
          credit
            ? h('span', { text: t('drawer.by', { author: credit }) })
            : h('span', { text: t('drawer.unknownAuthor') }),
        ),
        h(
          'div',
          { class: 'drawer-badges' },
          statusBadgeNode(listing, data.context?.selfPluginId),
          version
            ? h(
                'span',
                { class: `tag${listing.kind === 'update' ? ' is-version-update' : ' is-version'}` },
                version,
              )
            : null,
          minHost ? h('span', { class: 'tag', text: `>=${minHost}` }) : null,
          item?.category ? h('span', { class: 'tag', text: categoryLabel(item.category) }) : null,
        ),
        repoPath
          ? h('div', { class: 'drawer-repo' }, icon('folder', 12), h('span', { text: repoPath }))
          : null,
      ),
      h(
        'button',
        { class: 'drawer-close', type: 'button', 'aria-label': t('btn.close'), onclick: events.close },
        icon('close', 15),
      ),
    ),
  );


  const body = h('div', { class: 'drawer-body' });
  const description = descOf(item);
  if (description) body.append(h('p', { class: 'panel-hint', text: description }));
  if (listing.kind === 'installed' && !listing.item.validManifest) {
    body.append(noticeNode(bilingual('Local manifest is unavailable or invalid', '本地清单不可读或无效'), 'warn'));
  }
  body.append(buildAuditPanel(item));
  const rows = [
    { label: t('drawer.meta.repoPath'), value: repoPath, mono: true },
    { label: t('drawer.meta.minHost'), value: minHost ? `>=${minHost}`
      : item.minHostVersionKnown ? '—' : bilingual('Unverified', '未核实'), mono: true },
    { label: t('drawer.meta.category'), value: categoryLabel(item.category) },
    { label: t('drawer.meta.author'), value: credit },
    { label: t('drawer.meta.installedVersion'), value: installed ? versionText(installed.version) : '', mono: true },
    { label: t('drawer.meta.installedPath'), value: installed?.path, mono: true },
    { label: t('drawer.meta.source'), value: t(listing.kind === 'installed' ? 'drawer.meta.sourceLocal' : 'drawer.meta.sourceRegistry') },
  ];
  body.append(h('div', { class: 'meta-grid' }, rows.filter(row => row.value).map(row =>
    h('div', { class: 'meta-row' },
      h('span', { class: 'meta-label', text: row.label }),
      h('span', { class: `meta-value${row.mono ? ' is-mono' : ''}`, text: row.value }),
    ),
  )));
  if (item.kind === 'catalog') {
    if (data.detailLoading) body.append(h('p', { class: 'panel-hint', text: t('drawer.auditLoading') }));
    if (data.detailError) {
      body.append(noticeNode(t('drawer.detailErrorBody'), 'warn'),
        h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: events.retryDetail }, t('btn.retry')));
    }
    body.append(buildReadmeSection(data.detail, data.readmeLanguage ?? bilingual('en', 'zh') as ReadmeLanguage,
      events.readmeLanguage));
  } else if (data.hasCommunityItem) {
    body.append(h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: events.community },
      bilingual('View community details', '查看社区详情')));
  }

  const root = byId('drawer');
  const old = root.querySelector('.drawer-body');
  const scroll = old?.scrollTop ?? 0;
  root.replaceChildren(head, body, drawerActions(data, events));
  body.scrollTop = scroll;
  root.setAttribute('aria-label', t('drawer.ariaLabel'));
}
