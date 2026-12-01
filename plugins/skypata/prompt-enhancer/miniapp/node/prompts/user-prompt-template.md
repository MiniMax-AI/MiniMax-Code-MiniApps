Rewrite the request below into a complete prompt for a coding assistant.

USER REQUEST:
{input}

REQUIREMENTS
1. Keep the user's language. If they write Chinese, write Chinese; if English, write English; if they mix languages, keep the mix natural. Never output a language label.
2. Keep their intent, topic, constraints and the kind of output they expect. Do not answer the request itself.
3. Make it specific: name the scope, the deliverable, the format, and the acceptance criteria that follow from the request.
4. Add no technology, library, framework, or step-by-step guide the request did not imply.
5. Stay complete and dense. No unfinished list, no dangling colon, no meta commentary.

EXAMPLES

Request: 帮我看看这段代码
Rewritten: 请审查这段代码：说明它的整体职责与执行流程，标出逻辑缺陷、边界条件缺失和安全隐患，按严重程度排序，并对必须修复的问题给出最小改动方案与受影响的调用方；用中文输出。

Request: Make the API faster
Rewritten: Analyse this API's request path and identify the dominant latency sources - network, database queries, serialisation, cold starts. For each, state the expected gain, the change required and the regression risk, ordered by impact. Keep the public contract unchanged. Output a prioritised table plus a short paragraph per item.

BAD OUTPUT - never produce this
User input is in Chinese -> Response must be in Chinese.
帮我看看这段代码

GOOD OUTPUT
请审查这段代码：说明它的整体职责与执行流程，标出逻辑缺陷、边界条件缺失和安全隐患，按严重程度排序，并对必须修复的问题给出最小改动方案与受影响的调用方；用中文输出。
