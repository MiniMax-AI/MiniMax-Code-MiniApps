# Pre-Mortem Decision Board (`pre-mortem-board`)

A workbench for checking a decision **before** you make it, and for checking the checker afterwards.

You write down a pending decision, answer a fixed set of short gates, and the board returns a red /
amber / green verdict with a concrete list of the next actions the verdict implies. When the decision
resolves, you fill in the real outcome; the board then computes, per gate, how often a red light was
followed by an actual failure and how often a green light was followed by one. A checklist that
cannot be wrong is worth nothing — this one keeps its own score.

Version 1.1 adds four gates about **cost and stage**: where the work actually stands, what it has
already cost, whether you can still walk away, and whether stopping would be cheaper than continuing.

No framework, no build step, no runtime dependency, no network access. The page is plain HTML, CSS
and one ES module.

[简体中文](README.zh-CN.md)

## The 17 gates

Each gate names the reasoning it comes from, states what it asks, and turns red or amber on a
specific answer.

| # | Gate | Asks | Red when |
| --- | --- | --- | --- |
| 01 | Survival | Can the worst case put me out of the game? | The worst case ends the game |
| 02 | Reversibility | Can I undo this step? | Irreversible and no smaller equivalent version |
| 03 | Information timing | Did I speak first? | You already quoted a number (amber: quote the frame, not the price) |
| 04 | Half-life | Will waiting expire my advantage? | Waiting longer than the advantage stays exclusive |
| 05 | Failure rehearsal | Why would this fail in a year? | No failure reason written, or no checkable signal |
| 06 | Falsifier | What evidence would make me bet less? | No falsifiable sentence, or no search action, or no deadline |
| 07 | Peer failures | Would someone else's failure be mine too? | A transferable cause that is also your weakness |
| 08 | Mismatch | Am I fighting where the opponent is strongest? | You are on the opponent's strongest ground |
| 09 | Reciprocity | Am I about to ask for something? | A costly request with nothing given first (amber) |
| 10 | Exploration slack | Will this eat my unplanned time? | The decision crowds out exploration (amber) |
| 11 | Asymmetry | Do I buy an upside or a smaller downside? | Only a lower floor — that is a bet, not an edge |
| 12 | Constraint gap | What constraint do the others have that I lack? | Not written down (amber) |
| 13 | Feedback | Will I know within 90 days? | No feedback inside 90 days (amber) |
| 14 | Stage | Where has this actually got to? | Spend already made during planning; a mid-stage with no review point; more spending in the late stage |
| 15 | Sunk cost vs remaining return | What is left to win versus what is already gone? | The remaining return is below what has been spent, or finishing costs more than it returns |
| 16 | Exit cost and lock-in | Can I still walk away? | The direction is wrong and leaving costs about as much as staying has cost |
| 17 | Pause, slow down, rest | Would stopping be better? | There is no way to pause at all (amber: the pause costs more than continuing) |

The verdict follows from the gates: any red means *do not proceed yet*, amber means *proceed with the
listed actions*, and only an all-green run is a clean pass. Gates 11–13 exist to catch the failure
mode of the method itself: "everybody does it differently" is often a missing constraint rather than
an edge.

### Stage × cost × how it bends the outcome

Gates 14–17 read the same stage, so the page also ships a reference table for them:

| Stage | Typical cost shape | How it bends the outcome | What to watch |
| --- | --- | --- | --- |
| Planning / estimate | Low cash cost, high time and attention cost | No sunk cost yet — the only stage where changing direction is cheap | Whether the direction still deserves a second look; do not start spending here |
| Early execution | Cash starts, switching is still cheap | The earlier you stop, the cheaper it is; "let us see" is the most expensive option here | Whether the first checkable signal has appeared |
| Mid-stage | Sunk cost starts to drive the judgement, exit cost rises fast | A mid-stage with no review point is the most dangerous place to be | Whether the kill criteria you set still hold |
| Late stage | Sunk cost is at its largest, exit is most expensive | Spending more here is nearly always an argument for the money already gone | What is still winnable versus what finishing still costs |
| Final decision | Nearly all cost is sunk; the books only show what has been spent | Your criteria drift with the sunk cost unless they were set in advance | Whether the exit condition you agreed on has triggered |

Gate 17 exists because stopping is often the cheapest option and the easiest one to refuse: if the
expected loss of continuing is larger than the cost of pausing, the board says so and says that
resting is a choice, not a surrender.

## Using it

1. **New decision** — give it a title and a category. It appears in the ledger on the left.
2. **Answer the gates.** The verdict banner and every gate update as you type; nothing needs to be
   submitted. Answers are saved automatically.
