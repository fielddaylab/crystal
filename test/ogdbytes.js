// Byte measurement for the OGD 1.0 enrichment round -- Crystal Cave.
//
//   node test/ogdbytes.js          (run `make bundle` first)
//   node test/ogdbytes.js --json   (machine-readable)
//
// Measures MEAN BYTES PER EVENT ON THE WIRE, baseline vs enriched, by capturing
// the ACTUAL POST bodies the real bundled logger sends. Nothing here is an
// estimate: every byte counted comes from a captured request body.
//
// Baseline  = the OGD1.0 branch HEAD shim, bundled fresh from
//             `git show OGD1.0:src/utils/ogdlog.entry.js` (event_id and
//             game_segment already present from the migration PR; game_state,
//             player_history and game_configuration unset).
// Enriched  = the working-tree shim, i.e. this round's plan as implemented.
//
// Building the baseline from git rather than toggling flags in the enriched shim
// is deliberate: it measures the two real artifacts against each other, so the
// number cannot drift as the implementation changes.
//
// WHY EVENTS ARE DRIVEN ONE PER TICK: the logger flushes on setTimeout(0), and
// in a browser each user action lands in its own task, so a POST usually carries
// ONE event. The per-POST session fields (player_history, game_configuration,
// player_id, platform...) are therefore paid per event in practice. Batching the
// whole session into one POST would badly understate their cost, so the harness
// reproduces the browser's timing instead.
"use strict";
const fs = require("fs");
const vm = require("vm");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.join(__dirname, "..");

// A real browser UA. The package copies navigator.userAgent into `platform`
// automatically, so a short fake UA would shrink the baseline and inflate the
// enrichment percentage.
const REAL_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const ENRICHED_BUNDLE = path.join(REPO, "src", "utils", "ogdlog.bundle.js");
if (!fs.existsSync(ENRICHED_BUNDLE)) {
    console.error("missing " + ENRICHED_BUNDLE + " -- run `make bundle` first");
    process.exit(1);
}

// Bundles the branch-head (pre-enrichment) shim to a temp file, so the baseline
// is the real previous artifact rather than a flag-toggled approximation.
function buildBaselineBundle() {
    const ref = process.env.OGD_BASELINE_REF || "OGD1.0";
    const rel = "src/utils/ogdlog.entry.js";
    const src = execFileSync("git", ["show", ref + ":" + rel], { cwd: REPO, maxBuffer: 1 << 24 });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ogdbase-"));
    // The entry must stay inside the repo: esbuild resolves the bare
    // "opengamedata-log-js" import relative to the entry file.
    const entry = path.join(REPO, "src", "utils", ".ogdlog.baseline.entry.js");
    const out = path.join(tmp, "baseline.bundle.js");
    fs.writeFileSync(entry, src);
    try {
        execFileSync("npx", ["esbuild", entry,
            "--bundle", "--format=iife", "--global-name=OGDLogBundle", "--target=es2017",
            "--alias:firebase/app=./src/utils/firebase-stub.js",
            "--alias:firebase/analytics=./src/utils/firebase-stub.js",
            "--outfile=" + out,
        ], { cwd: REPO, stdio: ["ignore", "ignore", "pipe"] });
    } finally {
        fs.unlinkSync(entry);
    }
    return out;
}

function makeSandbox(bundleSrc) {
    const sent = [];
    class FakeXHR {
        constructor() { this.readyState = 0; this.status = 200; this.responseText = ""; }
        open(m, u) { this.method = m; this.url = u; }
        setRequestHeader() {}
        send(body) {
            sent.push(body);
            // A real XMLHttpRequest assigns onreadystatechange AFTER send()
            // returns, so the 200 must be acknowledged on a later tick. Calling
            // it synchronously here would leave the logger's _flushing latched
            // true and silently capture only the first POST of the session.
            setTimeout(() => {
                this.readyState = 4;
                if (this.onreadystatechange) this.onreadystatechange();
            }, 0);
        }
    }
    FakeXHR.DONE = 4;
    const box = {
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout, clearTimeout,
        XMLHttpRequest: FakeXHR,
        TextEncoder,
        btoa: (s) => Buffer.from(s, "binary").toString("base64"),
        performance: { now: () => Date.now() },
        navigator: { userAgent: REAL_UA },
        Date, Math, JSON, encodeURIComponent, URLSearchParams,
        location: { search: "?player_id=a123", replace: () => {} },
        document: { cookie: "" },
    };
    box.window = box; box.globalThis = box;
    vm.createContext(box);
    vm.runInContext(bundleSrc, box);
    return { box, sent };
}

