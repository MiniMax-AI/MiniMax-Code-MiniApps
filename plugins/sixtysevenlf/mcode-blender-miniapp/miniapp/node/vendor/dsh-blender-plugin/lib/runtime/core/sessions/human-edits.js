// Human-edit conflict tracking for 3.1 GUI sessions.
//
// The add-on reports object/collection names changed outside an agent command.
// The write gate turns those records into human_modified until the agent
// re-reads and marks the matching scope as read.
import { parseScopes } from './scopes.js';
import { callerKey, fail, ownerMatches } from './types.js';
function editKey(kind, name) {
    return kind + ':' + name;
}
/** Apply one add-on event to every session bound to that instance. */
export function applyHumanEditsToSessions(sessions, instanceId, edits) {
    const id = String(instanceId || '');
    if (!id)
        return 0;
    let recorded = 0;
    for (const session of sessions.values()) {
        if (session.instanceId === id)
            recorded += recordHumanEdits(session, edits);
    }
    return recorded;
}
/** find session for caller (same rule as the registry's attach lookup). */
function sessionFor(sessions, c, sessionId) {
    if (sessionId)
        return sessions.get(String(sessionId)) || null;
    for (const session of sessions.values()) {
        if (ownerMatches(session.owner, c))
            return session;
        if (session.agents.has(callerKey(c)))
            return session;
    }
    return null;
}
/** Clear human-edit records the caller has re-read. */
export function markHumanRead(sessions, c, sessionId, scopes) {
    const session = sessionFor(sessions, c, sessionId);
    if (!session)
        return fail('session_not_found', 'session', 'the session does not exist', 'attach first', {});
    if (!ownerMatches(session.owner, c))
        return fail('session_in_use', 'session', 'another DSH session owns this GUI session', 'wait for the owner to release it', { sessionId: session.id });
    return { ok: true, cleared: clearHumanEdits(session, parseScopes(scopes), callerKey(c)) };
}
/** Merge edits from one add-on instance; newest revision wins. */
export function recordHumanEdits(session, edits, now = Date.now()) {
    let recorded = 0;
    for (const edit of edits) {
        const kind = edit.kind === 'collection' ? 'collection' : edit.kind === 'object' ? 'object' : null;
        const name = String(edit.name || '').trim();
        if (!kind || !name)
            continue;
        const key = editKey(kind, name);
        const previous = session.humanEdits.get(key);
        const revision = Number.isFinite(Number(edit.revision))
            ? Number(edit.revision)
            : previous
                ? previous.revision + 1
                : 1;
        if (previous && previous.revision > revision)
            continue;
        session.humanEdits.set(key, { kind, name, revision, at: now });
        recorded += 1;
    }
    if (recorded)
        session.humanModifiedAt = now;
    return recorded;
}
function editOverlapsScope(edit, scope) {
    if (scope.kind === 'exclusive')
        return true;
    const value = String(scope.value || '');
    if (!value)
        return false;
    if (scope.kind === 'object')
        return edit.kind === 'object' && edit.name === value;
    if (scope.kind === 'collection')
        return edit.kind === 'collection' && edit.name === value;
    // prefix: object-name prefix only; a collection prefix has no stable mapping here.
    return edit.kind === 'object' && edit.name.startsWith(value);
}
/** Edits the requested write scopes would overwrite; empty means no conflict. */
export function conflictingHumanEdits(session, scopes) {
    if (!session.humanEdits.size)
        return [];
    const out = new Map();
    for (const edit of session.humanEdits.values()) {
        if (scopes.some((scope) => editOverlapsScope(edit, scope))) {
            out.set(editKey(edit.kind, edit.name), edit);
        }
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}
/**
 * Record that this caller's write was blocked by the edits: mark_read only
 * clears an edit for an agent that actually hit it, so a bystander in the same
 * DSH session cannot silently drop the conflict for the writer.
 */
export function noteHumanConflict(session, scopes, caller) {
    for (const edit of conflictingHumanEdits(session, scopes)) {
        const editors = edit.editors || (edit.editors = []);
        if (!editors.includes(caller))
            editors.push(caller);
    }
}
/** Clear the edits covered by the scopes the caller just re-read. */
export function clearHumanEdits(session, scopes, caller) {
    // An empty scope list used to clear every human edit while reporting 0. A
    // mark_read must name the scope it re-read; use exclusive to clear everything.
    if (!scopes.length)
        return 0;
    let cleared = 0;
    for (const [key, edit] of session.humanEdits) {
        if (caller && !(edit.editors || []).includes(caller))
            continue;
        if (scopes.some((scope) => editOverlapsScope(edit, scope))) {
            session.humanEdits.delete(key);
            cleared += 1;
        }
    }
    if (!session.humanEdits.size)
        session.humanModifiedAt = null;
    return cleared;
}
//# sourceMappingURL=human-edits.js.map