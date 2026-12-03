// Constants shared by every rule. Values mirror the MiniMax Code package reader.

// The latest MiniMax Code release verified against the production CDN. Features that ship first in
// an upcoming release use NEXT_RELEASE so a late renumbering is a one-line change.
const NEXT_RELEASE = '3.1.21';

export const HOST_VERSION = NEXT_RELEASE;

// The release that introduced the grouped `permissions` manifest field, `window.miniapp`,
// `session.*`, `agent.list`, `host.composer.append`, `context.connector`, `{ code, message }` page
// errors, and `PERMISSION_DENIED`.
export const MINIAPP_API_VERSION = '3.1.20';

// A feature's minimum is the first version with released installers for both macOS and Windows.
// Clients older than it reject the whole package when it declares the feature. 3.1.5 shipped no
// installers and 3.1.8 shipped none for Windows, so neither is a minimum; preview builds and bare
// tags never count. Keys are the names diagnostics and docs use for each feature.
export const FEATURE_MIN_HOST_VERSION = Object.freeze({
  agents: '3.1.2',
  agentAccess: '3.1.2',
  'agentAccess.session.read': '3.1.6',
  agentConcurrency: '3.1.2',
  deviceAccess: '3.1.6',
  'deviceAccess.camera': '3.1.9',
  'deviceAccess.notifications': '3.1.9',
  engines: '3.1.6',
  fileHandlers: '3.1.18',
  hostAccess: '3.1.11',
  permissions: MINIAPP_API_VERSION,
  'surface.widget': '3.1.15',
  'surface.window': '3.1.2',
  toolAccess: '3.1.6',
});

// From this version the Host denies Mini App pages every browser permission the manifest does
// not grant (microphone, camera, notifications included); earlier clients granted them silently.
export const BROWSER_PERMISSION_GATE_VERSION = '3.1.6';

export const MANIFEST_FIELDS = new Set([
  '$schema',
  'schemaVersion',
  'name',
  'displayName',
  'version',
  'description',
  'author',
  'icon',
  'darkIcon',
  'category',
  'exampleQueries',
  'apps',
  'mcpServers',
  'skills',
  'hooks',
  'hostBindings',
  'agents',
]);

export const PLUGIN_NAME = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u;
export const PLUGIN_NAME_MAX_LENGTH = 80;
export const VERSION_MAX_LENGTH = 128;
export const REFERENCE_MAX_LENGTH = 512;

export const SEMVER =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;

export const ICON_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:png|jpe?g|webp)$/u;
export const APP_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.app\.json$/u;
export const APP_FIELDS = new Set(['$schema', 'schemaVersion', 'provider']);
export const MCP_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.mcp\.json$/u;
export const SKILL_PATH = /^skills\/[A-Za-z0-9._-]+\/SKILL\.md$/u;
export const HOOK_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.json$/u;
export const HOST_BINDING_PATH = /^bindings\/[A-Za-z0-9._-]+\.binding\.json$/u;
export const AGENT_PATH = /^agents\/[a-z][a-z0-9_-]*\.md$/u;

export const CATEGORIES = [
  'Office',
  'Studio',
  'Design & Sites',
  'Code',
  'Business',
  'Sales',
  'Productivity',
  'Science & Healthcare',
  'Education',
  'Other',
];

export const MCODE_EXPECTED = Object.freeze({
  schemaVersion: 2,
  miniApp: './miniapp/miniapp.json',
});