// ---------------------------------------------------------------------------
// REPRESENTATIVE SESSION, derived from src/scenes/gameplayScene.js call sites.
//
// Crystal Cave is a molecule-building puzzle: the player picks a level, drags
// and rotates molecules to raise a "stability" score, optionally clears the
// board, reads museum panels, and grows the crystal to finish the level.
//
// Per level: 1 BEGIN, 12 MOLECULE_RELEASE (log_drag_molecule), 8
// MOLECULE_ROTATE (log_rotate_molecule), 1 CLEAR_BTN_PRESS (log_clear_press),
// 1 COMPLETE (log_grow_press). Four levels played, plus 4 QUESTION_ANSWER
// (the four museum question call sites), 2 MUSEUM_CLOSE and 1 BACK_TO_MENU.
//
//   4 * (1 + 12 + 8 + 1 + 1) = 92, + 4 + 2 + 1 = 99 events.
// ---------------------------------------------------------------------------
const LEVELS = 4;
// levels[] has 9 entries (README: "The game has 9 levels, refered to in the logs
// as 0-8"), and log_level_begin()/log_grow_press() append one star field per
// level, so the BEGIN and COMPLETE payloads carry 9 of them.
const N_STARS = 9;

// Builds the session as a list of {name, make} steps. `make` returns the exact
// legacy log_data object the game's own logging functions assemble.
function buildSession() {
    const steps = [];
    for (let lv = 1; lv <= LEVELS; lv++) {
        steps.push({ kind: "BEGIN", level: lv, make: () => {
            const d = {};
            for (let i = 0; i < N_STARS; i++) d["stars_" + i] = i < lv ? 3 : 0;
            return { level: lv, event: "BEGIN", event_data_complex: JSON.stringify(d) };
        }});
        for (let i = 0; i < 12; i++) {
            steps.push({ kind: "MOLECULE_RELEASE", level: lv, make: () => ({
                level: lv, event: "CUSTOM", event_custom: 1,
                event_data_complex: JSON.stringify({
                    event_custom: "MOLECULE_RELEASE",
                    startPosition: { x: 412.5, y: 233.75 },
                    endPosition: { x: 507.25, y: 310.5 },
                    time: 1.284,
                    startStability: 0.412,
                    endStability: 0.571,
                }),
            })});
        }
        for (let i = 0; i < 8; i++) {
            steps.push({ kind: "MOLECULE_ROTATE", level: lv, make: () => ({
                level: lv, event: "CUSTOM", event_custom: 2,
                event_data_complex: JSON.stringify({
                    event_custom: "MOLECULE_ROTATE",
                    isStamp: false,
                    startRotation: 0,
                    endRotation: 90,
                    numRotations: 1,
                    startStability: 0.571,
                    endStability: 0.634,
                }),
            })});
        }
        steps.push({ kind: "CLEAR_BTN_PRESS", level: lv, make: () => ({
            level: lv, event: "CUSTOM", event_custom: 6,
            event_data_complex: JSON.stringify({
                event_custom: "CLEAR_BTN_PRESS", numTimesPressed: 1,
                numMolecules: 7, stability: 0.634,
            }),
        })});
        steps.push({ kind: "COMPLETE", level: lv, make: () => {
            const d = { stability: 0.871 };
            for (let i = 0; i < N_STARS; i++) d[i] = i <= lv ? 3 : 0;
            return { level: lv, event: "COMPLETE", event_data_complex: JSON.stringify(d) };
        }});
    }
    for (let i = 0; i < 4; i++) {
        steps.push({ kind: "QUESTION_ANSWER", level: LEVELS, make: () => ({
            level: LEVELS, event: "CUSTOM", event_custom: 3,
            event_data_complex: JSON.stringify({
                event_custom: "QUESTION_ANSWER", question: i + 1, answer: "b", correct: true,
            }),
        })});
    }
    for (let i = 0; i < 2; i++) {
        steps.push({ kind: "MUSEUM_CLOSE", level: LEVELS, make: () => ({
            level: LEVELS, event: "CUSTOM", event_custom: 5,
            event_data_complex: JSON.stringify({ event_custom: "MUSEUM_CLOSE", timeOpen: 14.2 }),
        })});
    }
    steps.push({ kind: "BACK_TO_MENU", level: LEVELS, make: () => ({
        level: LEVELS, event: "CUSTOM", event_custom: 7,
        event_data_complex: JSON.stringify({ event_custom: "BACK_TO_MENU" }),
    })});
    return steps;
}

// Per-field probes, applied to the BASELINE bundle so each field's cost is
// measured in isolation against the unenriched artifact.
//
//  game_state:         where the player is right now -- two small scalars the
//                      analyst otherwise cannot recover on a non-molecule event.
//  player_history:     cumulative progress not visible in a single session.
//  game_configuration: MEASURED AND REJECTED. Crystal has no developer-set
//                      simulation parameters, so this would ship a literal
//                      `{}` on every POST for zero information.
const PROBES = {
    game_state: (lg, st) => lg.setGameState({ stab: st.stability, nmol: st.numMolecules }),
    player_history: (lg, st) => lg.setUserId("a123", { lv: st.levelsDone, st: st.stars }),
    game_configuration: (lg) => lg.setGameConfiguration({}),
};

// The fields the shipped plan actually sends (game_configuration excluded).
const SHIPPED = ["game_state", "player_history"];

