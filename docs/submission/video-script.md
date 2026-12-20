# Demo video script — Fireworks Ultra-fast Buildathon (Indie track)

Recorded by the builder inside HackerSquad's flow (camera + mic, in-browser). Human speaker
required; AI voiceover is disqualifying. The portal says aim for 4 minutes and recording stops
at 5, so this ~3:30 script leaves room for a pause. Rehearse once, then record. The portal
guide asks for four things: the problem and who it affects (Beat 1), the design and how Nexus
was used with the coding agent and model option (Beat 2), a real run on screen (Beat 3), and
"My favorite feature about Fireworks Nexus is…" with an example (Beat 4). The on-screen actions are exact; the narration
is your voice, first person, plain language. Do not read it robotically: know the beats.

Setup before recording: browser window ~1600px, clean profile (no personal tabs, no secrets),
camera + mic enabled in HackerSquad, this script beside you. Have these tabs open in order:

1. https://space-coordination-chi.vercel.app (landing)
2. https://space-coordination-chi.vercel.app/view/cd3f029c-4824-4b08-a546-de34de4fa2a4 (guest Space View)
3. https://space-coordination-chi.vercel.app/goals/cd3f029c-4824-4b08-a546-de34de4fa2a4/dossier (decision dossier)
4. https://github.com/etvjay/space-coordination (repo, Actions tab green)

---

## Beat 1 — Problem + who (~30s)

**Screen:** landing page. Scroll slowly.

**Say (your words, this shape):**
> "When an outcome depends on several people and AI systems, the hard part isn't generating
> the work. It's answering: who owns each deliverable, did the handoffs actually get resolved,
> and can I trust what the agent produced enough to sign my name under it.
>
> I built SpaceCoord for the person I know best: a project owner running a vendor evaluation
> across parallel human and agent workstreams, where every acceptance decision has to trace
> back to a source document. Chat threads don't give you that trace. This does.
>
> The numbers, split honestly: on this five-document, eleven-page packet, the agent pass costs
> between half a cent and under a cent and lands in two to seven seconds. An analyst finding
> the same quotes by hand is twenty to forty minutes — that's my estimate, not a measurement.
> Either way, the person stops searching and starts deciding."

---

## Beat 2 — How it was built, incl. Nexus with a coding agent (~40s)

**Screen:** switch to the GitHub repo tab. Show README top, then the Actions tab (green runs),
then the test list if quick.

**Say:**
> "I built this with an AI coding crew: Hermes Agent, routed through Fireworks Nexus Auto,
> was my build-time pair — it planned the schema, wrote the store, the API, and the tests
> with me reviewing every commit. The repo is public: 44 test files, 397 tests, CI green on
> every push, and the app's own runtime inference ALSO goes through Nexus Auto, server-side,
> open-weight models only.
>
> The stack: Next.js, Postgres on Supabase, no ORM, and a deterministic evidence checker —
> more on that in a second."

---

## Beat 3 — Working demo with real input on screen (~90s)

**Screen:** landing tab → click "Open the live demo Space View →".

**Say while the view loads:**
> "This is a real seeded evaluation — a fictional vendor, Northstar Data Systems. No login:
> the guest view is public read-only. And anyone can go from guest to their own workspace at
> /signup — self-serve, no invite, straight into the owner console. A new account gets eight
> one-time recovery codes, so a forgotten password is recoverable without email. From there
> the whole loop is in the browser: create an agent, issue its mandate, run it, then submit,
> verify, accept or send back — I walked that cold on a fresh account before recording."

**Screen:** point at the blocked banner, then the Agent activity panel.

**Say:**
> "One required task is blocked by an unresolved dependency — the vendor packet never
> disclosed an incident-notification window, so a cross-space request was opened and the
> downstream task is blocked until it's resolved. That's the coordination layer: requests,
> dependencies, and a task state machine that refuses illegal transitions.
>
> And here's the agent layer, running live on Fireworks Nexus Auto: every execution shows
> the model that actually served the call, the latency, the provider-reported cost. Three
> different open models have served this goal so far — the router picks per call because the
> app always requests 'auto'."

**Screen:** click "Run the agent now" yourself. Watch the button go pending, then the new
card appear at the top of the feed (the 2-second polling picks it up).

**Say while it runs (~6 seconds — let it breathe, this is the money shot):**
> "And this button isn't a canned demo. Clicking it triggers a real Nexus Auto inference
> call right now — you can see the cost is under a cent, the serving model appears with the
> result… and the deterministic checker verified every evidence anchor against the document
> pages — a quote only counts if it occurs verbatim on the page it cites. Nothing is
> auto-accepted: acceptance stays a human decision."

**Screen:** point at the newest card once it lands (model, cost, verification chip).

**Say:**
> "The first recorded run actually FAILED verification: one criterion was uncovered and one
> quote was paraphrased, so it went back for revision instead of being accepted. The system
> keeps that failure on the record — you can still see it in the feed. Runs two and three
> passed three out of three and were accepted."

**Screen:** switch to the dossier tab. Scroll through executive summary → criteria quotes →
unresolved → human decisions.

**Say:**
> "And this is the part I care about most: the decision dossier. It composes ONLY from
> accepted versions — plus an explicit list of what is still unresolved: open requests,
> blocked tasks, pending decisions. Every criterion shows the exact quote, the document, and
> the page number it came from. It says plainly that structural verification doesn't certify
> truth — the final decision stays human. That honesty is the product."

**Screen:** back to the repo tab briefly.

**Say:**
> "Live demo, public repo, CI, honest limits — all linked from the README."

---

## Beat 4 — "My favorite feature about Fireworks Nexus is…" (~20s)

**Screen:** stay on the repo or the dossier (calm frame, your face in the corner camera).

**Say:**
> "My favorite feature about Fireworks Nexus is the Auto router. One endpoint, model 'auto',
> and it picks the right open-weight model per call. The same due-diligence request in this
> demo was served by two different open models on different runs — both returned clean
> structured output, both cost a fraction of a cent. I never had to pick a model or manage a
> fallback; the router just handled it, and the savings dashboard shows it.
>
> SpaceCoord: coordination and assurance for human-agent work. Thanks for watching."

---

## After recording

- Watch it back once: check audio levels, no dead air over 3s, no secrets on screen.
- HackerSquad: wait for processing, select the recording, **Submit for judging**, screenshot
  the submission receipt (timestamped copy).
- The live links must stay up through judging; do not re-seed the demo world after recording
  unless you re-verify the same pages.
