# Vibe Learning

Ask one question. The AI explains it while drawing a diagram for you.

Vibe Learning is a Mini App for MiniMax Code. It runs entirely on your own machine and uses your own
MiniMax Code account and quota. Nothing is sent to a third-party service by the Mini App itself.

## What it does

- **Home** — write one sentence about what you want to understand. It creates a learning project.
- **Background research** — while the first answer is being written, the Agent looks the topic up and
  prepares a title, a scope, a briefing document, and a few questions you could ask next. The page
  picks the new title up without a reload.
- **Learning page** — every answer is prose plus a diagram the Agent drew itself as SVG. A diagram
  that describes a sequence lights up one step per page, and the sentence for each step is written
  next to it.
- **Ask about a passage** — select a passage you did not get, press **Ask AI**, and the follow-up
  answer arrives in a narrow note card attached to that passage. You can keep asking in the card.
- **Retell** — open the retell icon on an answer and say the model back in your own words. The Agent
  draws the model you described, compares it with the correct one, and corrects it. Corrected
  diagrams can be collected under **Mental models** on the home page.
- **Learn a skill** — ask for a skill instead of a single fact (Agent development, Vue 3, Spring
  Cloud…) and the project gets a roadmap of 4–8 sections, each with a goal and the question that
  opens it. Pick a section to ask it; a section counts as learned once you have asked it, and you
  can untick it. The roadmap can be regenerated, and a project can be switched between **Single
  topic**, **Skill**, and **Course** at any time without losing anything.
- **Take a course** — ask for a course and the project gets a syllabus of 4–8 lessons, each with a
  goal and its key points. Open a lesson and the Agent prepares that classroom on demand: 3–6
  slides (at least one with an SVG diagram) that you page through, an interactive lab when the
  concept has something to play with, and a 2–4 question quiz. The lab is a self-contained HTML
  experiment that runs in a sandboxed frame — it responds to its own controls but cannot reach the
  network or read the page. Multiple-choice questions are graded on the spot; a written short
  answer is read by the Agent, which tells you what was right and what was missing, next to the
  reference answer. Submitting a quiz marks the lesson as learned (you can also tick it yourself),
  a quiz can be retaken, the syllabus can be regenerated, and a prepared lesson stays prepared.
- **Export** — export the whole project, or a single answer, as one self-contained HTML file that
  opens offline with the diagrams, formulas, highlighting and step paging still working, or print it
  to PDF (a stepped diagram prints one figure per step). A course project also carries its syllabus
  and every prepared lesson in the export and the printout: the export carries the slides, the
  interactive lab and the quiz answers, while the printout carries the slides, the quiz answers
  and the lab's title and description (the lab itself runs in the page or in the export).
  Everything that needs the local service is left out of the exported file.
- **Desktop fit** — the page scales up to 1.6× on very wide windows without changing the layout,
  keeps diagram text readable in narrow windows, and holds your reading position when the window
  size changes.
- **Local only** — your questions, answers, and saved material stay in this machine's Mini App data
  directory.

The interface and the answer format are Chinese.

## Install and open

1. Install the plugin from the Mini App list in MiniMax Code.
2. Open it from the plugin list, or ask the Agent to open Vibe Learning.
3. On the home page, write what you want to learn and press **Start**. The learning page starts
   answering on its own.

Answers take a while — the Agent thinks at length before it writes, and the page shows a timer while
it does.

## Ported from Vibe Learning

