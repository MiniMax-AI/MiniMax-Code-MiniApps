/**
 * Agent-facing Mini App runtime authoring declarations.
 *
 * Copy this file into a generated plugin for type checking. It contains no Host implementation;
 * the Host injects runtime values through start(context).
 * Keep the .ts filename: Electron packaging excludes .d.ts files from dependency assets.
 */
export type JsonPrimitive = null | boolean | number | string;
export type JsonValue = JsonPrimitive | JsonObject | readonly JsonValue[];
export type JsonObject = { readonly [key: string]: JsonValue };

declare const HOST_CONNECTOR_TOOL_REF: unique symbol;
export type HostConnectorToolRef = string & {
  readonly [HOST_CONNECTOR_TOOL_REF]: 'HostConnectorToolRef';
};

export interface HostConnectorTool {
  readonly toolRef: HostConnectorToolRef;
  readonly provider: string;
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: JsonValue;
  readonly outputSchema?: JsonValue;
}

export interface HostConnectorListResult {
  readonly tools: readonly HostConnectorTool[];
  readonly partial: boolean;
}

export interface HostConnectorCallOptions {
  readonly signal?: AbortSignal;
}

export interface HostConnectorCallResult {
  readonly invocationId: string;
  /**
   * Raw provider result; it is not normalized by the Host and may be an object, array, or primitive.
   * A single text-block array is one provider shape, not a global Host transport contract.
   * Decode only a probe-observed envelope; preserve every other value, including direct strings.
   */
  readonly value: JsonValue;
}

export interface HostConnectorClient {
  /** Candidate-safe inventory only; available before and after activation. */
  list(options?: HostConnectorCallOptions): Promise<HostConnectorListResult>;
  /** Activation-only business dispatch; call from request handling, never start(context). */
  call(
    toolRef: HostConnectorToolRef,
    arguments_: JsonObject,
    options?: HostConnectorCallOptions,
  ): Promise<HostConnectorCallResult>;
}

export type HostConnectorErrorDisposition =
  | 'not_dispatched'
  | 'provider_reported'
  | 'unknown_after_dispatch';

export type HostConnectorErrorCode =
  | 'TOOL_REF_STALE'
  | 'SERVICE_RESTARTED'
  | 'REQUEST_CANCELLED'
  | 'CONNECTOR_TIMEOUT'
  | 'INVALID_ARGUMENTS'
  | 'CONNECTOR_PROVIDER_ERROR'
  | 'CONNECTOR_UNAVAILABLE'
  /** The manifest did not declare the required grant; not dispatched. */
  | 'NOT_PERMITTED'
  /** The user denied this provider for the Mini App; not dispatched. */
  | 'PERMISSION_DENIED'
  /** The user has not chosen yet and cannot be asked now; not dispatched. */
  | 'APPROVAL_REQUIRED'
  | 'CONNECTOR_OUTCOME_UNKNOWN';

export interface HostConnectorError extends Error {
  readonly code: HostConnectorErrorCode;
  readonly disposition: HostConnectorErrorDisposition;
  readonly retryable: boolean;
  readonly invocationId?: string;
  readonly diagnostic?: {
    readonly issues: readonly {
      readonly path: string;
      readonly constraint: string;
      readonly limit?: number;
    }[];
  };
}

/** What a call would meet now under this Mini App's grants and the user's global permission rules; informational only. */
export type MiniAppToolPermission = 'allow' | 'ask' | 'deny';

/**
 * `name` is the runtime name an Agent sees (`mcp__<server>__<tool>`, `connector__<provider>__<tool>`).
 * Take it from `list()`; do not build it.
 */
export type MiniAppTool =
  | {
      readonly name: string;
      readonly kind: 'connector';
      readonly provider: string;
      readonly tool: string;
      readonly description?: string;
      readonly inputSchema: JsonValue;
      readonly permission: MiniAppToolPermission;
    }
  | {
      readonly name: string;
      readonly kind: 'mcp';
      /** Any installed MCP server: a Plugin's, the user's `mcp.json`, or a Host built-in one. */
      readonly server: string;
      readonly tool: string;
      readonly description?: string;
      readonly inputSchema: JsonValue;
      readonly permission: MiniAppToolPermission;
    };

