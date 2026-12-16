/**
 * MiniApp Market — bilingual copy (English / Simplified Chinese).
 *
 * Pure data plus one tiny formatter: no imports, no network, no DOM access.
 * Keys are flat and dotted so a missing entry is easy to spot; every key in one
 * dictionary must exist in the other (see the parity note at the bottom of the file).
 */

export const LANGUAGES = ['en', 'zh-Hans'];

/** Map any Host language tag to one of the two shipped dictionaries. */
export function normalizeLanguage(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return 'en';
  if (raw.startsWith('zh')) return 'zh-Hans';
  return 'en';
}

/** Replace `{token}` placeholders; unknown values are left as-is. */
export function formatMessage(template, params) {
  if (!params) return template;
  return String(template).replace(/\{(\w+)\}/g, (match, key) => {
    const value = params[key];
    if (value === undefined || value === null) return match;
    return String(value);
  });
}

const en = {
  // ---- shell ----
  'app.title': 'MiniApp Market',
  'app.subtitle': 'Install, audit and roll back community MiniApps',

  'search.placeholder': 'Search MiniApps, authors, categories…',
  'search.ariaLabel': 'Search MiniApps',
  'search.clear': 'Clear search',

  'btn.sync': 'Sync Latest',
  'btn.syncTitle': 'Fetch the latest catalog from MiniMax-AI/MiniMax-Code-MiniApps',
  'btn.popout': 'Open in a window',
  'btn.popoutTitle': 'Pop this market out into its own window',
  'btn.popoutBack': 'Dock back into the panel',
  'btn.settings': 'Settings',
  'btn.settingsTitle': 'Market settings',
  'btn.language': 'Switch language',
  'btn.languageTitle': 'Switch between Chinese and English',
  'btn.theme': 'Switch theme',
  'btn.themeTitle': 'Switch between light and dark',
  'btn.openPlugins': 'Open MiniApps Page',
  'btn.dismiss': 'Dismiss',
  'btn.close': 'Close',
  'btn.cancel': 'Cancel',
  'btn.save': 'Save',
  'btn.saving': 'Saving…',
  'btn.working': 'Working…',
  'btn.retry': 'Retry',
  'btn.refresh': 'Refresh',
  'btn.reload': 'Reload',

  'tabs.ariaLabel': 'Market sections',

  // ---- change notice banner ----
  'banner.title': 'MiniApps updated',
  'banner.body':
    'Changes are saved locally and take effect immediately without restarting MiniMax Code. Open the MiniApps page to use them (if an updated MiniApp is currently open, reopen it to load the new version).',
  'banner.pending': '{count} recent change',
  'banner.pendingPlural': '{count} recent changes',
  'banner.dismissed': 'Banner hidden until the next change',
  'banner.noHostNav': 'Open the MiniApps page from the MiniMax Code sidebar to view your changes',
  'banner.openFailed': 'Could not open the MiniApps page',

  // ---- tabs ----
  'tab.discover': 'Discover',
  'tab.installed': 'Installed',
  'tab.updates': 'Updates',
  'tab.backups': 'Backups',

  // ---- filters ----
  'filter.category': 'Category',
  'filter.permissions': 'Permissions',
  'filter.category.all': 'All',
  'filter.perm.all': 'All',
  'filter.perm.zero': 'Zero Permissions',
  'filter.perm.has': 'Has Permissions',
  'filter.reset': 'Reset filters',

  'category.office': 'Office',
  'category.studio': 'Studio',
  'category.design-sites': 'Design & Sites',
  'category.code': 'Code',
  'category.business': 'Business',
  'category.sales': 'Sales',
  'category.productivity': 'Productivity',
  'category.science-healthcare': 'Science & Healthcare',
  'category.education': 'Education',
  'category.other': 'Other',

  // ---- statuses ----
  'status.installed': 'Installed',
  'status.update_available': 'Update Available',
  'status.self': 'Self',
  'status.local_only': 'Local',
  'status.not_installed': 'Not installed',

  // ---- cards ----
  'card.zeroPermissions': 'Zero Permissions',
  'card.permissionCount': '{count} Permission',
  'card.permissionCountPlural': '{count} Permissions',
  'card.viewInstall': 'View & Install',
  'card.update': 'Update',
  'card.details': 'Details',
  'card.noDescription': 'No description provided.',
  'card.by': 'by {author}',

  // ---- empty states ----
  'empty.discover.title': 'No MiniApps match',
  'empty.discover.body': 'Try a different search term, or loosen the category and permission filters.',
  'empty.discover.cta': 'Reset filters',
  'empty.installed.title': 'Nothing installed yet',
  'empty.installed.body': 'Browse Discover and install a MiniApp — it appears here with its version and quick actions.',
  'empty.installed.cta': 'Browse Discover',
  'empty.updates.title': 'Everything is up to date',
  'empty.updates.body': 'No installed MiniApp has a newer version in the catalog right now.',
  'empty.filtered.title': 'No results',
  'empty.filtered.body': 'The current filters hide everything. Reset them to see the full list.',
  'empty.error.title': 'Could not load the catalog',
  'empty.error.body': 'The market service did not answer. Check that the MiniApp backend is running, then retry.',

  // ---- drawer ----
  'drawer.ariaLabel': 'MiniApp details',
  'drawer.by': 'by {author}',
  'drawer.unknownAuthor': 'unknown author',
  'drawer.auditTitle': 'Permissions & capabilities',
  'drawer.auditHint':
    'What this MiniApp asks the Host for. Review it before installing — these grants apply the moment it runs.',
  'drawer.auditLoading': 'Reading the manifest…',
  'drawer.permNone': 'No extra Host permissions declared',
  'drawer.permNoneHint': 'This MiniApp runs with no privileged access to your chats, tools or devices.',
  'drawer.permCount': '{count} declared',
  'drawer.capTitle': 'Bundled capabilities',
  'drawer.capNone': 'No bundled skills, MCP servers, agents, hooks or apps.',
  'drawer.cap.skills': 'Skills',
  'drawer.cap.mcpServers': 'MCP servers',
  'drawer.cap.agents': 'Agents',
  'drawer.cap.hooks': 'Hooks',
  'drawer.cap.hostBindings': 'Host bindings',
  'drawer.cap.apps': 'Apps',
  'drawer.metaTitle': 'Details',
  'drawer.meta.pluginId': 'Plugin ID',
  'drawer.meta.repoPath': 'Repo path',
  'drawer.meta.installedVersion': 'Installed version',
  'drawer.meta.latestVersion': 'Catalog version',
  'drawer.meta.minHost': 'Minimum Host',
  'drawer.meta.category': 'Category',
  'drawer.meta.author': 'Author',
  'drawer.meta.installedPath': 'Installed at',
  'drawer.meta.source': 'Source',
  'drawer.meta.sourceLocal': 'Local folder',
  'drawer.meta.sourceRegistry': 'Registry',
  'drawer.meta.backups': 'Backups',
  'drawer.readmeTitle': 'README',
  'drawer.readmeZh': '中文 README',
  'drawer.readmeEn': 'English README',
  'drawer.readmeEmpty': 'This plugin ships no README.',
  'drawer.readmeMissingEn': 'No English README for this plugin.',
  'drawer.readmeMissingZh': 'No Chinese README for this plugin.',
  'drawer.dataAccess': 'Data & access',
  'drawer.testedEnv': 'Tested environment',
  'drawer.localBadge': 'Installed locally',
  'drawer.detailError': 'Could not load full details',
  'drawer.detailErrorBody': 'Showing catalog information only. The plugin detail endpoint did not answer.',
  'drawer.backupsLink': 'View {count} backup',
  'drawer.backupsLinkPlural': 'View {count} backups',
  'drawer.selfNote': 'This is the marketplace you are using right now — it cannot uninstall itself.',

  // ---- actions ----
  'action.install': 'Install MiniApp',
  'action.update': 'Update to v{version}',
  'action.updateShort': 'Update',
  'action.reinstall': 'Reinstall',
  'action.uninstall': 'Uninstall',
  'action.details': 'Details',
  'action.protected': 'Protected (Running Market App)',
  'action.restore': 'Restore (Rollback)',
  'action.delete': 'Delete',
  'action.openFolder': 'Copy path',
  'action.viewBackups': 'Backups',
  'action.copied': 'Path copied',

  // ---- confirms ----
  'confirm.install.title': 'Install {name}?',
  'confirm.install.sub': 'v{version} will be downloaded and unpacked into your plugins folder.',
  'confirm.update.title': 'Update {name} to v{version}?',
  'confirm.update.sub': 'v{from} is backed up first, then v{version} is installed.',
  'confirm.reinstall.title': 'Reinstall {name}?',
  'confirm.reinstall.sub': 'The current copy is backed up, then v{version} is written again.',
  'confirm.uninstall.title': 'Uninstall {name}?',
  'confirm.uninstall.sub': 'The plugin folder is removed. A backup stays behind so you can roll back later.',
  'confirm.rollback.title': 'Restore {name} to v{version}?',
  'confirm.rollback.sub': 'The version on disk is backed up first, then backup {backupId} is restored.',
  'confirm.deleteBackup.title': 'Delete this backup?',
  'confirm.deleteBackup.sub': '{name} v{version} — the backup is removed from disk permanently.',
  'confirm.targetPath': 'Target path',
  'confirm.pluginId': 'Plugin ID',
  'confirm.permissions': 'Permissions',
  'confirm.minHost': 'Minimum Host version',
  'confirm.version': 'Version',
  'confirm.backupId': 'Backup ID',
  'confirm.backupNote': 'A safety backup of the current version is created before anything is replaced.',
  'confirm.installOk': 'Install',
  'confirm.updateOk': 'Update',
  'confirm.reinstallOk': 'Reinstall',
  'confirm.uninstallOk': 'Uninstall',
  'confirm.rollbackOk': 'Restore',
  'confirm.deleteOk': 'Delete',
  'confirm.selfBlocked': 'This plugin is the running market — it cannot be removed.',

  // ---- toasts ----
  'toast.installed': '{name} v{version} installed',
  'toast.updated': '{name} updated to v{version}',
  'toast.reinstalled': '{name} v{version} reinstalled',
  'toast.uninstalled': '{name} uninstalled',
  'toast.rolledBack': '{name} restored to v{version}',
  'toast.backupDeleted': 'Backup deleted',
  'toast.settingsSaved': 'Settings saved',
  'toast.cacheCleared': 'Catalog and icon cache cleared',
  'toast.synced': 'Catalog synced',
  'toast.busy': 'Another action is still running',
  'toast.loadedFromCache': 'Registry unreachable — showing the cached catalog',
  'toast.backupSafety': 'Safety backup {id} created',
  'toast.tokenCleared': 'Saved GitHub token cleared',
  'toast.nothingToDo': 'Nothing to do',

  // ---- settings ----
  'settings.title': 'Settings',
  'settings.sub': 'Where plugins live, how they are downloaded, and how many backups are kept.',
  'settings.envTitle': 'Environment',
  'settings.pluginsDir': 'Plugins directory',
  'settings.pluginsDirSource': 'Detected via',
  'settings.sourceCustom': 'custom setting',
  'settings.sourcePluginRoot': 'plugin root',
  'settings.sourceDataDirAncestor': 'data directory',
  'settings.sourceDefault': 'default location',
  'settings.gitAvailable': 'git {version}',
  'settings.gitMissing': 'git not found',
  'settings.gitHintOn': 'Git downloads are available for clone-based updates.',
  'settings.gitHintOff': 'Git is missing — downloads fall back to the HTTP API method.',
  'settings.downloadTitle': 'Download & sources',
  'settings.customDir': 'Custom plugins directory',
  'settings.customDirHint': 'Leave empty to use the detected directory above.',
  'settings.downloadMethod': 'Download method',
  'settings.method.auto': 'Auto (git when available)',
  'settings.method.git': 'Git clone',
  'settings.method.api': 'HTTP API',
  'settings.rawBaseUrl': 'Raw base URL',
  'settings.rawBaseUrlHint': 'Used to fetch READMEs, manifests and icons.',
  'settings.gitCloneUrl': 'Git clone URL',
  'settings.gitCloneUrlHint': 'Repository cloned when the git method is selected.',
  'settings.apiBaseUrl': 'API base URL',
  'settings.apiBaseUrlHint': 'Archive download endpoint for the HTTP API method.',
  'settings.maxBackups': 'Max backups per plugin',
  'settings.maxBackupsHint': 'Between 1 and 20. Oldest backups are pruned first.',
  'settings.tokenTitle': 'GitHub token',
  'settings.token': 'Token',
  'settings.tokenPlaceholder': 'ghp_… (stored write-only)',
  'settings.tokenSaved': 'A token is saved on this machine.',
  'settings.tokenNone': 'No token saved — public rate limits apply.',
  'settings.tokenClear': 'Clear saved token',
  'settings.tokenClearQueued': 'Token will be cleared when you save',
  'settings.tokenKeep': 'Leave blank to keep the saved token',
  'settings.cacheTitle': 'Cache',
  'settings.cacheHint': 'Catalog metadata and plugin icons are re-fetched on the next sync.',
  'settings.clearCache': 'Clear catalog & icon cache',
  'settings.cacheClearedInline': 'Cache cleared',
  'settings.invalidNumber': 'Enter a number between 1 and 20',
  'settings.invalidUrl': 'Enter a valid http(s) URL',

  // ---- backups ----
  'backups.title': 'Backups',
  'backups.sub': 'Every install, update, uninstall and rollback keeps a copy you can restore.',
  'backups.empty': 'No backups yet',
  'backups.emptyBody': 'Backups appear here after you update, uninstall or roll back a plugin.',
  'backups.col.plugin': 'Plugin',
  'backups.col.version': 'Version',
  'backups.col.reason': 'Reason',
  'backups.col.created': 'Created',
  'backups.col.files': 'Files',
  'backups.col.actions': 'Actions',
  'backups.reason.update': 'Before update',
  'backups.reason.uninstall': 'Before uninstall',
  'backups.reason.rollback': 'Before rollback',
  'backups.reason.reinstall': 'Before reinstall',
  'backups.reason.install': 'Before install',
  'backups.reason.manual': 'Manual',
  'backups.reason.unknown': 'Snapshot',
  'backups.count': '{count} backup',
  'backups.countPlural': '{count} backups',
  'backups.totalSize': '{files} files',
  'backups.loading': 'Loading backups…',

  // ---- footer ----
  'footer.never': 'never synced',
  'footer.lastSync': 'Last sync {time}',
  'footer.syncing': 'Syncing…',
  'footer.cacheHit': 'from cache',
  'footer.live': 'live',
  'footer.stats': '{total} MiniApps · {installed} installed · {updates} updates',
  'footer.loadFailed': 'Catalog unavailable',
  'footer.ready': 'Ready',

  // ---- permission labels & risk ----
  'perm.risk.high': 'High',
  'perm.risk.medium': 'Medium',
  'perm.risk.low': 'Low',
  'perm.agentRun.label': 'Agent access',
  'perm.agentRun.desc': 'Can start Agent turns that read and write files and run shell commands on your machine.',
  'perm.sessionRead.label': 'Conversation access',
  'perm.sessionRead.desc': 'Can list and read your chat conversations, including their text.',
  'perm.toolCall.label': 'Tool access',
  'perm.toolCall.desc': 'Can request and run Host tools, which may reach files, the network or other apps.',
  'perm.mic.label': 'Microphone',
  'perm.mic.desc': 'Can capture audio from your microphone while it is open.',
  'perm.camera.label': 'Camera',
  'perm.camera.desc': 'Can capture photos or video from your camera while it is open.',
  'perm.notifications.label': 'System notifications',
  'perm.notifications.desc': 'Can show desktop notifications, including while you are elsewhere.',
  'perm.navRead.label': 'Navigation state',
  'perm.navRead.desc': 'Can see which Host screen you are on, such as Home, Chat or Plugins.',
  'perm.connector.label': '{provider} connector',
  'perm.connector.desc': 'Can read and act on the {provider} account connected to this Host.',
  'perm.deviceGeneric.label': 'Device access',
  'perm.deviceGeneric.desc': 'Can use a device capability declared by this MiniApp.',
  'perm.generic.label': 'Host permission',
  'perm.generic.desc': 'Declared by the plugin. Review the README before granting it.',

  // ---- errors ----
  'error.title': 'Something went wrong',
  'error.PLUGIN_IN_USE': 'The plugin is in use. Close its window or task, then try again.',
  'error.GITHUB_RATE_LIMITED': 'GitHub rate limit reached. Add a token in Settings, or retry later.',
  'error.VALIDATION_FAILED': 'The plugin failed validation, so nothing was written.',
  'error.SELF_PROTECTED': 'This is the running market plugin — it cannot be uninstalled.',
  'error.HOST_UNSUPPORTED': 'Plugin changes are only supported on Windows with MiniMax Code 3.1.26 or newer.',
  'error.NOT_FOUND': 'Not found. The plugin or backup may have moved.',
  'error.PLUGIN_NOT_FOUND': 'That plugin is not in the catalog or on disk.',
  'error.BACKUP_NOT_FOUND': 'That backup no longer exists.',
  'error.GIT_UNAVAILABLE': 'Git is not installed, so the git download method cannot run.',
  'error.GITHUB_TOKEN_REQUIRED': 'This repository needs a GitHub token. Add one in Settings.',
  'error.NETWORK': 'Cannot reach the market service. Is the MiniApp backend running?',
  'error.DOWNLOAD_FAILED': 'The download failed before the plugin could be unpacked.',
  'error.INVALID_MANIFEST': 'The plugin manifest is not valid, so it was not installed.',
  'error.PERMISSION_DENIED': 'The Host denied that action.',
  'error.BUSY': 'Another operation is already running. Wait for it to finish.',
  'error.MUTATION_BUSY': 'Another install, uninstall or rollback operation is already running.',
  'error.CONFIRMATION_REQUIRED': 'Explicit confirmation is required before continuing.',
  'error.INVALID_ARGUMENTS': 'One or more request parameters are invalid.',
  'error.INVALID_PLUGIN_ID': 'Invalid plugin identifier.',
  'error.INSTALL_FAILED': 'Could not complete the plugin installation.',
  'error.REQUEST_CANCELLED': 'The request was cancelled.',
  'error.CATALOG_UNAVAILABLE': 'The catalog service is temporarily unavailable.',
  'error.UNKNOWN': 'Unexpected error.',
  'error.http': 'Request failed ({status}).',
};

