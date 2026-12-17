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
    location: { search: "", replace: () => {} },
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
    event_data_complex: JSON.stringify({ event_custom: "MOLECULE_RELEASE", molecule: "H2O", position: { x: 2, y: 5 } }) });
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
check(events.every(e => "event_data" in e), "every event carries event_data (log.php rejects v1.0 events without it)");
check(events.every(e => "game_segment" in e), "game_segment is present on every event");
check(events.every(e => "session_sequence_index" in e), "session_sequence_index present");

// --- each event's ACTUAL code, paired by position AND name -----------------
// `typeof event_id === "number"` only catches an undefined OGDEvents path. Both
// this test and src/utils/ogdlog.entry.js read the SAME CrystalEvents map, so a
// wrong-but-valid mapping would satisfy a type check in both places and ship
// silently. Naming the expected enum path per event breaks that agreement: the
// test now states what each event MUST be rather than echoing whatever the map
// says. This matters most for Crystal, where the legacy numeric event_custom
// code (1, 2, 3, 5, 6, 7) is the ONLY thing the game sends -- resolveEvent()
// has to land on the right row, and only an explicit expectation proves it did.
// The name is asserted alongside the code so a reordering fails loudly instead
// of quietly checking the wrong row.
const EXPECTED_EVENTS = [
    ["BEGIN",            OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel],
    ["MOLECULE_RELEASE", OGDEvents.PlayerAction.PuzzleConstructedResponse.PlaceObjectValid],
    ["MOLECULE_ROTATE",  OGDEvents.PlayerAction.PuzzleConstructedResponse.EndRotateObject],
    ["QUESTION_ANSWER",  OGDEvents.NarrativeCommunication.Dialog.SubmitResponse],
    ["MUSEUM_CLOSE",     OGDEvents.NarrativeCommunication.Dialog.ExitDialog],
    ["CLEAR_BTN_PRESS",  OGDEvents.PlayerAction.UniversalPlayerActions.CancelSubmission],
    ["BACK_TO_MENU",     OGDEvents.Meta.MenuApplicationNavigation.OpenMainMenu],
    ["COMPLETE",         OGDEvents.Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel],
];
check(events.length === EXPECTED_EVENTS.length,
      "the batch holds exactly the " + EXPECTED_EVENTS.length + " events asserted below");
EXPECTED_EVENTS.forEach(([name, id], i) => {
    const e = events[i] || {};
    check(e.event_name === name && e.event_id === id,
          "events[" + i + "] is " + name + " carrying event_id " + id +
          " (got " + e.event_name + "/" + e.event_id + ")");
});

// --- literal pins: catch a silent upstream RENUMBERING ---------------------
// Every assertion above is expressed in enum paths, so it follows the package
// wherever it goes -- if opengamedata-log-js renumbered StartSegmentLevel, the
// game and this test would move together and nothing would fail, while every
// already-collected row in the database kept the old code. These literals are
// the only check that can see that happen. There is no documented code table in
// this repo's README.md to assert against, so the literal lives here with the
// enum it must equal named beside it.
// Verified against opengamedata-log-js 3.0.0-rc1 (package.json dependency).
check(OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel === 3100,
      "package code pin: Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel === 3100");
check(OGDEvents.Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel === 3101,
      "package code pin: Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel === 3101");
check(OGDEvents.PlayerAction.PuzzleConstructedResponse.PlaceObjectValid === 4101,
      "package code pin: PlayerAction.PuzzleConstructedResponse.PlaceObjectValid === 4101");
check(OGDEvents.PlayerAction.PuzzleConstructedResponse.EndRotateObject === 4105,
      "package code pin: PlayerAction.PuzzleConstructedResponse.EndRotateObject === 4105");
check(OGDEvents.NarrativeCommunication.Dialog.SubmitResponse === 2118,
      "package code pin: NarrativeCommunication.Dialog.SubmitResponse === 2118");
check(OGDEvents.NarrativeCommunication.Dialog.ExitDialog === 2102,
      "package code pin: NarrativeCommunication.Dialog.ExitDialog === 2102");
check(OGDEvents.PlayerAction.UniversalPlayerActions.CancelSubmission === 4001,
      "package code pin: PlayerAction.UniversalPlayerActions.CancelSubmission === 4001");
check(OGDEvents.Meta.MenuApplicationNavigation.OpenMainMenu === 1200,
      "package code pin: Meta.MenuApplicationNavigation.OpenMainMenu === 1200");

// The package serialises event_data to a JSON string on the wire, so parse it
// back before inspecting the payload.
const dataOf = (e) => typeof e.event_data === "string" ? JSON.parse(e.event_data) : (e.event_data || {});
const segOf = (e) => typeof e.game_segment === "string" ? JSON.parse(e.game_segment) : (e.game_segment || {});
check(events.every(e => !("level" in dataOf(e))), "level moved out of event_data into game_segment");
check(JSON.parse(dataOf(events[1]).event_data_complex).molecule === "H2O",
      "original event_data_complex payload preserved verbatim");
check(events.length === 8, "all eight events in the batch");

// --- payload VALUES, not just presence -------------------------------------
// Every log() call above passed level: 1, and the adapter must move it into the
// game segment rather than drop it. Asserting the VALUE (not just the key)
// proves the level the game set is the level that reaches the wire.
check(events.every(e => segOf(e).level === 1),
      "game_segment carries level 1 -- the level every log() call above set");

// The game's own payload must round-trip untouched through resolveEvent() and
// the event_data passthrough. These assert the exact values this test supplied.
check(JSON.parse(dataOf(events[0]).event_data_complex)["0"] === true,
      "BEGIN event_data round-trips its {0: true} completion payload");
const mol = JSON.parse(dataOf(events[1]).event_data_complex);
check(mol.molecule === "H2O" && mol.position.x === 2 && mol.position.y === 5,
      "MOLECULE_RELEASE event_data round-trips molecule=H2O at position {x:2, y:5}");
check(JSON.parse(dataOf(events[2]).event_data_complex).degrees === 90,
      "MOLECULE_ROTATE event_data round-trips degrees=90");
const qa = JSON.parse(dataOf(events[3]).event_data_complex);
check(qa.question === 2 && qa.answer === "b",
      "QUESTION_ANSWER event_data round-trips question=2, answer=\"b\"");
check(JSON.parse(dataOf(events[7]).event_data_complex).stability === 0.87,
      "COMPLETE event_data round-trips the final stability=0.87");

// Endpoint must be whatever the module ships with -- this port sets no override.
check(url.origin + url.pathname === DEFAULT_ENDPOINT,
      "endpoint is the package default (" + DEFAULT_ENDPOINT + "), not overridden by the game");

console.log(failures === 0 ? "\nPASS" : "\n" + failures + " FAILURE(S)");
process.exit(failures === 0 ? 0 : 1);