export interface MiniAppToolListResult {
  readonly tools: readonly MiniAppTool[];
  /** A source could not be listed; the listed tools are still callable. */
  readonly partial: boolean;
}

export type MiniAppToolCallResult =
  | {
      readonly invocationId: string;
      readonly kind: 'connector';
      /** Raw provider result, as in `HostConnectorCallResult.value`. */
      readonly value: JsonValue;
    }
  | {
      readonly invocationId: string;
      readonly kind: 'mcp';
      /** The MCP tool reported its own failure; `content` keeps its error text. */
      readonly isError: boolean;
      /** MCP content blocks such as `{ type: 'text', text }`, passed through as JSON. */
      readonly content: readonly JsonValue[];
      readonly structuredContent?: JsonObject;
    };

/**
 * Errors follow the `HostConnectorError` structure. Connector tools retain their original codes.
 * The code names the cause. Only `disposition` indicates whether the tool may have run.
 * `TOOL_TIMEOUT` and `REQUEST_CANCELLED` can be either `not_dispatched` or `unknown_after_dispatch`.
 */
export type MiniAppToolErrorCode =
  | HostConnectorErrorCode
  | 'INVALID_ARGUMENTS'
  | 'TOOL_APPROVAL_REQUIRED'
  | 'TOOL_REF_STALE'
  | 'TOOL_UNAVAILABLE'
  | 'TOOL_TIMEOUT'
  | 'TOOL_RESULT_TOO_LARGE'
  | 'TOOL_OUTCOME_UNKNOWN'
  | 'MCP_SERVER_UNAVAILABLE'
  | 'REQUEST_CANCELLED'
  | 'SERVICE_RESTARTED';

/**
 * Always present. Without `permissions.tool: ["call"]` (or the older `"toolAccess": ["call"]`),
 * every method rejects `NOT_PERMITTED`. With `tool:call` switched off, `call()` rejects
 * `PERMISSION_DENIED` while `list()` and `request()` resolve with `deny` for each tool. Tools of a
 * Connector the user denied for this Mini App also reject `PERMISSION_DENIED` on `call()` and
 * resolve as `deny` in `list()` and `request()` without a prompt. Every `call` is judged by the
 * user's global rules and this Mini App's own tool grants: `deny` is `PERMISSION_DENIED`, `ask`
 * shows a Host prompt (whose "always allow" is stored for this Mini App only), and nobody to ask
 * is `TOOL_APPROVAL_REQUIRED`. `list` works before activation; call `call` only from request
 * handling after activation. Connector tools time out after 30 s and MCP tools after at most 120 s,
 * counted after any prompt. The Host never retries; reconcile an `unknown_after_dispatch` outcome
 * before repeating a write.
 */
export interface MiniAppToolClient {
  list(options?: HostConnectorCallOptions): Promise<MiniAppToolListResult>;
  call(
    name: string,
    arguments_: JsonObject,
    options?: HostConnectorCallOptions,
  ): Promise<MiniAppToolCallResult>;
  /**
   * One Host prompt for the named tools (1-10, from `list()`) still at `ask`; the user ticks which
   * to always allow for this Mini App. Resolves every name's state afterwards (for your UI only).
   * When nobody can be asked it rejects with `TOOL_APPROVAL_REQUIRED` whose error carries
   * `permissions`. With `tool:call` switched off, or for tools of a denied Connector, it answers
   * `deny` without a prompt.
   * Needs `capabilities.has('tool.request')`.
   */
  request(
    names: readonly string[],
    options?: HostConnectorCallOptions,
  ): Promise<Record<string, MiniAppToolPermission>>;
}

export interface MiniAppLogger {
  debug(message: string, fields?: JsonObject): void;
  info(message: string, fields?: JsonObject): void;
  warn(message: string, fields?: JsonObject): void;
  error(message: string, fields?: JsonObject): void;
}

/**
 * How the call's text ended: in its own turn (`finished` / `error` / `aborted`), or, only with
 * `whenBusy`, joined into the turn that was already running (`steered`; that turn's own
 * call gets the reply).
 */
export type MiniAppAgentRunStatus = 'finished' | 'error' | 'aborted' | 'steered';

