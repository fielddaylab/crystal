// Runtime smoke test for the OGD 1.0 logger port.
//
//   node test/ogdlog.smoke.js        (run `make bundle` first)
//
// Loads the real built bundle (src/utils/ogdlog.bundle.js) with a minimal
// browser stub, logs Crystal Cave's real events exactly as the game does, and asserts
// the request the logger would send. No network call is made: XMLHttpRequest.send
// is intercepted, so this does not depend on the logging server being reachable.
//
// The endpoint and schema version are NOT overridden by this port, so this test
// asserts the package's own shipped defaults, read from the package rather than
// hardcoded here. If upstream repoints the default, this test follows it.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const sent = [];

class FakeXHR {
    constructor() { this.readyState = 0; this.status = 0; this.responseText = ""; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers = Object.assign(this.headers || {}, { [k]: v }); }
    send(body) { sent.push({ method: this.method, url: this.url, headers: this.headers, body }); }
}
FakeXHR.DONE = 4;

const sandboxBase = {
    console, setTimeout, clearTimeout,
    XMLHttpRequest: FakeXHR,
    TextEncoder,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    performance: { now: () => 1234.5 },
    navigator: { userAgent: "node-smoke-test" },
    Date, Math, JSON, encodeURIComponent, URLSearchParams,
};

const bundle = path.join(__dirname, "..", "src", "utils", "ogdlog.bundle.js");
if (!fs.existsSync(bundle)) {
    console.error("missing " + bundle + " -- run `make bundle` first");
    process.exit(1);
}

const sandbox = Object.assign({}, sandboxBase, {
    // A valid study player_id, so the batch asserted below is the one a real
    // study participant produces: player_id and player_history both populated.
    location: { search: "?player_id=a123", replace: () => {} },
    document: { cookie: "" },
});
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(bundle, "utf8"), sandbox);

const { OGDLogger, OGDEvents, CrystalEvents, slog } = sandbox;

// The shipped defaults this port inherits, read out of the package's own
// LogConsts.js. Parsed as text rather than require()d: the package is ESM with
// extensionless internal imports, so Node cannot load that file directly.
const constsSrc = fs.readFileSync(
    path.join(__dirname, "..", "node_modules", "opengamedata-log-js", "src", "LogConsts.js"), "utf8");
const endpointMatch = constsSrc.match(/export const OGDLogEndpoint\s*=\s*"([^"]+)"/);
if (!endpointMatch) throw new Error("could not read the default endpoint from the package's LogConsts.js");
const DEFAULT_ENDPOINT = endpointMatch[1];
const DEFAULT_SCHEMA = (constsSrc.match(/V1_0\s*:\s*"([^"]+)"/) || [])[1];
if (!DEFAULT_SCHEMA) throw new Error("could not read the default schema version from the package");

let failures = 0;
function check(cond, label) {
    if (cond) { console.log("  ok   " + label); }
    else { console.log("  FAIL " + label); failures++; }
}

check(!!OGDLogger, "bundle exposes window.OGDLogger");
check(!!OGDEvents, "bundle exposes window.OGDEvents");
check(!!CrystalEvents, "bundle exposes window.CrystalEvents");
check(typeof slog === "function", "bundle exposes the drop-in window.slog constructor");

check(Object.values(CrystalEvents).every(e => typeof e.id === "number"),
      "every mapped event carries a numeric event_id (no undefined OGDEvents path)");

// --- player_id study behaviour (game behaviour, not logging) ---
// A valid id must match /^([a-zA-Z][0-9]{3})$/; anything else redirects the
// browser to the study page. Re-run the constructor in a fresh sandbox for each
// case so module-level state in the package cannot leak between them.
function runWithSearch(search) {
    const redirects = [];
    const box = Object.assign({}, sandboxBase, {
        location: { search, replace: (u) => redirects.push(u) },
        document: { cookie: "" },
    });
    box.window = box; box.globalThis = box;
    vm.createContext(box);
    vm.runInContext(fs.readFileSync(bundle, "utf8"), box);
    const lg = new box.slog("CRYSTAL", 3);
    return { redirects, userId: lg.player_id };
}

