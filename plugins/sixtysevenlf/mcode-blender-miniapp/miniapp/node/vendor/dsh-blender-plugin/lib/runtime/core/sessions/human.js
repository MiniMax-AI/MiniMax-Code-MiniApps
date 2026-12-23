// Human pause propagation from the Blender UI.
//
// Pause is owned by the human in Blender: the add-on reports the N-panel toggle
// and the Gateway mirrors it onto every session bound to that instance. Agent
// calls can neither pause nor resume (see SessionRegistry.pause/resume).
export function applyHumanPause(sessions, instanceId, paused) {
    const id = String(instanceId || '');
    // An event without an instance id cannot be attributed: pausing every session
    // would silently cross instance boundaries (and the pause could not be undone
    // by a scoped event later).
    if (!id)
        return 0;
    let changed = 0;
    for (const s of sessions.values()) {
        if (s.instanceId !== id)
            continue;
        s.paused = paused;
        s.pausedAt = paused ? Date.now() : null;
        changed++;
    }
    return changed;
}
//# sourceMappingURL=human.js.map