/**
 * The Desktop composer's follow-up behaviours while a session runs a turn. `queue`: the text runs
 * as the next turn and the call follows it. `steer`: the running turn reads the text at its next
 * input point (the call resolves `steered`), or, if it answered first, the text runs as the next
 * turn and the call follows it.
 */
export type MiniAppAgentWhenBusy = 'queue' | 'steer';

export type MiniAppAgentQuestionMode = 'questionnaire' | 'feature-enable' | 'plan';

export interface MiniAppAgentQuestionOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export interface MiniAppAgentQuestionStep {
  readonly id: string;
  readonly header?: string;
  readonly question: string;
  readonly description?: string;
  readonly selectionMode: 'single' | 'multiple';
  readonly options: readonly MiniAppAgentQuestionOption[];
  /** Free-text "other" is always accepted; see `MiniAppAgentQuestionAnswer.otherText`. */
  readonly allowOther: true;
}

/** Same questionnaire the Host chat renders; render every step and answer each one. */
export interface MiniAppAgentQuestionnaire {
  readonly schemaVersion: 2;
  readonly id: string;
  readonly title?: string;
  readonly steps: readonly MiniAppAgentQuestionStep[];
  readonly mode?: MiniAppAgentQuestionMode;
  /** Plan review Markdown and other mode-specific data. */
  readonly modePayload?: JsonObject;
  /** Unix ms; the request is withdrawn after this. */
  readonly expiresAt?: number;
}

export interface MiniAppAgentQuestionAnswer {
  readonly stepId: string;
  readonly selectedOptionIds: readonly string[];
  readonly selectedOther: boolean;
  readonly otherText?: string;
  readonly skipped?: boolean;
}

/** A model as the Host's composer selects it; take the values from `models()`. */
export interface MiniAppAgentModelSelection {
  readonly providerId: string;
  readonly modelId: string;
  /** `''` means thinking is off; it is preserved, distinct from an absent `variant`. */
  readonly variant?: string;
  readonly thinking?: { readonly effort: string };
}

/** One model this user can use. */
export interface MiniAppAgentModelOption {
  readonly providerId: string;
  readonly modelId: string;
  readonly displayName: string;
  readonly variants?: readonly string[];
  readonly thinking?: { readonly efforts: readonly string[]; readonly default?: string };
}

export interface MiniAppAgentModels {
  readonly models: readonly MiniAppAgentModelOption[];
  /** What a Node-created session starts with. */
  readonly default: MiniAppAgentModelSelection;
}

export interface MiniAppAgentAgentOption {
  /** Canonical name; what `agent` takes. */
  readonly name: string;
  readonly displayName: string;
  /** The default agent. */
  readonly primary: boolean;
}

export interface MiniAppAgentAgents {
  readonly agents: readonly MiniAppAgentAgentOption[];
}

export interface MiniAppAgentRunResult {
  /** Pass back in `run({ sessionId })` to continue the same conversation. */
  readonly sessionId: string;
  /** Absent when no turn ran: an `answer` accepted without starting a continuation. */
  readonly turnId?: string;
  /** The model the turn was dispatched with; absent when no turn ran or the text was steered. */
  readonly model?: MiniAppAgentModelSelection;
  /** `aborted` only when the Host confirmed the abort; an unconfirmed one rejects with `AGENT_OUTCOME_UNKNOWN`. */
  readonly status: MiniAppAgentRunStatus;
  /** Final assistant reply; absent when the turn produced none or did not finish. */
  readonly text?: string;
  readonly error?: { readonly code: string; readonly message: string };
  /** Set when the turn ended waiting on a questionnaire; render `request` and continue with `agent.answer`. */
  readonly pendingQuestion?: {
    readonly requestId: string;
    readonly mode: MiniAppAgentQuestionMode;
    readonly request: MiniAppAgentQuestionnaire;
  };
}