const zhHans = {
  // ---- shell ----
  'app.title': 'MiniApp 市场',
  'app.subtitle': '安装、审查并回滚社区 MiniApp',

  'search.placeholder': '搜索 MiniApp、作者、分类…',
  'search.ariaLabel': '搜索 MiniApp',
  'search.clear': '清空搜索',

  'btn.sync': '拉取最新源',
  'btn.syncTitle': '从 MiniMax-AI/MiniMax-Code-MiniApps 实时拉取最新插件源',
  'btn.popout': '在窗口中打开',
  'btn.popoutTitle': '把这个市场弹出为独立窗口',
  'btn.popoutBack': '收回面板内',
  'btn.settings': '设置',
  'btn.settingsTitle': '市场设置',
  'btn.language': '切换语言',
  'btn.languageTitle': '在中文与英文之间切换',
  'btn.theme': '切换主题',
  'btn.themeTitle': '在浅色与深色之间切换',
  'btn.openPlugins': '打开轻应用页面',
  'btn.dismiss': '忽略',
  'btn.close': '关闭',
  'btn.cancel': '取消',
  'btn.save': '保存',
  'btn.saving': '保存中…',
  'btn.working': '处理中…',
  'btn.retry': '重试',
  'btn.refresh': '刷新',
  'btn.reload': '重新加载',

  'tabs.ariaLabel': '市场分区',

  // ---- change notice banner ----
  'banner.title': '轻应用已更新',
  'banner.body':
    '安装、更新、卸载或回滚已立即生效，无需重启 MiniMax Code。请前往「轻应用」页面查看和使用（若该轻应用正在运行，重新打开即可加载新版本）。',
  'banner.pending': '{count} 项变更',
  'banner.pendingPlural': '{count} 项变更',
  'banner.dismissed': '本次变更期间不再提示',
  'banner.noHostNav': '请点击 MiniMax Code 左侧「轻应用」页面查看变更',
  'banner.openFailed': '打开轻应用页面失败',

  // ---- tabs ----
  'tab.discover': '发现',
  'tab.installed': '已安装',
  'tab.updates': '可更新',
  'tab.backups': '备份',

  // ---- filters ----
  'filter.category': '分类',
  'filter.permissions': '权限',
  'filter.category.all': '全部',
  'filter.perm.all': '全部',
  'filter.perm.zero': '零权限',
  'filter.perm.has': '有权限',
  'filter.reset': '重置筛选',

  'category.office': '办公',
  'category.studio': '工作室',
  'category.design-sites': '设计与站点',
  'category.code': '代码',
  'category.business': '商业',
  'category.sales': '销售',
  'category.productivity': '效率',
  'category.science-healthcare': '科学与医疗',
  'category.education': '教育',
  'category.other': '其他',

  // ---- statuses ----
  'status.installed': '已安装',
  'status.update_available': '可更新',
  'status.self': '自身',
  'status.local_only': '本地',
  'status.not_installed': '未安装',

  // ---- cards ----
  'card.zeroPermissions': '零权限',
  'card.permissionCount': '{count} 项权限',
  'card.permissionCountPlural': '{count} 项权限',
  'card.viewInstall': '查看并安装',
  'card.update': '更新',
  'card.details': '详情',
  'card.noDescription': '暂无简介。',
  'card.by': '作者 {author}',

  // ---- empty states ----
  'empty.discover.title': '没有匹配的 MiniApp',
  'empty.discover.body': '换个关键词，或放宽分类与权限筛选。',
  'empty.discover.cta': '重置筛选',
  'empty.installed.title': '还没有安装任何插件',
  'empty.installed.body': '去「发现」里挑一个安装，之后会在这里显示版本和快捷操作。',
  'empty.installed.cta': '去发现页看看',
  'empty.updates.title': '全部都是最新的',
  'empty.updates.body': '当前目录里没有比本地更新的版本。',
  'empty.filtered.title': '没有结果',
  'empty.filtered.body': '当前筛选把内容都过滤掉了，重置后可看到完整列表。',
  'empty.error.title': '目录加载失败',
  'empty.error.body': '市场服务没有响应。请确认 MiniApp 后端正在运行，然后重试。',

  // ---- drawer ----
  'drawer.ariaLabel': 'MiniApp 详情',
  'drawer.by': '作者 {author}',
  'drawer.unknownAuthor': '未知作者',
  'drawer.auditTitle': '权限与能力',
  'drawer.auditHint': '这个 MiniApp 向宿主申请的权限。安装前请先核对——运行时会立即生效。',
  'drawer.auditLoading': '正在读取清单…',
  'drawer.permNone': '未申请任何额外的宿主权限',
  'drawer.permNoneHint': '它不会访问你的会话、工具或设备。',
  'drawer.permCount': '共 {count} 项',
  'drawer.capTitle': '内置能力',
  'drawer.capNone': '没有内置 Skill、MCP 服务、智能体、钩子或应用。',
  'drawer.cap.skills': 'Skill',
  'drawer.cap.mcpServers': 'MCP 服务',
  'drawer.cap.agents': '智能体',
  'drawer.cap.hooks': '钩子',
  'drawer.cap.hostBindings': '宿主绑定',
  'drawer.cap.apps': '应用',
  'drawer.metaTitle': '详细信息',
  'drawer.meta.pluginId': '插件 ID',
  'drawer.meta.repoPath': '仓库路径',
  'drawer.meta.installedVersion': '已安装版本',
  'drawer.meta.latestVersion': '目录版本',
  'drawer.meta.minHost': '最低宿主版本',
  'drawer.meta.category': '分类',
  'drawer.meta.author': '作者',
  'drawer.meta.installedPath': '安装位置',
  'drawer.meta.source': '来源',
  'drawer.meta.sourceLocal': '本地文件夹',
  'drawer.meta.sourceRegistry': '插件源',
  'drawer.meta.backups': '备份',
  'drawer.readmeTitle': '说明文档',
  'drawer.readmeZh': '中文 README',
  'drawer.readmeEn': 'English README',
  'drawer.readmeEmpty': '这个插件没有附带 README。',
  'drawer.readmeMissingEn': '此插件没有英文 README。',
  'drawer.readmeMissingZh': '此插件没有中文 README。',
  'drawer.dataAccess': '数据与访问',
  'drawer.testedEnv': '测试环境',
  'drawer.localBadge': '本地已安装',
  'drawer.detailError': '完整详情加载失败',
  'drawer.detailErrorBody': '当前只显示目录信息，详情接口没有响应。',
  'drawer.backupsLink': '查看 {count} 个备份',
  'drawer.backupsLinkPlural': '查看 {count} 个备份',
  'drawer.selfNote': '这就是你正在使用的市场本身，无法卸载自己。',

  // ---- actions ----
  'action.install': '安装 MiniApp',
  'action.update': '更新到 v{version}',
  'action.updateShort': '更新',
  'action.reinstall': '重新安装',
  'action.uninstall': '卸载',
  'action.details': '详情',
  'action.protected': '受保护（市场正在运行）',
  'action.restore': '恢复（回滚）',
  'action.delete': '删除',
  'action.openFolder': '复制路径',
  'action.viewBackups': '备份',
  'action.copied': '路径已复制',

  // ---- confirms ----
  'confirm.install.title': '安装 {name}？',
  'confirm.install.sub': '将下载 v{version} 并解压到插件目录。',
  'confirm.update.title': '把 {name} 更新到 v{version}？',
  'confirm.update.sub': '先备份 v{from}，再安装 v{version}。',
  'confirm.reinstall.title': '重新安装 {name}？',
  'confirm.reinstall.sub': '先备份当前副本，再重新写入 v{version}。',
  'confirm.uninstall.title': '卸载 {name}？',
  'confirm.uninstall.sub': '插件文件夹会被移除，但会保留一份备份，之后可以回滚。',
  'confirm.rollback.title': '把 {name} 恢复到 v{version}？',
  'confirm.rollback.sub': '先备份磁盘上的当前版本，再恢复备份 {backupId}。',
  'confirm.deleteBackup.title': '删除这个备份？',
  'confirm.deleteBackup.sub': '{name} v{version} —— 备份将从磁盘永久删除。',
  'confirm.targetPath': '目标路径',
  'confirm.pluginId': '插件 ID',
  'confirm.permissions': '权限',
  'confirm.minHost': '最低宿主版本',
  'confirm.version': '版本',
  'confirm.backupId': '备份 ID',
  'confirm.backupNote': '替换前会自动创建一份当前版本的安全备份。',
  'confirm.installOk': '安装',
  'confirm.updateOk': '更新',
  'confirm.reinstallOk': '重新安装',
  'confirm.uninstallOk': '卸载',
  'confirm.rollbackOk': '恢复',
  'confirm.deleteOk': '删除',
  'confirm.selfBlocked': '这是正在运行的市场插件，无法移除。',

  // ---- toasts ----
  'toast.installed': '{name} v{version} 已安装',
  'toast.updated': '{name} 已更新到 v{version}',
  'toast.reinstalled': '{name} v{version} 已重新安装',
  'toast.uninstalled': '{name} 已卸载',
  'toast.rolledBack': '{name} 已恢复到 v{version}',
  'toast.backupDeleted': '备份已删除',
  'toast.settingsSaved': '设置已保存',
  'toast.cacheCleared': '目录与图标缓存已清空',
  'toast.synced': '目录已同步',
  'toast.busy': '还有操作正在进行',
  'toast.loadedFromCache': '插件源不可达，正在显示缓存目录',
  'toast.backupSafety': '已创建安全备份 {id}',
  'toast.tokenCleared': '已清除保存的 GitHub Token',
  'toast.nothingToDo': '没有可执行的操作',

  // ---- settings ----
  'settings.title': '设置',
  'settings.sub': '插件放在哪里、怎么下载、保留多少份备份。',
  'settings.envTitle': '运行环境',
  'settings.pluginsDir': '插件目录',
  'settings.pluginsDirSource': '识别方式',
  'settings.sourceCustom': '自定义设置',
  'settings.sourcePluginRoot': '插件根目录',
  'settings.sourceDataDirAncestor': '数据目录',
  'settings.sourceDefault': '默认位置',
  'settings.gitAvailable': 'git {version}',
  'settings.gitMissing': '未找到 git',
  'settings.gitHintOn': '可以使用 git 克隆方式下载与更新。',
  'settings.gitHintOff': '未安装 git，将自动回退到 HTTP API 方式下载。',
  'settings.downloadTitle': '下载与来源',
  'settings.customDir': '自定义插件目录',
  'settings.customDirHint': '留空则使用上方自动识别的目录。',
  'settings.downloadMethod': '下载方式',
  'settings.method.auto': '自动（有 git 时用 git）',
  'settings.method.git': 'Git 克隆',
  'settings.method.api': 'HTTP API',
  'settings.rawBaseUrl': 'Raw 基础地址',
  'settings.rawBaseUrlHint': '用于拉取 README、清单和图标。',
  'settings.gitCloneUrl': 'Git 克隆地址',
  'settings.gitCloneUrlHint': '选择 git 方式时克隆的仓库地址。',
  'settings.apiBaseUrl': 'API 基础地址',
  'settings.apiBaseUrlHint': 'HTTP API 方式的压缩包下载地址。',
  'settings.maxBackups': '每个插件最多保留备份',
  'settings.maxBackupsHint': '1 到 20 之间，超出后先清理最旧的备份。',
  'settings.tokenTitle': 'GitHub Token',
  'settings.token': 'Token',
  'settings.tokenPlaceholder': 'ghp_…（仅写入，不会回显）',
  'settings.tokenSaved': '本机已保存 Token。',
  'settings.tokenNone': '未保存 Token —— 使用公开速率限制。',
  'settings.tokenClear': '清除已保存的 Token',
  'settings.tokenClearQueued': '保存后将清除 Token',
  'settings.tokenKeep': '留空则保留已保存的 Token',
  'settings.cacheTitle': '缓存',
  'settings.cacheHint': '下次同步会重新拉取目录元数据与插件图标。',
  'settings.clearCache': '清除目录与图标缓存',
  'settings.cacheClearedInline': '缓存已清空',
  'settings.invalidNumber': '请输入 1 到 20 之间的数字',
  'settings.invalidUrl': '请输入有效的 http(s) 地址',

  // ---- backups ----
  'backups.title': '备份',
  'backups.sub': '每次安装、更新、卸载和回滚都会留一份可恢复的副本。',
  'backups.empty': '还没有备份',
  'backups.emptyBody': '更新、卸载或回滚插件之后，备份会出现在这里。',
  'backups.col.plugin': '插件',
  'backups.col.version': '版本',
  'backups.col.reason': '原因',
  'backups.col.created': '创建时间',
  'backups.col.files': '文件数',
  'backups.col.actions': '操作',
  'backups.reason.update': '更新前',
  'backups.reason.uninstall': '卸载前',
  'backups.reason.rollback': '回滚前',
  'backups.reason.reinstall': '重装前',
  'backups.reason.install': '安装前',
  'backups.reason.manual': '手动',
  'backups.reason.unknown': '快照',
  'backups.count': '{count} 份备份',
  'backups.countPlural': '{count} 份备份',
  'backups.totalSize': '{files} 个文件',
  'backups.loading': '正在加载备份…',

  // ---- footer ----
  'footer.never': '尚未同步',
  'footer.lastSync': '上次同步 {time}',
  'footer.syncing': '同步中…',
  'footer.cacheHit': '来自缓存',
  'footer.live': '实时',
  'footer.stats': '{total} 个 MiniApp · 已装 {installed} · 可更新 {updates}',
  'footer.loadFailed': '目录不可用',
  'footer.ready': '就绪',

  // ---- permission labels & risk ----
  'perm.risk.high': '高',
  'perm.risk.medium': '中',
  'perm.risk.low': '低',
  'perm.agentRun.label': '智能体权限',
  'perm.agentRun.desc': '可以启动智能体任务，读写本机文件并执行 shell 命令。',
  'perm.sessionRead.label': '会话读取',
  'perm.sessionRead.desc': '可以列出并读取你的对话内容。',
  'perm.toolCall.label': '工具调用',
  'perm.toolCall.desc': '可以申请并调用宿主工具，可能触达文件、网络或其他应用。',
  'perm.mic.label': '麦克风',
  'perm.mic.desc': '在打开时可以采集麦克风音频。',
  'perm.camera.label': '摄像头',
  'perm.camera.desc': '在打开时可以拍摄照片或视频。',
  'perm.notifications.label': '通知',
  'perm.notifications.desc': '可以发送桌面通知，即使你不在这个页面。',
  'perm.navRead.label': '界面状态',
  'perm.navRead.desc': '可以知道你当前在宿主的主页、对话还是插件页。',
  'perm.connector.label': '{provider} 连接器',
  'perm.connector.desc': '可以读取并操作本宿主上已连接的 {provider} 账号。',
  'perm.deviceGeneric.label': '设备权限',
  'perm.deviceGeneric.desc': '可以使用该 MiniApp 声明的一项设备能力。',
  'perm.generic.label': '宿主权限',
  'perm.generic.desc': '由插件声明。授予前请先阅读 README。',

  // ---- errors ----
  'error.title': '出错了',
  'error.PLUGIN_IN_USE': '插件正在使用中。请先关闭它的窗口或任务，然后重试。',
  'error.GITHUB_RATE_LIMITED': 'GitHub 触发速率限制。可在设置里填写 Token，或稍后重试。',
  'error.VALIDATION_FAILED': '插件校验未通过，没有写入任何文件。',
  'error.SELF_PROTECTED': '这是正在运行的市场插件，无法卸载。',
  'error.HOST_UNSUPPORTED': '仅支持在 Windows 上的 MiniMax Code 3.1.26 及以上版本中安装、更新、卸载或回滚插件。',
  'error.NOT_FOUND': '未找到。插件或备份可能已被移动。',
  'error.PLUGIN_NOT_FOUND': '目录和磁盘上都没有这个插件。',
  'error.BACKUP_NOT_FOUND': '这个备份已不存在。',
  'error.GIT_UNAVAILABLE': '没有安装 git，无法使用 git 下载方式。',
  'error.GITHUB_TOKEN_REQUIRED': '该仓库需要 GitHub Token，请先在设置里填写。',
  'error.NETWORK': '无法连接市场服务，请确认 MiniApp 后端正在运行。',
  'error.DOWNLOAD_FAILED': '下载失败，插件没有解压。',
  'error.INVALID_MANIFEST': '插件清单不合法，未执行安装。',
  'error.PERMISSION_DENIED': '宿主拒绝了这个操作。',
  'error.BUSY': '已有操作在进行中，请等它结束。',
  'error.MUTATION_BUSY': '已有安装、卸载或回滚操作正在进行，请稍候。',
  'error.CONFIRMATION_REQUIRED': '继续之前需要你的明确确认。',
  'error.INVALID_ARGUMENTS': '请求参数不合法。',
  'error.INVALID_PLUGIN_ID': '插件 ID 不合法。',
  'error.INSTALL_FAILED': '插件安装未能完成。',
  'error.REQUEST_CANCELLED': '请求已取消。',
  'error.CATALOG_UNAVAILABLE': '插件目录服务暂不可用。',
  'error.UNKNOWN': '未知错误。',
  'error.http': '请求失败（{status}）。',
};

export const DICT = { en, 'zh-Hans': zhHans };

/** Build a translator bound to one language, with English as the fallback. */
export function createTranslator(initialLanguage) {
  let language = normalizeLanguage(initialLanguage);

  function has(key) {
    return Boolean(DICT[language] && Object.prototype.hasOwnProperty.call(DICT[language], key));
  }

  function t(key, params) {
    const table = DICT[language] || DICT.en;
    let value = table[key];
    if (value === undefined) value = DICT.en[key];
    if (value === undefined) return String(key);
    return formatMessage(value, params);
  }

  function setLanguage(next) {
    language = normalizeLanguage(next);
  }

  function getLanguage() {
    return language;
  }

  return { t, has, setLanguage, getLanguage };
}

/**
 * Helpful while editing copy: lists keys that exist in only one dictionary.
 * `app.js` does not depend on it, so it stays a cheap diagnostic.
 */
export function dictionaryKeyDiff() {
  const enKeys = Object.keys(en).sort();
  const zhKeys = Object.keys(zhHans).sort();
  const missingInZh = enKeys.filter((key) => !(key in zhHans));
  const missingInEn = zhKeys.filter((key) => !(key in en));
  return { missingInZh, missingInEn };
}
