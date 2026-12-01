// A batch whose parent was cancelled has to close with the cancel.
//
// The parent task waits for a child batch. Cancelling the parent cancels the child's tasks too,
// but the child batch itself has to be closed by the same cancel: a batch whose notification is
// still "pending" counts as active, so it is never trimmed and it stays in the state file for
// good — one more live batch for every cancelled delegation, and a lookup that answers
// "pending" for work that is over.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../miniapp/node/store.mjs";
import { MemoryStore } from "../miniapp/node/memory.mjs";
import { Engine } from "../miniapp/node/engine.mjs";
import { setLocale } from "../miniapp/node/i18n.mjs";

async function until(predicate, label = "condition") {
  for (let i = 0; i < 800; i += 1) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const idle = (engine) =>
  !engine.tasks.runs.size &&
  !engine.tasks.deliveries.size &&
  !engine.tickets.size;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "bot-cancel-child-"));
  const store = new Store(dir);
  await store.init();
  const memory = new MemoryStore(dir);
  await memory.init();
  setLocale("en");
  const a = { id: "bot_a", name: "Alice", isMain: true };
  const b = { id: "bot_b", name: "Bob" };
  store.state.bots = [a, b];
  store.state.groups = [];
  await store.save();
  const engine = new Engine({
    store,
    memory,
    logger: { warn() {} },
    broadcast() {},
    retryDelaysMs: [],
  });
  t.after(async () => {
    engine.dispose();
    await until(() => idle(engine)).catch(() => {});
    await store.writeChain;
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, store, memory, engine, a, b };
}

/**
 * A parent task that is waiting for a child batch.
 *
 * The parent is a task of its own, handed to Alice; Alice's turn then hands a second task to Bob,
 * and that second batch is the parent's dependency. Bob's chat is kept busy so the child stays
 * queued and the parent stays waiting for it.
 */
async function parentWaitingForChild(engine, a, b) {
  let releaseBusy;
  const busy = new Promise((resolve) => { releaseBusy = resolve; });
  engine.agent = {
    async run(input, options) {
      const ids = { sessionId: `session-${engine.tasks.runs.size + 1}`, turnId: "turn" };
      options.onEvent({ type: "turn.started", ...ids });
      if (input.text.includes("OCCUPY")) {
        await busy;
        return { ...ids, status: "finished", text: "free" };
      }
      if (input.text.includes("DELEGATE")) {
        await engine.tasks.dispatch(
          a,
          { request_id: "child-1", tasks: [{ to: b.id, message: "child work" }] },
          { turn: engine.bindCallerTurn(a.id) },
        );
        return { ...ids, status: "finished", text: "dispatched" };
      }
      return { ...ids, status: "finished", text: "child reply" };
    },
  };
  void engine.runBotTurn({ bot: b, chatId: `bot:${b.id}`, kind: "private", text: "OCCUPY the chat" });
  await until(() => engine.isBusy(`bot:${b.id}`), "Bob's chat is busy");

  await engine.tasks.dispatch(
    undefined,
    { request_id: "parent-1", tasks: [{ to: a.id, message: "DELEGATE child-1" }] },
    { turn: { chatId: `bot:${a.id}` } },
  );
  await until(
    () => engine.tasks.tasks.some((task) => task.status === "waiting_for_tasks"),
    "the parent is waiting for its child",
  );
  const parent = engine.tasks.tasks.find((task) => task.status === "waiting_for_tasks");
  const child = engine.tasks.batches.find((batch) => batch.id === parent.dependencies[0].id);
  await until(() => child !== undefined, "the child batch");
  return { child, parent, releaseBusy };
}

test("a child batch closes with its parent's cancel instead of staying pending for good", async (t) => {
  const { engine, a, b } = await fixture(t);
  const { child, parent } = await parentWaitingForChild(engine, a, b);

  await engine.tasks.cancel(undefined, { task_id: parent.id });
  await until(() => child.notification !== "pending", "the child batch closed");

  assert.notEqual(child.notification, "pending", "the child batch is not left pending");
  assert.equal(child.tasks.every((task) => task.status === "cancelled" || task.status === "done"), true,
    "the child's tasks are settled");

  // A pending batch is an active one, and an active batch is never trimmed.
  assert.equal(engine.tasks.batchActive(child), false, "the child batch is no longer active");
});

test("a cancelled child batch is answered as finished, not as pending", async (t) => {
  const { engine, a, b } = await fixture(t);
  const { child, parent } = await parentWaitingForChild(engine, a, b);

  await engine.tasks.cancel(undefined, { task_id: parent.id });
  await until(() => child.notification !== "pending", "the child batch closed");

  const view = await engine.tasks.get(undefined, { batch_id: child.id });
  const batch = view.tasks?.length ? view : { tasks: view?.tasks ?? [], notification: view?.notification };
  assert.notEqual(batch.notification, "pending", "the lookup does not say pending");
  assert.equal(batch.complete, true, "the lookup says the work is over");
});

test("cancelling a parent leaves no batch behind that nothing will ever close", async (t) => {
  const { engine, store, a, b } = await fixture(t);
  const { child, parent } = await parentWaitingForChild(engine, a, b);

  await engine.tasks.cancel(undefined, { task_id: parent.id });
  await until(() => child.notification !== "pending", "the child batch closed");
  await engine.tasks.save();

  // Every batch that is in the state file but not settled has to be one that can still move.
  const stuck = (store.state.taskBatches ?? []).filter(
    (batch) => batch.notification === "pending" && batch.tasks?.every((task) => task.status !== "queued" && task.status !== "running"),
  );
  assert.deepEqual(stuck.map((batch) => batch.id), [], "no batch is left pending with nothing to do");
});