/**
 * Progress of one run. `turnId` matches the result's, except that a `permission.requested` raised
 * by a delegated child session carries that child's own `sessionId` and `turnId`; `reply` with
 * those, and do not filter events by the root turn. Ignore unknown `type` values: new event
 * types may be added without notice.
 * - `run.queued`: the call waits at 1-based `position`, for a run slot or, with
 *   `whenBusy: 'queue'`, in the session queue (a `whenBusy` call can get both); sent before the
 *   turn starts, so it has no `turnId` and names a session only when continuing one.
 * - `message.pending` / `message.steered`: with `whenBusy: 'steer'`, the text was handed to the
 *   running turn, then read by it; `message.steered` is the call's last event.
 * - `turn.started`: the Agent began the turn; `model` is the model it was dispatched with.
 * - `text.delta`: a piece of the reply as it streams.
 * - `message.committed`: one complete assistant message (a turn can have several).
 * - `tool.started` / `tool.finished`: a tool call by name; `ok` is false when it failed.
 * - `turn.finished`: last unless the call ended `steered`; same `status`, `text`, and `error`
 *   as the run result.
 */
/**
 * Every event except `run.queued` names its session, so `reply` can be called from `onEvent` even
 * before the `run` that created the session has returned. `answer` cannot: the paused `run` still holds the
 * session's single-run slot while `question.requested` is delivered, so call `answer` only after
 * that `run` resolves (an earlier call rejects with `BUSY`). Ignore event types you do not know.
 */
export type MiniAppAgentRunEvent =
  | { readonly type: 'run.queued'; readonly sessionId?: string; readonly position: number }
  | {
      readonly type: 'message.pending' | 'message.steered';
      readonly sessionId: string;
      readonly turnId: string;
    }
  | {
      readonly type: 'turn.started';
      readonly sessionId: string;
      readonly turnId: string;
      readonly model: MiniAppAgentModelSelection;
    }
  | {
      readonly type: 'text.delta';
      readonly sessionId: string;
      readonly turnId: string;
      readonly text: string;
    }
  | {
      readonly type: 'message.committed';
      readonly sessionId: string;
      readonly turnId: string;
      readonly text: string;
    }
  | {
      readonly type: 'tool.started';
      readonly sessionId: string;
      readonly turnId: string;
      readonly name: string;
    }
  | {
      readonly type: 'tool.finished';
      readonly sessionId: string;
      readonly turnId: string;
      readonly name: string;
      readonly ok: boolean;
    }
  /** A tool call is waiting for approval; decide it with `agent.reply`. */
  | {
      readonly type: 'permission.requested';
      readonly sessionId: string;
      /** Absent when the runtime did not attribute the ask to a turn. */
      readonly turnId?: string;
      readonly requestId: string;
      readonly toolName: string;
      readonly toolInput?: string;
      readonly reason: string;
    }
  /** The turn paused on a questionnaire; continue with `agent.answer`. */
  | {
      readonly type: 'question.requested';
      readonly sessionId: string;
      readonly turnId?: string;
      readonly requestId: string;
      readonly mode: MiniAppAgentQuestionMode;
      readonly request: MiniAppAgentQuestionnaire;
    }
  | {
      readonly type: 'turn.finished';
      readonly sessionId: string;
      readonly turnId: string;
      readonly status: Exclude<MiniAppAgentRunStatus, 'steered'>;
      readonly text?: string;
      readonly error?: { readonly code: string; readonly message: string };
    };

/** `observe({ all: true })` only: the conversation's title, when it has one. */
interface MiniAppAgentObservedTitle {
  readonly title?: string;
}

type MiniAppAgentRunEventOf<T extends MiniAppAgentRunEvent['type']> = Extract<
  MiniAppAgentRunEvent,
  { readonly type: T }
>;

/**
 * What an observer receives: the run events without `run.queued` and without asks, which reach
 * only the run that owns them. `turn.started.model` is present only when the Host could read it.
 * Ignore unknown `type` values.
 */
export type MiniAppAgentObservedEvent =
  | (Omit<MiniAppAgentRunEventOf<'turn.started'>, 'model'> & {
      readonly model?: MiniAppAgentModelSelection;
    } & MiniAppAgentObservedTitle)
  | MiniAppAgentRunEventOf<'text.delta' | 'tool.started' | 'tool.finished'>
  | (MiniAppAgentRunEventOf<'message.committed'> & MiniAppAgentObservedTitle)
  | (MiniAppAgentRunEventOf<'turn.finished'> & MiniAppAgentObservedTitle);