export const MINIAPP_FIELDS = new Set([
  'schemaVersion',
  'artifacts',
  'runtime',
  'surface',
  'mcpEndpoints',
  'permissions',
  'hostConnectorAccess',
  'agentAccess',
  'agentConcurrency',
  'engines',
  'toolAccess',
  'deviceAccess',
  'hostAccess',
  'fileHandlers',
]);
export const ARTIFACT_FIELDS = new Set(['client', 'node']);
export const RUNTIME_FIELDS = new Set(['kind', 'entry', 'lifecycle']);
export const SURFACE_FIELDS = new Set(['path', 'window', 'widget']);
export const SURFACE_WIDGET_FIELDS = new Set(['kind', 'size']);
export const SURFACE_WIDGET_KINDS = new Set(['display', 'interactive']);
export const SURFACE_WIDGET_SIZES = new Set(['small', 'medium']);
export const SURFACE_WINDOW_DIMENSION_FIELDS = ['width', 'height', 'minWidth', 'minHeight'];
export const SURFACE_WINDOW_BOOLEAN_FIELDS = ['resizable', 'frame', 'transparent', 'alwaysOnTop', 'skipTaskbar', 'clickThrough'];
export const SURFACE_WINDOW_DIMENSION_MIN = 200;
export const SURFACE_WINDOW_DIMENSION_MAX = 10_000;
export const LEGACY_ACCESS_FIELDS = ['agentAccess', 'toolAccess', 'deviceAccess', 'hostAccess', 'hostConnectorAccess'];
export const PERMISSION_DOMAINS = ['agent', 'session', 'tool', 'device', 'host', 'connector'];
export const AGENT_PERMISSION_ITEMS = new Set(['run']);
export const SESSION_PERMISSION_ITEMS = new Set(['read']);
export const AGENT_ACCESS_CAPABILITIES = new Set(['session.run', 'session.read']);
export const AGENT_CONCURRENCY_MAX = 32;
export const TOOL_ACCESS_CAPABILITIES = new Set(['call']);
// Items added after the first release of deviceAccess get their own FEATURE_MIN_HOST_VERSION key.
export const DEVICE_ACCESS_ITEMS = new Set(['microphone', 'camera', 'notifications']);
export const HOST_ACCESS_CAPABILITIES = new Set(['navigation.read']);
export const ENGINES_FIELDS = new Set(['mcode']);
export const ENGINES_REQUIREMENT = /^>=\s*(\d+)\.(\d+)\.(\d+)$/u;
// The Host answers requests under this prefix itself; plugin routes there never work.
export const RESERVED_ROUTE_PREFIX = '/__mavis';
export const MCP_ENDPOINT_FIELDS = new Set(['server', 'path']);
export const FILE_HANDLER_FIELDS = new Set(['id', 'path', 'extensions']);
export const FILE_HANDLER_ID = /^[a-z0-9-]{1,32}$/u;
export const FILE_EXTENSION = /^\.[a-z0-9]{1,16}$/u;
export const FILE_HANDLERS_MAX = 256;
export const FILE_HANDLER_EXTENSIONS_MAX = 256;
export const FILE_HANDLER_TOTAL_EXTENSIONS_MAX = 512;
export const FILE_HANDLER_PATH_MAX_LENGTH = 4096;
export const HOST_CONNECTOR_ACCESS_FIELDS = new Set(['providers']);
export const MCP_SERVER_NAME = /^[a-zA-Z0-9_-]{1,128}$/u;
export const CONNECTOR_PROVIDER = /^[a-z0-9_-]{1,64}$/u;
export const PAYLOAD_DIRECTORY = 'miniapp';
export const ENTRY_EXTENSION = /\.(?:[cm]?js)$/u;
export const EXCLUDED_DIRECTORY = 'node_modules';

export const PORTABLE_SEGMENT = /^[A-Za-z0-9._-]+$/u;
export const WINDOWS_RESERVED = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_v, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_v, i) => `lpt${i + 1}`),
]);

export const LIMITS = Object.freeze({
  maxFiles: 1024,
  maxFileBytes: 16 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  maxPathBytes: 512,
  maxSegmentBytes: 128,
  maxPathSegments: 16,
});

export const REQUIRED_FILES = [
  '.minimax-plugin/plugin.json',
  'package.json',
  'miniapp/miniapp.json',
  'README.md',
  'LICENSE',
];

export const README_HEADINGS = ['## Tested environment', '## Data & access'];

export const STDOUT_CALL = /\b(?:console\.(?:log|info|debug|dir|table)|process\.stdout\.write)\s*\(/u;
export const START_EXPORT =
  /^\s*export\s+(?:async\s+function\s+start\b|function\s+start\b|const\s+start\b|let\s+start\b|\{[^}]*\bstart\b[^}]*\})/mu;
// The Host's loopback guard patches node:http only; servers from these modules never pass readiness.
const UNGUARDED_MODULE = String.raw`['"](?:node:)?(?:https|http2|net|tls)['"]`;
export const UNGUARDED_SERVER = new RegExp(
  [
    String.raw`\b(?:https|http2|net|tls)\s*\.\s*create(?:Secure)?Server\s*\(`,
    String.raw`\bimport\s*\{[^}]*\bcreate(?:Secure)?Server\b[^}]*\}\s*from\s*${UNGUARDED_MODULE}`,
    String.raw`\{[^}]*\bcreate(?:Secure)?Server\b[^}]*\}\s*=\s*require\(\s*${UNGUARDED_MODULE}\s*\)`,
  ].join('|'),
  'u',
);
export const RESERVED_ROUTE_LITERAL = /\/__mavis(?:\/|['"`])/u;