const good = runWithSearch("?player_id=a123");
check(good.redirects.length === 0, "valid player_id (a123) does not redirect");
check(good.userId === "a123", "valid player_id is kept and passed to the logger");

const bad = runWithSearch("?player_id=nope");
check(bad.redirects.length === 1 &&
      bad.redirects[0] === "https://fielddaylab.wisc.edu/studies/crystal",
      "invalid player_id redirects to the study page (preserved game behaviour)");
check(bad.userId === null, "invalid player_id is cleared");

const none = runWithSearch("");
check(none.redirects.length === 0, "absent player_id does not redirect");

// exactly how src/game.js constructs it: new slog("CRYSTAL", 3)
const mySlog = new slog("CRYSTAL", 3);
check(mySlog.logger.getSchemaVersion() === DEFAULT_SCHEMA,
      "schema version is the package default (" + DEFAULT_SCHEMA + "), not overridden");

// The real call sites, with their real payload shapes.
mySlog.log({ level: 1, event: "BEGIN", event_data_complex: JSON.stringify({ 0: true }) });
mySlog.log({ level: 1, event: "CUSTOM", event_custom: 1,
    event_data_complex: JSON.stringify({ event_custom: "MOLECULE_RELEASE", molecule: "H2O", position: { x: 2, y: 5 },
        startStability: 0.412, endStability: 0.571 }) });
mySlog.log({ level: 1, event: "CUSTOM", event_custom: 2,
    event_data_complex: JSON.stringify({ event_custom: "MOLECULE_ROTATE", degrees: 90 }) });
mySlog.log({ level: 1, event: "CUSTOM", event_custom: 3,
    event_data_complex: JSON.stringify({ event_custom: "QUESTION_ANSWER", question: 2, answer: "b" }) });
mySlog.log({ level: 1, event: "CUSTOM", event_custom: 5,
    event_data_complex: JSON.stringify({ event_custom: "MUSEUM_CLOSE" }) });
mySlog.log({ level: 1, event: "CUSTOM", event_custom: 6,
    event_data_complex: JSON.stringify({ event_custom: "CLEAR_BTN_PRESS" }) });
mySlog.log({ level: 1, event: "CUSTOM", event_custom: 7,
    event_data_complex: JSON.stringify({ event_custom: "BACK_TO_MENU" }) });
mySlog.log({ level: 1, event: "COMPLETE", event_data_complex: JSON.stringify({ stability: 0.87 }) });
mySlog.flush();

check(sent.length === 1, "logger produced exactly one batched request");
const req = sent[0];
const params = new URLSearchParams(req.body);
const events = JSON.parse(Buffer.from(params.get("data"), "base64").toString("utf8"));
const url = new URL(req.url);

check(req.method === "POST", "POSTs");
check(url.searchParams.get("game_id") === "CRYSTAL", "game_id=CRYSTAL");
check(params.get("log_version") === "1", "log_version sent as a session form field");
check(params.get("session_id") && params.get("session_id").length === 17, "17-digit session_id");
check(JSON.stringify(events.map(e => e.event_name)) ===
      JSON.stringify(["BEGIN","MOLECULE_RELEASE","MOLECULE_ROTATE","QUESTION_ANSWER","MUSEUM_CLOSE","CLEAR_BTN_PRESS","BACK_TO_MENU","COMPLETE"]),
      "event names preserved from the simplelog era (CUSTOM resolved to its real name)");
check(events.every(e => typeof e.event_id === "number"), "every event carries a numeric event_id");
check(events.every(e => "event_data" in e), "every event carries event_data (log.php rejects v1.0 events without it)");
check(events.every(e => "game_segment" in e), "game_segment carries the level");
check(events.every(e => "session_sequence_index" in e), "session_sequence_index present");

// The package serialises event_data to a JSON string on the wire, so parse it
// back before inspecting the payload.
const dataOf = (e) => typeof e.event_data === "string" ? JSON.parse(e.event_data) : (e.event_data || {});
check(events.every(e => !("level" in dataOf(e))), "level moved out of event_data into game_segment");
check(JSON.parse(dataOf(events[1]).event_data_complex).molecule === "H2O",
      "original event_data_complex payload preserved verbatim");