/**
 * `{ all: true }`: `turn.started`, `message.committed` (the final reply) and `turn.finished` of
 * every user conversation, with its `title`. `{ sessionId }`: every progress event of that
 * session, turn after turn. Exactly one of the two.
 */
export type MiniAppAgentObserveTarget = { readonly sessionId: string } | { readonly all: true };

/** One of the user's conversations; `running` while a turn is in flight. */
export interface MiniAppAgentSessionSummary {
  readonly sessionId: string;
  readonly title?: string;
  /** The Agent the session runs. */
  readonly agent: string;
  readonly status: 'idle' | 'running' | 'error' | 'aborted';
  /** The conversation's project directory (absolute) as recorded; it may no longer exist. */
  readonly workspaceDir: string;
  /** True when the conversation has no project and runs in the default workspace. */
  readonly isDefaultWorkspace: boolean;
  /** Unix ms. */
  readonly createdAtMs: number;
  /** Unix ms. */
  readonly updatedAtMs: number;
}

export interface MiniAppAgentSessionDetail extends MiniAppAgentSessionSummary {
  /** The conversation's current model; absent when the Host has none recorded. */
  readonly model?: MiniAppAgentModelSelection;
  /** Only while `status` is `error` and the Host recorded a message. */
  readonly error?: { readonly message: string };
  /** Final text of the latest Agent reply, if any. */
  readonly lastAssistantText?: string;
}

export interface MiniAppAgentSessions {
  /** The 50 most recently updated user conversations (no Mini App, scheduled or sub-Agent ones). */
  readonly sessions: readonly MiniAppAgentSessionSummary[];
}

export interface MiniAppAgentRunOptions {
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: MiniAppAgentRunEvent) => void;
}

export type MiniAppAgentErrorCode =
  | 'NOT_PERMITTED'
  | 'PERMISSION_DENIED'
  | 'APPROVAL_REQUIRED'
  | 'BUSY'
  | 'SESSION_NOT_FOUND'
  | 'INVALID_ARGUMENTS'
  | 'AGENT_UNAVAILABLE'
  | 'REQUEST_CANCELLED'
  | 'AGENT_OUTCOME_UNKNOWN'
  | 'REQUEST_NOT_FOUND';

export interface MiniAppAgentError extends Error {
  readonly code: MiniAppAgentErrorCode;
  /**
   * True when nothing was started and the same call may be retried later.
   * `AGENT_OUTCOME_UNKNOWN` is never retryable: the turn may have run.
   */
  readonly retryable: boolean;
  /**
   * Set on every `BUSY`: the session is running a turn, compacting, or has messages queued ahead
   * (the text reached no turn), the wait queue is full, the per-minute start cap was hit, or
   * `observe` found 4 observers already running.
   */
  readonly reason?: 'session_busy' | 'queue_full' | 'rate_limited' | 'observer_limit';
}

/**
 * Always present. `run` / `reply` / `answer` / `models` / `list` / `create` need
 * `permissions.agent: ["run"]`. The deprecated `observe` / `sessions` / `session` are the
 * `context.session` methods and follow its rule (see agent-interaction.md).
 * A new Node session uses the primary Agent unless `agent` names one from `list()`, and works in
 * this Mini App's own Agent directory and on the runtime default model;
 * continuing a session keeps its Agent, directory and model (unless `model` switches it), including
 * one a page created using its host chat's Agent, project directory and model; a session never
 * changes its Agent. Runs one turn with that Agent's full capabilities
 * (files, shell, Skills, MCP including this Mini App's own), and resolves when the turn ends.
 *
 * Interaction is yours to render: pass `onEvent` and handle `permission.requested` with
 * `reply` and `question.requested` with `answer`. A permission request waits only while
 * someone can answer it: this run passed `onEvent`, or a page of this Mini App currently has
 * the session open in a chat side panel via `open`. Otherwise it is denied (the model is told
 * why), and a questionnaire ends the turn with `result.pendingQuestion`. A run waiting on a
 * permission is released by `cancel`/abort, process exit or republish. Up to `agentConcurrency`
 * runs (default 4) per Mini App run at once; further `run` / `answer` calls wait in order (up to
 * four times that many, see `run.queued`), and aborting a waiting call rejects it with
 * `REQUEST_CANCELLED`. A `whenBusy` call on a session that already has a call in flight shares
 * that call's slot. Cancelling a queued `whenBusy` text removes it (`REQUEST_CANCELLED`); a steered
 * text cannot be withdrawn (`AGENT_OUTCOME_UNKNOWN`, the running turn goes on).
 */