This Mini App is a port of [Vibe Learning](https://github.com/Tasihi89/vibe-learning) by Tasihi89,
MIT licensed. The original is a standalone macOS app that drives `claude -p`. This port keeps the
interface, the answer format, the diagram rules, and the on-disk data format, and replaces that one
seam with the MiniMax Code Agent (`context.agent.run`).

The original's MIT license is kept at
[`miniapp/client/LICENSE-vibe-learning-MIT.txt`](miniapp/client/LICENSE-vibe-learning-MIT.txt). The
bundled browser libraries (`marked`, `DOMPurify`, `KaTeX`) keep their own licenses under
[`miniapp/client/vendor/`](miniapp/client/vendor/).

## Tested environment

- MiniMax Code 3.1.23 (build 3.1.23.238) on macOS 27.3 (Apple Silicon, arm64). The manifest
  requires `>=3.1.20`, because the package uses the `permissions` manifest field and
  `context.agent`.
- Node.js 24.16.0 was used to exercise the Node runtime locally.
- Client acceptance covered: the home page (empty and with projects, including the skill and course
  tags and their progress), creating a project from the home page, the background
  topic-preparation round trip, a full answer with a diagram, paging through a stepped diagram,
  selecting a passage and asking about it in a note card, cancelling an answer in flight, the
  roadmap (picking a section, ticking and unticking one, switching between single topic and skill),
  the course mode (syllabus with per-lesson goals and progress, opening a lesson into the
  classroom, paging slides with an SVG diagram, an interactive lab step rendering in a sandboxed
  frame and responding to its controls, paging through the lab into the quiz, answering a
  single-choice, multiple-choice and short-answer quiz, the verdict view with score and reference
  answer, retaking a quiz, going back to the syllabus, ticking a lesson as learned, a lesson
  prepared before labs existed still opening with its original steps, and the exported HTML
  rendering the syllabus with all slides, the interactive lab and quiz answers read-only), the
  export menu, the printed copy with stepped diagrams expanded, the exported HTML opened on its own
  with the service-backed controls hidden, 634/1280/1920/2560 px widths, and the data surviving a
  runtime restart.
- Course acceptance note: in the live runtime with the real Agent, a course request was recognised
  as a course by the opening turn and produced an 8-lesson syllabus; opening a lesson prepared it
  on demand (6 slides, 4 with SVG diagrams, a 4-question quiz with single, multiple-choice and
  short-answer questions); a written short answer was graded by the Agent with feedback next to
  the student's answer (score 4/4) and marked the lesson as learned; switching a single-topic
  project to **Course** produced an 8-lesson syllabus through the separate curriculum turn. A
  lesson prepared again with the lab spec included a self-contained HTML lab (6 slides, 5 with SVG
  diagrams, a 4-question quiz, and a lab whose buttons pick events A and B and switch between
  union, intersection and complement; clicking a control changed the result and the De Morgan
  check live). The exported HTML carried that lab as a sandboxed `iframe` with its inline CSP; a
  sandbox probe in the real page confirmed inline scripts run, the frame origin is opaque, the
  parent DOM is unreachable and outbound `fetch`/image requests are blocked. The exported file was
  also rendered visibly in the page to confirm the lab draws inside it; the print view carried the
  lab's title, description and a note pointing to the page or export instead of an iframe. The busy,
  failure and retry states, regenerating a syllabus and clearing prepared lessons, dropping a lab
  that tries to load external resources while keeping its slides and quiz, and the yes/part/no
  score weighting were exercised against the Node service in the browser with a stub Agent.
- Unit tests — `npm test` in this package directory (`tests/permission.test.mjs`) covers permission
  timeouts: an unanswered prompt sends exactly one `deny` to the Host and releases the turn, and a
  prompt answered before the timeout sends one decision without a later timeout denial.
- Not verified: the Agent-driven questionnaire path (the Mini App skips such a questionnaire so a
  turn cannot hang), the retell flow, and a live tool-approval round trip — this Host's permission
  mode approves tools on its own, so no request was raised during the session. The approval card's
  layout was checked in the real page, and the request/decision round trip was checked against the
  Node service directly.

## Data & access

- **Files written** — everything under the Host-provided Mini App data directory
  (`<plugin data dir>/projects/<project>/`): `topic.json`, `data/qa/<id>.json`,
  `data/lesson/<no>.json` for each prepared course lesson (slides, quiz, optional interactive lab,
  last grade), `files/` for material the Agent saved, plus `settings.json` and `profile.json` at
  the data directory root. A
  deleted project is moved to `_deleted/` instead of being erased. Exporting writes nothing on the
  service side: the Node entry only returns the HTML, and the browser saves it where you choose.
- **Files read** — the Mini App's own bundled assets, and the files inside the current project
  folder. The Agent may read the paths a topic lists as its sources.
- **Network** — the Mini App makes no outbound request of its own. The Agent may use the Host's own
  web search and web fetch tools when it researches a topic; those requests go through the Host.
  A course lesson's interactive lab runs in a sandboxed `iframe` (`sandbox="allow-scripts"`) with an
  inline CSP that blocks all network access; it cannot read or change the page.
- **Spawned processes** — none. The Node entry is a single `node:http` server.
- **Agent turns** — one Agent turn per question, each in a fresh Agent session, one background turn
  per new project that prepares the topic, one background turn whenever a roadmap is generated or
  regenerated, one background turn whenever a course syllabus is generated or regenerated, one
  background turn the first time a course lesson is opened (or regenerated), and one turn per quiz
  submission that includes a written short answer (choice questions and blank short answers are
  graded locally, and a submission with no written answer makes no Agent call).
- **Conversations read** — none. The package declares no session access.
- **Tools called** — `context.agent.run`, `context.agent.answer` (only to skip a questionnaire the
  Agent raised), and `context.agent.reply` (to answer a tool-permission request).
- **Microphone, camera, notifications** — not used.
- **Host navigation read** — not used.
- **Browser storage** — `localStorage` keeps per-project view state only.
- **Permission handling** — every tool-permission request the Host raises is shown in the page as a
  card with the tool, the reason, and the arguments. The Mini App sends `allowOnce` only after the
  user presses **Allow once**, and sends `deny` when the user presses **Deny**; nothing is approved
  automatically. A request nobody answers within 15 minutes is denied so that a turn cannot hang.
  When the Host's global permission mode approves tools on its own, no request is raised and the
  user is not asked.