check(events.length === 8, "all eight events in the batch");

// --- OGD 1.0 enrichment -----------------------------------------------------
// game_state and player_history are derived inside the shim from payloads the
// game already sends, so these assert the derivation, not just the presence.
const stateOf = (e) => typeof e.game_state === "string" ? JSON.parse(e.game_state) : (e.game_state || {});

check(events.every(e => "game_state" in e), "every event carries game_state");
check(events.every(e => {
    const s = stateOf(e);
    return typeof s.stab === "number" && typeof s.nmol === "number";
}), "game_state is exactly the two scalars {stab, nmol}");
check(events.every(e => Object.keys(stateOf(e)).length === 2),
      "game_state carries no extra fields (bloat guard)");

// game_state describes the instant BEFORE the event: the first event of the
// session must therefore still show the initial board.
check(stateOf(events[0]).nmol === 0 && stateOf(events[0]).stab === 0,
      "game_state on the first event is the pre-event state (empty board)");
// MOLECULE_RELEASE carries endStability 0.571 and is followed by a rotate, so
// the rotate's pre-event state must show the stability the release ended at.
check(stateOf(events[2]).stab === 0.571,
      "game_state.stab on MOLECULE_ROTATE is the stability the previous release ended at");
check(stateOf(events[2]).nmol === 1,
      "game_state.nmol counts the molecule placed by the previous release");
// CLEAR_BTN_PRESS resets the board, so the event after it sees nmol back at 0.
const clearIdx = events.findIndex(e => e.event_name === "CLEAR_BTN_PRESS");
check(clearIdx > 0 && stateOf(events[clearIdx + 1]).nmol === 0,
      "game_state.nmol returns to 0 after CLEAR_BTN_PRESS");

// player_history rides as a once-per-POST session form field, not per event.
check(params.get("player_history") !== null,
      "player_history is sent as a session form field");
const hist = JSON.parse(params.get("player_history"));
check(typeof hist.lv === "number" && typeof hist.st === "number" &&
      Object.keys(hist).length === 2,
      "player_history is exactly the two counters {lv, st}");

// player_id: the game's existing URL param feeds the v1.0 schema element
// directly rather than being duplicated into game_state or event_data.
check(params.get("player_id") === "a123",
      "the game's player_id URL param feeds the v1.0 player_id element");
check(events.every(e => !("player_id" in stateOf(e))),
      "player_id is NOT duplicated into game_state");
check(events.every(e => !("player_id" in dataOf(e))),
      "player_id is NOT duplicated into event_data");

// game_configuration was measured and deliberately dropped: Crystal has no
// developer-set simulation parameters, so it would ship an empty {} per POST.
check(params.get("game_configuration") === null,
      "game_configuration is not sent (measured at +3.04% for an empty object)");

// The README documents an event_id per event. Assert the documented codes match
// the bundle, so the table cannot silently drift from the standard.
const README_IDS = {
    BEGIN: 3100, COMPLETE: 3101, MOLECULE_RELEASE: 4101, MOLECULE_ROTATE: 4105,
    CLEAR_BTN_PRESS: 4001, QUESTION_ANSWER: 2118, MUSEUM_CLOSE: 2102, BACK_TO_MENU: 1200,
};
check(Object.entries(README_IDS).every(([n, id]) => CrystalEvents[n] && CrystalEvents[n].id === id),
      "every event_id matches the code documented in README.md");
check(events.every(e => README_IDS[e.event_name] === e.event_id),
      "the event_ids on the wire match the README table");
// ----------------------------------------------------------------------------

// Endpoint must be whatever the module ships with -- this port sets no override.
check(url.origin + url.pathname === DEFAULT_ENDPOINT,
      "endpoint is the package default (" + DEFAULT_ENDPOINT + "), not overridden by the game");

console.log(failures === 0 ? "\nPASS" : "\n" + failures + " FAILURE(S)");
process.exit(failures === 0 ? 0 : 1);