// Drives the representative session through one bundle. `probes` is only used
// for per-field attribution against the baseline bundle; the enriched bundle is
// driven with no probes at all, since it enriches itself.
function runSession(bundleSrc, probes) {
    const { box, sent } = makeSandbox(bundleSrc);
    const mySlog = new box.slog("CRYSTAL", 3);
    const steps = buildSession();
    const st = { stability: 0.412, numMolecules: 0, levelsDone: 0, stars: 0 };

    return steps.reduce((p, step) => p.then(() => {
        // keep the probe's simulated state moving, as the real game would
        if (step.kind === "MOLECULE_RELEASE") { st.numMolecules++; st.stability = 0.571; }
        if (step.kind === "MOLECULE_ROTATE") st.stability = 0.634;
        if (step.kind === "CLEAR_BTN_PRESS") { st.numMolecules = 0; }
        if (step.kind === "COMPLETE") { st.levelsDone++; st.stars += 3; st.stability = 0.871; }

        for (const f of probes) PROBES[f](mySlog.logger, st);
        mySlog.log(step.make());
        // two ticks: one for the logger's flush timer, one for the XHR ack
        return new Promise((r) => setTimeout(r, 0)).then(() => new Promise((r) => setTimeout(r, 0)));
    }), Promise.resolve()).then(() => {
        mySlog.flush();
        return new Promise((r) => setTimeout(r, 0));
    }).then(() => {
        const bytes = sent.reduce((n, b) => n + Buffer.byteLength(b, "utf8"), 0);
        const events = sent.reduce((n, b) => {
            const d = new URLSearchParams(b).get("data");
            return n + JSON.parse(Buffer.from(d, "base64").toString("utf8")).length;
        }, 0);
        return { bytes, events, posts: sent.length };
    });
}

async function main() {
    const baselineSrc = fs.readFileSync(buildBaselineBundle(), "utf8");
    const enrichedSrc = fs.readFileSync(ENRICHED_BUNDLE, "utf8");

    const baseline = await runSession(baselineSrc, []);
    const enriched = await runSession(enrichedSrc, []);

    // Sanity: the two bundles must describe the same session, or the comparison
    // is meaningless.
    if (baseline.events !== enriched.events) {
        console.error("baseline and enriched disagree on event count (" +
            baseline.events + " vs " + enriched.events + ") -- the shim is dropping events");
        process.exit(1);
    }

    // Per-field contribution: each field probed onto the baseline on its own.
    const perField = {};
    for (const f of Object.keys(PROBES)) {
        const r = await runSession(baselineSrc, [f]);
        perField[f] = r.bytes - baseline.bytes;
    }

    const delta = enriched.bytes - baseline.bytes;
    const pct = (delta / baseline.bytes) * 100;
    const out = {
        game: "CRYSTAL",
        session: {
            events: baseline.events, posts: baseline.posts,
            description: LEVELS + " levels x (1 BEGIN + 12 MOLECULE_RELEASE + 8 MOLECULE_ROTATE" +
                " + 1 CLEAR_BTN_PRESS + 1 COMPLETE) + 4 QUESTION_ANSWER + 2 MUSEUM_CLOSE + 1 BACK_TO_MENU",
        },
        baseline_bytes: baseline.bytes,
        enriched_bytes: enriched.bytes,
        delta_bytes: delta,
        delta_pct: Number(pct.toFixed(2)),
        baseline_bytes_per_event: Number((baseline.bytes / baseline.events).toFixed(1)),
        enriched_bytes_per_event: Number((enriched.bytes / enriched.events).toFixed(1)),
        per_field_bytes: perField,
        gate: pct < 20 ? "PASS (<20%)" : "FAIL (>=20%)",
    };

    if (process.argv.includes("--json")) {
        console.log(JSON.stringify(out, null, 2));
    } else {
        console.log("CRYSTAL -- OGD 1.0 enrichment, measured from captured POST bodies\n");
        console.log("  session:           " + out.session.events + " events in " + out.session.posts + " POSTs");
        console.log("                     " + out.session.description);
        console.log("  baseline:          " + out.baseline_bytes + " B  (" + out.baseline_bytes_per_event + " B/event)");
        console.log("  enriched:          " + out.enriched_bytes + " B  (" + out.enriched_bytes_per_event + " B/event)");
        console.log("  delta:             +" + out.delta_bytes + " B  (+" + out.delta_pct + "%)");
        console.log("\n  per-field contribution (added to baseline alone):");
        for (const [k, v] of Object.entries(perField)) {
            console.log("    " + k.padEnd(20) + "+" + v + " B  (+" +
                ((v / baseline.bytes) * 100).toFixed(2) + "%)" +
                (SHIPPED.includes(k) ? "   SHIPPED" : "   dropped"));
        }
        console.log("\n  20% gate: " + out.gate);
    }
    return pct < 20 ? 0 : 2;
}

main().then((c) => process.exit(c)).catch((e) => { console.error(e); process.exit(1); });
