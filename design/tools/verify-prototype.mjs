#!/usr/bin/env node
/* ============================================================================
   SpaceCoord prototype verifier — design/tools/verify-prototype.mjs
   Run:  npm i jsdom   (anywhere)
         JSDOM_PATH=<that dir>/node_modules/jsdom node design/tools/verify-prototype.mjs
   Or:   node design/tools/verify-prototype.mjs   (if jsdom resolvable from here)
   Checks (see docs/implementation/18-space-view-storyboard.md §9):
     1. HTML parses + inline scripts execute with zero errors (jsdom/parse5)
     2. Zero external network references (http/https except the SVG xmlns
        namespace identifier inside the watermark data-URI; no src/href/link/
        @import/fetch/XHR)
     3. All 12 demo steps are represented in the prototype (control bar,
        per-step screen renders, per-step content markers)
     4. Every metric display carries numerator/denominator + definition +
        freshness (data-num/data-den attributes + rendered text)
     5. tokens.css and the prototype's inline token block are in sync
     6. Mock watermark discipline (DEMO MOCK — FICTIONAL VENDOR everywhere,
        no standalone APPROVED badge)
     7. Every #/ route referenced exists in the ROUTES registry
     8. Numeric sanity: for EVERY step 0-12 and every rendered metric card
        (space-view Health tab + Overview), the card text and its data-num/
        data-den attributes contain no 'NaN', 'Infinity' or 'undefined' —
        non-finite aggregates must render as an em-dash placeholder (doc 18 §5)
   Exit code 0 = all checks pass.
   ========================================================================== */
import { createRequire } from "module";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
const protoPath = join(here, "..", "prototype.html");
const tokensPath = join(here, "..", "tokens.css");
const SRC = readFileSync(protoPath, "utf8");
const TOKENS = readFileSync(tokensPath, "utf8");

