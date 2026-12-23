---
name: analysis-workbench
description: Build a structured analysis in the Analysis Workbench Mini App. Use when the user asks to open Analysis Workbench, weigh competing explanations, test a judgment against evidence or documents, or run a method such as a premortem or key assumptions check. Skip it for simple factual lookups.
---

# Analysis Workbench

Open the Analysis Workbench Mini App so the user can watch and edit, then use its one tool,
`analysis`. What it does is chosen by `action`.

If the user names a method, such as a premortem, that is the main task: start it right after creating
the analysis (`methods` finds its ID, `method_add` starts it, `method_respond` answers each step), and
build the outline from what it turns up.

1. `list` first. Continue an existing analysis only when it is about this question.
2. `create` with a short `title`, the exact question as `kiq`, and a `depth` that suits it: `triage` for
   a quick look, `structured` for a comparison, `icd203` for a full assessment, `adversarial` when being
   wrong is costly. Keep the `workspace` ID it returns.
3. `add` the outline with `items`: at least two hypotheses that could really be true and would lead to
   different evidence (`role` `hypothesis` or `alternative`), the evidence, and what you had to assume.
4. Take evidence from the material the user has given you. `add_source` makes a file (`path`) or text
   citable, `source_rate` rates it, and `ground` anchors an item to its exact words. Add each
   observation once. Never invent evidence, quotes or sources; record what is missing as a
   `collection-gap`.
5. `link` every evidence item to every hypothesis it bears on, in one call with `links`, from the
   evidence (`address`) to the hypothesis (`to`): `supports`, `contradicts`, or `about` when it does not
   lean either way. Ask "how surprising would this be if the hypothesis were true?" and look for what
   contradicts the favourite. Set `diagnostic` only on evidence that separates the hypotheses.
6. Run a method that fits, answer every step, and put what it turns up back into the outline.
7. `open` and work through `calibration.gaps` and `checks`. They are fixed rules about structure: fix
   what is really missing, and leave a gap open rather than filling it with something made up.
   `picture` shows the whole structure as an image: empty branches, lopsided depth and unanswered steps
   stand out. If the user has switched it off, use `open` only.
8. `brief` with the bottom line (`bluf`), `overallConfidence`, `overallLikelihood`, and what would
   change the answer (`reversalTrigger`). If the evidence does not settle it, say so there.

Addresses such as `O 2.1` change when items move, and the user may edit at any time, so `open` again
before changing something you read earlier. The page counts how much stands against each hypothesis;
that is not a probability, so do not report it as one.

## What each depth asks for

Each level includes the ones above it. Without a `depth`, `icd203` is used.

| `depth` | What `calibration` checks |
| --- | --- |
| `triage` | `kiq`, `bluf` and `overallConfidence`; 3 items, 2 with notes, 1 `key-judgment`; no unanswered method step |
| `structured` | `overallLikelihood`; 6 items on at least two levels, most with a role and a note; confidence on the `key-judgment`; 2 `hypothesis` or `alternative`; 1 `assumption`; 1 supporting and 1 contradicting link; 1 finished method |
| `icd203` | `caveats`; 8 items; likelihood as well on the `key-judgment`; 1 diagnostic link; 2 `indicator`; 1 `collection-gap`; a rated source and grounded evidence; 2 finished methods that look at it differently |
| `adversarial` | 12 items on three levels; 3 hypotheses, one of them hostile, deceptive or "nothing happened"; 2 contradicting and 2 diagnostic links; 2 rated sources; 3 `indicator`; 3 finished methods, one adversarial; a `checkpoint` before the final brief |

## Keeping the structure honest

- Mark what an item is with `epistemicStatus`: `given` for facts the user stated (these need no source),
  `observed`, `derived`, `assumed`, `contested` or `refuted`. On claims that carry weight, say in
  `falsificationCriterion` what would overturn them.
- A hypothesis that a link `falsifies` is marked `refuted` or revised, and nothing that survives depends on
  something refuted.
- Link every `anomaly` to what it challenges or `resolves`.
- Do not give a `key-judgment` high confidence while it rests on an `assumed` item or an unresolved anomaly.
- Claims that agree with each other are consistent, not verified.
