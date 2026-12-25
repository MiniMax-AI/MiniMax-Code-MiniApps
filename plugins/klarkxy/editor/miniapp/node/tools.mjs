export const TOOLS = [
  {
    name: 'doc_status',
    description: '查看当前打开的文稿：路径、rev、光标块、块大纲（短 ID 与前 50 字）以及工作区里的 .md 文件。没有注入 <editor-live-context> 时先调它。',
    inputSchema: {
      type: 'object',
      properties: { workspaceDir: { type: 'string', description: '当前项目目录，用于列出 .md 文件' } },
      additionalProperties: false,
    },
  },
  {
    name: 'doc_open',
    description: '在侧边栏打开或新建一篇 .md。相对路径基于 workspaceDir 解析。编辑器页面未打开时返回 EDITOR_CLOSED。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '绝对路径，或相对 workspaceDir 的路径' },
        workspaceDir: { type: 'string' },
        createIfMissing: { type: 'boolean' },
        initialMarkdown: { type: 'string' },
        title: { type: 'string' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'doc_read',
    description: '按短 ID 读取块的完整 Markdown。不传 blockIds 时读取光标块前后各 radius 块。返回 baseVersion，写工具可直接用它做 baseRev。',
    inputSchema: {
      type: 'object',
      properties: {
        docId: { type: 'string', description: '目标文档 ID（多工作区时用于精确路由）' },
        workspaceDir: { type: 'string', description: '目标工作区目录（多工作区时用于路由）' },
        blockIds: { type: 'array', items: { type: 'string' } },
        aroundBlockId: { type: 'string' },
        radius: { type: 'integer', minimum: 0, maximum: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'doc_insert',
    description: '续写或插段。默认插在光标块之后；position 为 end 时追加到文末。超过 300 字时分成多次调用，每次 1 到 2 个自然段。',
    inputSchema: {
      type: 'object',
      properties: {
        docId: { type: 'string', description: '目标文档 ID（多工作区时用于精确路由）' },
        workspaceDir: { type: 'string', description: '目标工作区目录（多工作区时用于路由）' },
        markdown: { type: 'string' },
        targetBlockId: { type: 'string' },
        baseRev: { type: 'integer', minimum: 1 },
        position: { type: 'string', enum: ['after', 'before', 'end'] },
      },
      required: ['markdown'],
      additionalProperties: false,
    },
  },
  {
    name: 'doc_replace',
    description: '整块重写、润色或删除。markdown 传空字符串即删除该块；多段 Markdown 会原地分裂成多个块。用户改过该块时返回 BLOCK_MODIFIED_BY_USER。',
    inputSchema: {
      type: 'object',
      properties: {
        docId: { type: 'string', description: '目标文档 ID（多工作区时用于精确路由）' },
        workspaceDir: { type: 'string', description: '目标工作区目录（多工作区时用于路由）' },
        blockId: { type: 'string' },
        markdown: { type: 'string' },
        baseRev: { type: 'integer' },
        summary: { type: 'string' },
      },
      required: ['blockId', 'markdown'],
      additionalProperties: false,
    },
  },
  {
    name: 'doc_edit_text',
    description: '错别字、标点与局部换词。每项 oldText 必须在目标块内唯一出现，否则返回 BLOCK_MODIFIED_BY_USER 与当前文本。',
    inputSchema: {
      type: 'object',
      properties: {
        docId: { type: 'string', description: '目标文档 ID（多工作区时用于精确路由）' },
        workspaceDir: { type: 'string', description: '目标工作区目录（多工作区时用于路由）' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: { blockId: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' } },
            required: ['blockId', 'oldText', 'newText'],
            additionalProperties: false,
          },
        },
        baseRev: { type: 'integer' },
        summary: { type: 'string' },
      },
      required: ['edits'],
      additionalProperties: false,
    },
  },
  {
    name: 'doc_undo',
    description: '撤回一次 AI 补丁。不传 patchId 时撤回最近一次已应用的补丁，只还原该补丁涉及的块。',
    inputSchema: {
      type: 'object',
      properties: {
        docId: { type: 'string', description: '目标文档 ID（多工作区时用于精确路由）' },
        workspaceDir: { type: 'string', description: '目标工作区目录（多工作区时用于路由）' },
        patchId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'doc_find',
    description: '在工作区里找 .md 文件：先按相对路径匹配，再按文件内容匹配。返回可用 doc_open 直接打开的绝对路径与相对路径。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '文件名片段或正文片段' },
        workspaceDir: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
];

