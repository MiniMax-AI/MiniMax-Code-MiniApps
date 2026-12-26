function taskSearchText(task) {
  // Short numbers often occur by chance in generated IDs on large boards.
  // Keep business identifiers searchable alongside the ordinary visible fields.
  const generated = [];
  const identifier = value => {
    if (!value || !/^(?:t_[a-f0-9]{8}(?:[a-f0-9]{8})?|(?:t_|session-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(value)) return value;
    generated.push(value);
    return "";
  };
  const content = [
    identifier(task.id), task.title, goalInfoOf(task)?.text, task.acceptanceCriteria,
    task.projectName, task.notes, task.dueDate, task.workspaceTitle,
    identifier(task.primarySessionId || task.sessionContext?.sessionId), task.sessionContext?.title,
    ...(task.externalRefs || []).flatMap((ref) => [ref.title, identifier(ref.nativeId), TOOL_NAMES[ref.tool]]),
    ...(task.localFiles || []).map((file) => file.name),
    ...(task.reportedFiles || []),
    ...(task.tags || []),
    ...subtasksOf(task).map((item) => item.text),
    ...keyFactsOf(task).map((fact) => fact.text),
    ...(Array.isArray(task.issues) ? task.issues.map((issue) => issue?.text) : []),
    ...(Array.isArray(task.nextSteps) ? task.nextSteps : []),
    ...artifactsOf(task).flatMap((item) => [item.name, item.path, item.absPath]),
    ...(Array.isArray(task.sessions) ? task.sessions.flatMap((session) => [session?.title, identifier(session?.id)]) : []),
    ...(Array.isArray(task.evidence) ? task.evidence.flatMap((item) => [item?.text, item?.quote]) : []),
  ].filter(Boolean).join(" ").toLowerCase();
  return { content, ids: generated.join(" ").toLowerCase() };
}

// Build text only for tasks reached by a search. Live overlap paths change
// independently of saved task data, so read those from the current projection.
function createTaskSearch() {
  const textByTaskId = new Map();
  return (task, terms) => {
    if (!terms.length) return true;
    let text = textByTaskId.get(task.id);
    if (text === undefined) {
      text = taskSearchText(task);
      textByTaskId.set(task.id, text);
    }
    const livePath = String(task.writeOverlap?.path || "").toLowerCase();
    return terms.every(term => text.content.includes(term) || livePath.includes(term) ||
      (text.ids.includes(term) && !/^[0-9]{1,5}$/.test(term)));
  };
}