export interface MiniAppAgentClient {
  run(
    input: {
      readonly text: string;
      readonly sessionId?: string;
      /**
       * Switch the session to this model before the turn (validated like the composer validates a
       * new session's model: it must be one `models()` lists; unusable is `INVALID_ARGUMENTS`,
       * missing BYOK credentials end the turn with `status: 'error'`); the session keeps it. Omit to use the session's current model.
       */
      readonly model?: MiniAppAgentModelSelection;
      /**
       * Only when starting a session (no `sessionId`): an agent `name` from `list()`. Passing it
       * with `sessionId` is `INVALID_ARGUMENTS`.
       */
      readonly agent?: string;
      /**
       * Only with `sessionId`: what to do when that session is already running a turn; on an idle
       * session the call starts a turn as usual. Omit to reject with `BUSY` (`session_busy`).
       */
      readonly whenBusy?: MiniAppAgentWhenBusy;
    },
    options?: MiniAppAgentRunOptions,
  ): Promise<MiniAppAgentRunResult>;
  /**
   * Decide a pending permission request. Never writes the user's global rules. Does not wait when
   * `agent:run` is undecided (only requires not denied). Node replies have 16 separate pending
   * slots; `run` / `answer` / `models` / `list` / `create` and Connector requests share another 16
   * (calls waiting for a user grant choice do not count against those 16; up to 16 calls per Mini
   * App may wait for grants, page and Node together). Filling that ordinary budget still permits
   * replies. A full reply budget rejects with retryable `AGENT_UNAVAILABLE`.
   */
  reply(input: {
    readonly sessionId: string;
    readonly requestId: string;
    readonly decision: 'allowOnce' | 'deny';
  }): Promise<void>;
  /**
   * Answer a questionnaire; the continuation turn is observed like `run`. Rejects with
   * `AGENT_OUTCOME_UNKNOWN` when the answer was recorded but the continuation turn was not observed.
   */
  answer(
    input: {
      readonly sessionId: string;
      readonly requestId: string;
      readonly answers: readonly MiniAppAgentQuestionAnswer[];
      /** Same as `run`'s `model`, applied before the continuation turn. */
      readonly model?: MiniAppAgentModelSelection;
    },
    options?: MiniAppAgentRunOptions,
  ): Promise<MiniAppAgentRunResult>;
  /**
   * Returns the model catalog and runtime `default`. Pass `default` directly as `model` to
   * `run` / `answer`. For a catalog entry, extract `providerId` / `modelId`, add a selected `variant`
   * if needed and preserve `variant: ''`. If thinking is supported, select an effort from
   * `thinking.efforts` and pass `thinking: { effort }`.
   */
  models(): Promise<MiniAppAgentModels>;
  /** The agents the user has configured; `agent` of `create` / a first `run` must be one of them. */
  list(): Promise<MiniAppAgentAgents>;
  /** @deprecated Use `list()`; the Host warns once and removes this name in a later version. */
  agents(): Promise<MiniAppAgentAgents>;
  /**
   * Create a session (agent, this Mini App's Agent directory, the runtime default model) without
   * running a turn, and return its `sessionId`; continue it with `run({ sessionId })`. A page's
   * `create` binds the session to its chat instead, and its `sessionId` can be continued here.
   * Takes no Host run slot but uses the ordinary Node request budget. `agent` picks the session's
   * agent from `list()`; a session never changes it.
   */
  create(input?: { readonly agent?: string }): Promise<{ readonly sessionId: string }>;
  /** @deprecated Use `context.session.observe`; the Host warns once and removes this name in a later version. */
  observe(
    target: MiniAppAgentObserveTarget,
    options: {
      readonly onEvent: (event: MiniAppAgentObservedEvent) => void;
      readonly signal?: AbortSignal;
    },
  ): Promise<void>;
  /** @deprecated Use `context.session.list`; the Host warns once and removes this name in a later version. */
  sessions(): Promise<MiniAppAgentSessions>;
  /** @deprecated Use `context.session.get`; the Host warns once and removes this name in a later version. */
  session(sessionId: string): Promise<MiniAppAgentSessionDetail>;
}