3. **Read the actions.** The banner lists what to do next, ordered red before amber, each action tied
   to the gate that produced it.
4. **Export** a Markdown report of the current run, or copy it to the clipboard.
5. **After the fact**, set the actual result (expected / partly achieved / failed / still running) and add a note.
6. **Calibration** — the second view tab aggregates every reviewed decision: red-light hit rate,
   green-light failure rate, and a per-gate table where the discrimination score is
   `red-failure-rate − green-failure-rate`. With fewer than five reviewed decisions, read the
   percentages as noise; the board says so on the page.

## Your data is not disposable

Decisions are the only thing here that cannot be regenerated, so the board is built to avoid losing
them:

- **Deleting is reversible.** A deleted decision moves to the **Trash** section with its gate
  answers intact, and can be restored with one click. The trash is only emptied when you ask.
- **Every write is backed up.** Each committed state is copied to `decisions.backup.json` next to
  the ledger. If the main file is ever corrupted or truncated, the board reads the backup instead.
- **A damaged ledger is never silently replaced.** If both the ledger and its backup cannot be read,
  the board refuses to write and reports the failure instead of starting from an empty ledger.
- **Writes are serialised.** Read-modify-write runs through one queue, so two saves cannot
  overwrite each other.
- **The page keeps a local mirror.** The decision list is mirrored into the page's `localStorage`.
  If the server-side ledger ever comes back shorter than the mirror, the board says so and offers to
  restore the missing entries.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `pre-mortem-board/` (`~/.minimax/plugins/pre-mortem-board/` by default). Restart
MiniMax Code and ask the Agent to "Open the pre-mortem decision board".

The package has no build step: the files in `miniapp/` are what runs.

## Rule and storage self-tests

The gate rules live in one file, `miniapp/node/engine.mjs`, which both the Node service and the page
import, so the two can never disagree about a verdict. The persistence layer lives in
`miniapp/node/store.mjs`. Both ship with self-tests:

```bash
node plugins/topsuns/pre-mortem-board/test/engine-selftest.mjs
node plugins/topsuns/pre-mortem-board/test/store-selftest.mjs
```

The first asserts 38 behaviours: an empty form produces no verdict and no red light, an all-green
answer set produces a green verdict, each of the red conditions fires exactly where it should, red
actions sort ahead of amber ones, the four cost gates behave as documented, and the calibration
maths reports the hit and miss rates it should.

The second asserts 15 behaviours of the store: create, update, delete-to-trash and restore round
trips, concurrent writes not losing each other, recovery from a corrupted ledger via the backup, and
— most importantly — a ledger that cannot be read is never overwritten with an empty one.

## Tested environment

- MiniMax Code 3.1.27 on Windows 10 x64 (build 19045).
- The package declares `surface.window`, which requires MiniMax Code 3.1.2 or later.
- Client acceptance exercised: initial view and semantic structure, live verdict updates while
  answering gates, adding and removing a failure-rehearsal item, the stage/cost reference table, the
  four cost gates turning red and back to green as their answers change, delete-to-trash, restore
  from trash, emptying the trash, persistence of a decision across a page reload and across a
  runtime restart, and deletion behind a confirmation dialog. The page produced no console errors and
  no failed network requests.
- Not verified: macOS and Linux; MiniMax Code versions other than 3.1.27; the dark theme; very large
  ledgers (hundreds of decisions); the pop-out window geometry; recovery from a corrupted ledger
  through the browser UI (the store path is covered by the self-test, the page-level flow is not).

## Data & access

- **Files read**: only the package's own files (`miniapp/client/*` and `miniapp/node/*.mjs`). No user
  file, no Host file, no file outside the package is opened.
- **Files written**: `decisions.json` and `decisions.backup.json` inside the Host-provided
  `context.dataDir`, which the Host creates and owns. The path is treated as opaque and is never
  hard-coded. Writes are atomic (a temporary file in the same directory, then a rename), so a forced
  stop cannot leave half a file.
- **Network hosts**: none. The page only calls the board's own routes on the Host-assigned loopback
  port. No external requests, no CDNs, no fonts, no analytics.
- **Spawned processes**: none. The Node entry is a `node:http` server on `context.listen`.
- **Agent turns**: none. The board never calls the Agent.
- **Conversations read**: none.
- **Tools and Connectors called**: none.
- **Microphone, camera, notifications**: not used.
- **Host navigation read**: not used.
- **File extensions handled**: none.
- **Declared permissions**: none — the manifest grants no access beyond running the board.
- **View state**: the selected decision and the current view are kept in the page's `localStorage`,
  together with a mirror of the decision list used for the recovery notice. All decision data lives
  in the Host's data directory.
