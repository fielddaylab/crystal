// Entry point bundled to src/utils/ogdlog.bundle.js by `npm run build:log` (esbuild).
//
// Crystal loads its scripts as plain <script> tags, so the ES module package
// opengamedata-log-js cannot be imported by the game directly. This entry
// bundles it to an IIFE and re-publishes a `slog` constructor on window with
// the SAME signature the hand-rolled src/utils/simplelog.js had, so the call
// site in src/game.js (`window.mySlog = new slog("CRYSTAL", 3)`) and every
// mySlog.log(...) in src/scenes/gameplayScene.js keep working unchanged.
//
// This is a transport swap, not a redesign: event names and their payloads are
// exactly what the simplelog era sent. What changed is that each event now also
// carries a real numeric event_id from the OpenGameData event standard, and the
// request is built by the package rather than by hand.
//
// The logging endpoint and schema version are deliberately NOT set here: the
// module's shipped defaults are used as-is (per David's ruling, OGD1.0 migration).
import { OGDLogger, OGDEvents } from "opengamedata-log-js";

// Carried over verbatim from the simplelog call site: new slog("CRYSTAL", 3).
const LOG_VERSION = "1";

// Crystal's real events, mapped onto the OpenGameData event standard. Names are
// unchanged from the simplelog era so downstream queries keep matching; only
// the transport and the added numeric id are new. The legacy numeric
// event_custom codes are kept in the comments for traceability.
const CrystalEvents = Object.freeze({
    // event:"BEGIN" - a level starts
    BEGIN: {
        id: OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel,
        name: "BEGIN"
    },
    // event:"COMPLETE" - level finished, carries the final stability
    COMPLETE: {
        id: OGDEvents.Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel,
        name: "COMPLETE"
    },
    // event_custom:1 - player drops a molecule into place
    MOLECULE_RELEASE: {
        id: OGDEvents.PlayerAction.PuzzleConstructedResponse.PlaceObjectValid,
        name: "MOLECULE_RELEASE"
    },
    // event_custom:2 - player rotates a molecule
    MOLECULE_ROTATE: {
        id: OGDEvents.PlayerAction.PuzzleConstructedResponse.EndRotateObject,
        name: "MOLECULE_ROTATE"
    },
    // event_custom:3 - player answers a museum question
    QUESTION_ANSWER: {
        id: OGDEvents.NarrativeCommunication.Dialog.SubmitResponse,
        name: "QUESTION_ANSWER"
    },
    // event_custom:5 - the museum panel is closed
    MUSEUM_CLOSE: {
        id: OGDEvents.NarrativeCommunication.Dialog.ExitDialog,
        name: "MUSEUM_CLOSE"
    },
    // event_custom:6 - player presses the clear button
    CLEAR_BTN_PRESS: {
        id: OGDEvents.PlayerAction.UniversalPlayerActions.CancelSubmission,
        name: "CLEAR_BTN_PRESS"
    },
    // event_custom:7 - player returns to the menu
    BACK_TO_MENU: {
        id: OGDEvents.Meta.MenuApplicationNavigation.OpenMainMenu,
        name: "BACK_TO_MENU"
    }
});

// Fail loudly rather than shipping `event_id: undefined`: a mistyped OGDEvents
// path silently yields undefined.
for (const [key, evt] of Object.entries(CrystalEvents)) {
    if (typeof evt.id !== "number") {
        throw new Error("[crystal] CrystalEvents." + key + " has no numeric event_id");
    }
}

// Drop-in replacement for the old `slog` constructor.
function slog(app_id, app_version) {
    const self = this;

    // --- study recruitment behaviour, preserved verbatim from simplelog.js ---
    // This is GAME behaviour, not logging: an invalid player_id redirects the
    // browser to the study page. Kept byte-for-byte in effect, including the
    // regex and the lower-cased app_id in the redirect target.
    const urlparams = new URLSearchParams(window.location.search);
    self.player_id = urlparams.get("player_id");
    if (self.player_id && !/^([a-zA-Z][0-9]{3})$/.test(self.player_id)) {
        window.location.replace(
            "https://fielddaylab.wisc.edu/studies/" + encodeURIComponent(String(app_id).toLowerCase()));
        self.player_id = null;
    }
    // ------------------------------------------------------------------------

    self.logger = new OGDLogger(String(app_id), String(app_version), LOG_VERSION);
    self.events = CrystalEvents;

    // simplelog appended &player_id=... to the request URL; the package carries
    // the same value as the OGD user id.
    if (self.player_id) {
        self.logger.setUserId(self.player_id);
    }

    // Resolves a legacy log_data object to one of CrystalEvents. The simplelog
    // era encoded a custom event as event:"CUSTOM" plus a numeric event_custom,
    // with the human-readable name inside event_data_complex.
    self.resolveEvent = function (data) {
        if (data.event && data.event !== "CUSTOM") {
            return self.events[data.event] || null;
        }
        if (typeof data.event_data_complex === "string") {
            const m = data.event_data_complex.match(/"event_custom":"([A-Z_]+)"/);
            if (m && self.events[m[1]]) return self.events[m[1]];
        } else if (data.event_data_complex && data.event_data_complex.event_custom) {
            return self.events[data.event_data_complex.event_custom] || null;
        }
        return null;
    };

    self.log = function (data) {
        const evt = self.resolveEvent(data);
        if (!evt) {
            console.warn("[crystal] unmapped log event, dropped:", data.event, data.event_custom);
            return;
        }

        // The level was a top-level field on every simplelog payload; in OGD 1.0
        // it belongs in the game segment.
        if (typeof data.level !== "undefined") {
            self.logger.setGameSegment({ level: data.level });
        }

        // Preserve the exact payload the game assembled, minus the routing
        // fields the package now owns.
        const event_data = {};
        for (const k of Object.keys(data)) {
            if (k === "event" || k === "event_custom" || k === "level") continue;
            event_data[k] = data[k];
        }

        self.logger.logEvent(evt.id, evt.name, event_data);
    };

    self.flush = function () {
        self.logger.flush();
    };
}

window.OGDLogger = OGDLogger;
window.OGDEvents = OGDEvents;
window.CrystalEvents = CrystalEvents;
window.slog = slog;