/**
 * Always present. Access to the user's conversations (the Desktop chat list).
 * Every reading method needs `permissions.session: ["read"]`, except that this Mini App's own sessions (those
 * `agent.create` / `agent.run` made) are readable under `permissions.agent: ["run"]` alone; `run`
 * needs `permissions.session: ["run"]`. When
 * undecided, calls wait while the Mini App has an open page or reject `APPROVAL_REQUIRED`. While
 * `session:read` is denied, calls on other sessions fail with `PERMISSION_DENIED` and running
 * observers end. Check `context.capabilities?.has('session.list')` on Hosts that may predate it.
 * Neither grant implies the other; `observe({ all: true })` always needs `permissions.session: ["read"]`.
 */
export interface MiniAppSessionClient {
  /** The user's visible root conversations, most recently updated first (at most 50). */
  list(): Promise<MiniAppAgentSessions>;
  /**
   * One conversation with its model and latest reply. `sessionId` is required: Node serves every
   * tab, so it has no current chat; a page passes its chat's id (from its own `session.get()`).
   */
  get(sessionId: string): Promise<MiniAppAgentSessionDetail>;
  /**
   * Watch the user's Agent at work (see `MiniAppAgentObserveTarget`). No request timeout; abort
   * `signal` to stop, after which `onEvent` gets nothing more. Resolves when the subscription
   * ended: `signal` aborted, the session was deleted, the process is stopping or being replaced,
   * or `session:read` was denied.
   * Rejects with a `MiniAppAgentError` when it could not start or failed: `INVALID_ARGUMENTS` (not
   * exactly one target), `NOT_PERMITTED`, `PERMISSION_DENIED`, `APPROVAL_REQUIRED`,
   * `SESSION_NOT_FOUND`, retryable `BUSY` past 4 observers per Mini App (`reason: 'observer_limit'`)
   * or `AGENT_UNAVAILABLE`. Observers use no run slots and no ordinary request budget.
   */
  observe(
    target: MiniAppAgentObserveTarget,
    options: {
      readonly onEvent: (event: MiniAppAgentObservedEvent) => void;
      readonly signal?: AbortSignal;
    },
  ): Promise<void>;
  /**
   * Send `text` as the next turn of one of the user's conversations, which the user watches in
   * that chat. Needs `permissions.session: ["run"]` (independent of `session.read` and
   * `agent.run`; without it this rejects `NOT_PERMITTED` before anything is sent); check
   * `context.capabilities?.has('session.run')` on Hosts that may predate it. Shares
   * `agentConcurrency` slots, the wait queue and the per-minute start limit with `agent.run`;
   * `whenBusy` and `BUSY` reasons work as there. Aborting `signal` withdraws a queued text
   * (`REQUEST_CANCELLED`) or aborts a turn started by this call (`status:
   * 'aborted'`); a steered text cannot be withdrawn (`AGENT_OUTCOME_UNKNOWN`). When this process
   * stops or is replaced, a turn that already started keeps running in the user's conversation.
   */
  run(
    input: MiniAppSessionRunInput,
    options?: {
      readonly signal?: AbortSignal;
      readonly onEvent?: (event: MiniAppSessionRunEvent) => void;
    },
  ): Promise<MiniAppSessionRunResult>;
}

/**
 * `session.run` input. The turn uses the conversation's own Agent, model and project directory,
 * so `model` and `agent` are refused with `INVALID_ARGUMENTS`.
 */
export interface MiniAppSessionRunInput {
  /** Plain text, at most 100,000 UTF-16 code units. */
  readonly text: string;
  /**
   * Required on Node: a conversation from `session.list()` (visible, not archived, not a Mini
   * App's own session); anything else is `SESSION_NOT_FOUND`. A page passes its chat's id.
   */
  readonly sessionId: string;
  readonly whenBusy?: MiniAppAgentWhenBusy;
}