const require = createRequire(import.meta.url);
let JSDOM, VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = require(process.env.JSDOM_PATH || "jsdom"));
} catch (e) {
  console.error("jsdom not found. Install it and set JSDOM_PATH, e.g.:");
  console.error("  npm i jsdom && JSDOM_PATH=$PWD/node_modules/jsdom node design/tools/verify-prototype.mjs");
  process.exit(2);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0, passes = 0;
const results = [];
function check(name, ok, detail) {
  if (ok) { passes++; results.push(["PASS", name, detail || ""]); }
  else { failures++; results.push(["FAIL", name, detail || ""]); }
}

/* ---- 2. external network references (static scan, before loading anything) -- */
const urlMatches = SRC.match(/https?:\/\/[^\s"'<>)]+/g) || [];
const allowed = u => u.startsWith("http://www.w3.org/2000/svg"); // SVG namespace id, never fetched
const badUrls = urlMatches.filter(u => !allowed(u));
check("zero external network references", badUrls.length === 0,
  badUrls.length ? "found: " + badUrls.join(", ") : urlMatches.length + " URL-shaped strings, all SVG-xmlns namespace identifiers (data-URI watermark)");
const netPatterns = [
  [/<link\b/i, "<link> to external resource"],
  [/@import\b/, "CSS @import"],
  [/\bfetch\s*\(/, "fetch() call"],
  [/XMLHttpRequest/, "XMLHttpRequest"],
  [/\ssrc=["']/i, "src= attribute (external load)"],
  [/\bcrossorigin\b/i, "crossorigin attribute"],
  [/\bintegrity=/i, "SRI attribute"]
];
for (const [re, label] of netPatterns) check("no " + label, !re.test(SRC));

/* ---- 5. tokens sync ---------------------------------------------------------- */
function tokenMap(text) {
  const m = {};
  for (const match of text.matchAll(/--sc-[a-z0-9-]+\s*:\s*([^;]+);/g)) {
    m[match[0].split(":")[0].trim()] = match[1].replace(/\s+/g, "").replace(/\/\*.*?\*\//g, "").trim();
  }
  return m;
}
const tk = tokenMap(TOKENS), tp = tokenMap(SRC);
const missing = Object.keys(tk).filter(k => !(k in tp));
const differing = Object.keys(tk).filter(k => k in tp && tk[k] !== tp[k]).map(k => `${k}: tokens.css=${tk[k]} prototype=${tp[k]}`);
check("tokens.css mirrored 1:1 in prototype", missing.length === 0 && differing.length === 0,
  missing.length ? "missing in prototype: " + missing.join(", ") : differing.length ? differing.join("; ") : Object.keys(tk).length + " tokens identical (whitespace-normalized)");

/* ---- 6. watermark discipline --------------------------------------------------- */
const dmCount = (SRC.match(/DEMO MOCK/g) || []).length;
const fvCount = (SRC.match(/FICTIONAL/g) || []).length;
check("DEMO MOCK labelling pervasive", dmCount >= 8, dmCount + " occurrences");
check("FICTIONAL labelling pervasive", fvCount >= 8, fvCount + " occurrences");
check("no standalone APPROVED badge anywhere", !/\bAPPROVED\b/.test(SRC));

/* ---- 7. routes referenced exist -------------------------------------------------- */
const routesMatch = SRC.match(/const ROUTES = \[([^\]]+)\]/);
const ROUTES = routesMatch ? routesMatch[1].split(",").map(s => s.trim().replace(/"/g, "")).filter(Boolean) : [];
const hrefs = new Set();
for (const m of SRC.matchAll(/href=['"]#\/([a-z-]+)[/'"]/g)) hrefs.add(m[1]);
for (const m of SRC.matchAll(/screen: ['"]#\/([a-z-]+)\//g)) hrefs.add(m[1]);
const badRoutes = [...hrefs].filter(h => !ROUTES.includes(h));
check("all #/ routes exist in ROUTES registry", ROUTES.length >= 13 && badRoutes.length === 0,
  "routes: " + ROUTES.join(", ") + (badRoutes.length ? " · unknown: " + badRoutes.join(", ") : " · all " + hrefs.size + " referenced routes resolve"));

/* ---- 3. STEPS table static sanity ------------------------------------------------ */
const stepScreens = {};
for (const m of SRC.matchAll(/\{ n: (\d+), id: "[a-z+-]+", title: "([^"]+)", screen: "(#\/[^"]+)",\s*\n\s+judgeSees:/g)) stepScreens[+m[1]] = { title: m[2], screen: m[3] };
check("STEPS defines 12 numbered steps (1..12) + step 0", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].every(n => stepScreens[n]),
  Object.keys(stepScreens).map(n => n + "→" + stepScreens[n].screen).join(" "));

/* ---- 1. load with jsdom: parse + execute ------------------------------------------- */
const scriptErrors = [];
const vc = new VirtualConsole();
vc.on("jsdomError", e => { if (!/not implemented/i.test(String(e.message))) scriptErrors.push(String(e.message) + (e.detail ? " :: " + e.detail : "")); });
vc.on("error", (...a) => scriptErrors.push(a.join(" ")));
const dom = await JSDOM.fromFile(protoPath, { runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: vc });
const win = dom.window, doc = win.document;
await waitForRender(450); // initial simulated-fetch render (polls past timer lag)
check("HTML parses and scripts execute without errors", scriptErrors.length === 0,
  scriptErrors.slice(0, 3).join(" | ") || "parse5 parse + both inline scripts ran clean");
check("DOM rendered (view host populated)", (doc.querySelector("#viewHost") || {}).innerHTML?.length > 200,
  (doc.querySelector("#viewHost") || {}).innerHTML?.length + " chars in #viewHost");
check("watermark layer + persistent mock badge present",
  !!doc.querySelector(".wm-layer") && /DEMO MOCK — FICTIONAL VENDOR/.test(doc.querySelector(".mock-badge").textContent));

/* helpers -------------------------------------------------------------------------- */
/* The prototype's simulated fetch swaps the skeleton for content on a 230ms jsdom
   timer; under load that timer can fire later than a fixed sleep suggests. Poll
   until the top-level skeleton (the #viewHost-leading "loading view from durable
   projection" line — no real view starts with it) is gone, max ~2.5s. A view that
   genuinely never renders still fails the content checks after the poll expires;
   this only prevents slow-but-correct renders from being mistaken for missing
   content. */
function viewIsSkeleton() {
  const first = (doc.querySelector("#viewHost") || {}).firstElementChild;
  return !!first && first.classList.contains("muted") && /loading view from durable projection/.test(first.textContent || "");
}
async function waitForRender(settle) {
  await sleep(settle);
  for (let i = 0; i < 100 && viewIsSkeleton(); i++) await sleep(25);
}
async function nav(hash) { win.location.hash = hash; await waitForRender(340); }
async function gotoStep(n) {
  const dot = doc.querySelector(`.step-dot[data-n="${n}"]`);
  if (!dot) { check("step dot " + n, false, "not found"); return; }
  dot.click(); await sleep(80);
}
const host = () => doc.querySelector("#viewHost").innerHTML;
const control = () => doc.querySelector("#controlBar").innerHTML;

/* ---- 3+4. the 12-step live run, screen by screen ---------------------------------- */
const stepExpect = {
  1: { screen: "#/goal-new", must: ["Goal Space setup", "Create Goal Space", "definition-of-done"] },
  2: { screen: "#/spaces", must: ["Source Spaces", "Requirements", "Decision Dossier", "mandate"] },
  3: { screen: "#/space/space-02-dd", must: ["northstar-company-overview.pdf", "northstar-service-terms.pdf"], mustNot: ["northstar-data-retention-addendum"] },
  4: { screen: "#/space/space-02-dd", must: ["exec-01", "configured-fireworks-model", "1,265/4,000"] },
  5: { screen: "#/contributions/ver-01", must: ["IMMUTABLE", "in review", "sha256:9f31…c8a5"] },
  6: { screen: "#/space-view", must: ["CRQ-0042", "T-201", "Security &amp; Privacy Review is blocked", "dep-201"] },
  7: { screen: "#/inbox", must: ["acknowledged", "6m 07s", "13:37:14Z", "n=1"] },
  8: { screen: "#/inbox", must: ["responded", "13:44:52Z"], then: ["#/space/space-02-dd", ["northstar-data-retention-addendum.pdf", "WITHHELD→HUMAN-SUPPLIED"]] },
  9: { screen: "#/contributions/ver-02", must: ["document_quote", "thirty (30) calendar days", "vr-01", "PASS", "IMMUTABLE", "sha256:7b52…d9b6"], then: ["#/contributions", ["superseded", "ver-01", "ver-02"]] },
  10: { screen: "#/trace/TR-0042", must: ["coordination.resolved", "dependency.satisfied", "task.unblocked", "24m 13s"] },
  11: { screen: "#/contributions/ver-02", must: ["vr-02", "4 of 5", "Human decision", "Sign in to accept"] },
  12: { screen: "#/contributions/ver-02", must: ["HUMAN DECISION — accepted", "S. Reyes", "14:05:12Z"] }
};
for (let n = 1; n <= 12; n++) {
  await gotoStep(n);
  const stepOk = new RegExp("Step " + n + "/12").test(control());
  await nav(stepExpect[n].screen);
  const h = host();
  let missing = stepExpect[n].must.filter(s => !h.includes(s));
  let leaked = (stepExpect[n].mustNot || []).filter(s => h.includes(s));
  check("step " + n + "/12 represented (" + stepScreens[n].title + ")",
    stepOk && missing.length === 0 && leaked.length === 0,
    "screen " + stepExpect[n].screen + (missing.length ? " · missing: " + missing.join(", ") : "") + (leaked.length ? " · LEAKED (must not appear): " + leaked.join(", ") : ""));
  if (stepExpect[n].then) {
    await nav(stepExpect[n].then[0]);
    const h2 = host();
    const miss2 = stepExpect[n].then[1].filter(s => !h2.includes(s));
    check("step " + n + " secondary surface (" + stepExpect[n].then[0] + ")", miss2.length === 0, miss2.length ? "missing: " + miss2.join(", ") : "ok");
  }
}

/* step 12 dossier */
await gotoStep(12); await nav("#/dossier");
const dos = host();
check("step 12 dossier: explicit gap carried, human decisions named",
  dos.includes("not evidenced") && dos.includes("HUMAN DECISION RECORDED") && dos.includes("R. Okafor") && dos.includes("security_assurance"),
  "dossier renders criteria table + human decisions + limitations");

/* ---- 4. metric anatomy at multiple steps ------------------------------------------- */
async function metricCheck(step) {
  await gotoStep(step); await nav("#/space-view");
  const healthTab = doc.querySelector("[data-action='tab'][data-tab='health']");
  if (healthTab) { healthTab.click(); await sleep(120); }
  const h = host();
  const ids = ["ack-latency", "blocked-duration", "evidence-completeness"];
  const problems = [];
  for (const id of ids) {
    const el = doc.querySelector(".stat[data-metric='" + id + "']");
    if (!el) { problems.push(id + ": card missing"); continue; }
    const t = el.textContent;
    if (!el.dataset.num || !el.dataset.den) problems.push(id + ": no data-num/data-den");
    if (!/ of /.test(t)) problems.push(id + ": no denominator text");
    if (!/Definition/.test(t)) problems.push(id + ": no definition");
    if (!/as of/.test(t)) problems.push(id + ": no freshness");
    if (!/n=/.test(t)) problems.push(id + ": no sample size");
  }
  check("step " + step + ": 3 live metrics carry num/den + definition + freshness + sample size", problems.length === 0, problems.join("; ") || "all three metric cards complete");
  return h;
}
const h6 = await metricCheck(6);
const h12 = await metricCheck(12);
check("step 6 health values honest (3/5 completeness, block ongoing, no ack yet)",
  h6.includes("3/5") && h6.includes("ongoing") && h6.includes("no acknowledgements yet"), "");
check("step 12 health values honest (4/5, 6m 07s ack, resolved 24m 13s, gap named)",
  h12.includes("4/5") && h12.includes("6m 07s") && h12.includes("24m 13s") && h12.includes("security_assurance"), "");

/* overview metric cards too */
await nav("#/overview");
const ov = host();
check("overview metric cards carry denominators",
  /of 3 submitted artifact versions|of 1 submitted|of 2 submitted/.test(ov) && /of 5 mandatory criteria/.test(ov) && /Definition/.test(ov), "");

/* ---- 8. numeric sanity sweep: every step 0-12, every metric card ------------------ */
/* A card's aggregate may be legitimately withheld (em-dash until n>=3), but no
   card may ever render a non-finite artifact of computation: 'NaN', 'Infinity'
   or 'undefined' in the card text or its data-num/data-den attributes fails. */
const BAD_NUM = /NaN|Infinity|undefined/i;
async function numericSanitySweep() {
  const problems = [];
  let cardChecks = 0;
  const surfaces = [["space-view health", "#/space-view", true], ["overview", "#/overview", false]];
  for (let n = 0; n <= 12; n++) {
    await gotoStep(n);
    for (const [label, hash, wantHealth] of surfaces) {
      await nav(hash);
      if (wantHealth) {
        const tab = doc.querySelector("[data-action='tab'][data-tab='health']");
        if (tab) { tab.click(); await sleep(120); }
      }
      for (const el of doc.querySelectorAll(".stat")) {
        cardChecks++;
        const t = (el.textContent || "") + " [data-num=" + el.dataset.num + " data-den=" + el.dataset.den + "]";
        const hit = t.match(BAD_NUM);
        if (hit) problems.push("step " + n + " " + label + " · " + (el.dataset.metric || "?") + " renders '" + hit[0] + "'");
      }
    }
  }
  check("numeric sanity: no metric card renders NaN/Infinity/undefined at any step 0-12",
    problems.length === 0 && cardChecks >= 60,
    problems.length ? problems.slice(0, 5).join(" | ") : cardChecks + " metric-card renders swept across steps 0-12 (space-view health + overview) — all values finite or explicitly withheld (em-dash)");
  return problems;
}
const sanityProblems = await numericSanitySweep();

/* ---- guest-first + actor gating ------------------------------------------------------ */
await gotoStep(6); await nav("#/inbox");
check("guest sees sign-in prompt instead of actions (value before identity)",
  host().includes("Sign in to acknowledge"), "");
await gotoStep(11); await nav("#/contributions/ver-02");
const sel = doc.querySelector("#actorSelect");
sel.value = "agentdd";
sel.dispatchEvent(new win.Event("change", { bubbles: true }));
await sleep(120);
check("agent principal visibly denied acceptance (mandate boundary)",
  /denied by mandate \(acceptance\.decide\)/.test(host()) || host().includes("Human principal required"), "");
sel.value = "guest"; sel.dispatchEvent(new win.Event("change", { bubbles: true })); await sleep(60);

/* ---- empty + error states gallery ----------------------------------------------------- */
await gotoStep(0); await nav("#/overview");
check("step 0: designed empty state (teaches next action)", host().includes("No Goal Space yet") && host().includes("Create a Goal Space"), "");
await nav("#/states");
const st = host();
check("states gallery: loading/empty/error for every surface",
  st.includes("States gallery") && (st.match(/Empty — teaches/g) || []).length >= 11 && (st.match(/Error — recovers/g) || []).length >= 11 && (st.match(/simulated fetch/g) || []).length >= 11,
  "11 surfaces × 3 states rendered");

/* ---- trace + evidence anatomy ----------------------------------------------------------- */
await gotoStep(12); await nav("#/events");
check("event ledger view renders full durable feed with † footnote",
  host().includes("Event Ledger") && host().includes("goal.created") && host().includes("coordination.requested") && host().includes("document.ingested †") && host().includes("storyboard-proposed extension"), "");
await nav("#/design");
const dg = host();
check("design-system view renders tokens + status semantics + metric anatomy",
  dg.includes("Design system") && dg.includes("inspectable") && dg.includes("Status semantics") && dg.includes("Metric anatomy") && dg.includes("Watermark"), "");
await nav("#/trace/TR-0042");
const tr = host();
check("trace shows causal chain incl. human decision + new version + checks",
  tr.includes("coordination.requested") && tr.includes("artifact.version_created") && tr.includes("verification.passed") && tr.includes("acceptance.accepted") && tr.includes("document.ingested"), "");
check("trace shows elapsed durations since request", tr.includes("+6m") || /\+\d+m \d+s/.test(tr), "");
await nav("#/contributions/ver-02");
const ev = host();
check("evidence panel: quote + page + locator + scope note",
  ev.includes("page 1") && ev.includes("locator") && ev.includes("document_quote") && ev.includes("does not prove"), "");
check("immutable version badge + superseded history preserved",
  ev.includes("IMMUTABLE") && doc.querySelector("#viewHost").innerHTML.includes("sha256:7b52…d9b6"), "");

/* ---- report ----------------------------------------------------------------------------- */
console.log("\n=== SpaceCoord prototype verification ===");
for (const [status, name, detail] of results) console.log(status.padEnd(5) + name + (detail ? "  —  " + detail : ""));
console.log(`\n${passes} passed, ${failures} failed, ${results.length} total`);
process.exit(failures === 0 ? 0 : 1);