/**
 * Progress of one `session.run`: the run events without asks. The conversation's approvals and
 * questionnaires stay with the user in the Host chat. `turn.started.model` is absent when the Host
 * could not read the conversation's model. Ignore unknown `type` values.
 */
export type MiniAppSessionRunEvent =
  | MiniAppAgentRunEventOf<'run.queued' | 'message.pending' | 'message.steered'>
  | (Omit<MiniAppAgentRunEventOf<'turn.started'>, 'model'> & {
      readonly model?: MiniAppAgentModelSelection;
    })
  | MiniAppAgentRunEventOf<
      'text.delta' | 'message.committed' | 'tool.started' | 'tool.finished' | 'turn.finished'
    >;

/** `agent.run`'s result without `pendingQuestion`: questionnaires are answered in the Host chat. */
export type MiniAppSessionRunResult = Omit<MiniAppAgentRunResult, 'pendingQuestion'>;

export interface MiniAppLifecycle {
  dispose(): void | Promise<void>;
}

export interface MiniAppContext {
  readonly pluginId: string;
  readonly pluginRoot: string;
  readonly dataDir: string;
  readonly listen: Readonly<{ readonly host: '127.0.0.1'; readonly port: number }>;
  readonly signal: AbortSignal;
  readonly logger: MiniAppLogger;
  /**
   * Synchronous probe of the methods this Host offers **on the Node side**, named by API path
   * (`agent.run`, `agent.list`, `session.list`, `session.get`, `session.observe`, `session.run`,
   * `connector.call`, `connector.list`, `tool.call`, `tool.list`, `tool.request`). A
   * page-only method is false here. A few Host-wide names remain until the deprecated aliases go:
   * `agent.agents`, `agent.observe`, `agent.sessions`, `agent.session`, `hostConnector`, `tool`.
   * The `hostConnector*` probe names stay beside `connector.*` until the alias goes.
   * It says nothing about this Mini App's manifest or authorization: `has('agent.run')` is true
   * even when the manifest does not grant it. Older Hosts do not
   * inject `capabilities`; check `context.capabilities?.has(...)`. `has('session.list')` tells a
   * `context.session` Host from one that only has the deprecated `context.agent.sessions` names.
   */
  readonly capabilities?: MiniAppHostCapabilities;
  /**
   * Always present. Without `permissions.connector` (or the older `hostConnectorAccess`), every
   * method rejects `NOT_PERMITTED`. `list()` omits denied providers and includes providers not
   * chosen yet without waiting; `call()` waits while the Mini App has an open page when undecided,
   * rejects `APPROVAL_REQUIRED` if the user cannot be asked, and rejects `PERMISSION_DENIED` when
   * denied.
   */
  readonly connector: HostConnectorClient;
  /**
   * @deprecated `connector`. Always present. Forwards to the same client and warns once on the first method call
   * (`MINIAPP-DEP-007`); it is not the same object reference, so do not compare the two or use
   * both as map keys.
   */
  readonly hostConnector: HostConnectorClient;
  /** Always present. Calls installed MCP and Connector tools under this Mini App's grants and the user's global permission rules. */
  readonly tool: MiniAppToolClient;
  /**
   * Always present, as on the page. Its methods need `permissions.agent: ["run"]`; they reject
   * with `NOT_PERMITTED` if undeclared, `PERMISSION_DENIED` if denied, and (for `run`, `answer`,
   * `create`) wait while a page is open or reject `APPROVAL_REQUIRED` when undecided. Session
   * aliases follow `context.session`'s rules.
   */
  readonly agent: MiniAppAgentClient;
  /**
   * Always present, as on the page. Reading conversations other than this Mini App's own needs
   * `permissions.session: ["read"]`. Own sessions can also use `permissions.agent: ["run"]`.
   * `run` needs `permissions.session: ["run"]`.
   */
  readonly session: MiniAppSessionClient;
}

export interface MiniAppHostCapabilities {
  has(name: string): boolean;
}

export interface MiniAppModule {
  /** Resolve only after the listener accepts connections and every route is installed. */
  start(context: MiniAppContext): Promise<void | MiniAppLifecycle>;
}
