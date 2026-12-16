# CRYSTAL

## Logging Events

Crystal Cave logs through the [opengamedata-log-js](https://github.com/opengamedata/ogd-log-js)
package (`3.0.0-rc1`), emitting the **OpenGameData 1.0 event schema**. The
endpoint and schema version are inherited from the package and are not set by
the game.

Each event is one row with the 1.0 schema elements below. The game's original
`event_custom` / `event_data_complex` payloads are preserved verbatim inside
`event_data`, so every query written against the simplelog era still resolves.

### OGD 1.0 data schema

Elements the game populates, beyond the required
`game_id` / `session_id` / `timestamp` / `source_version` / `schema_version` / `log_version`:

| Element | Scope | Value |
| --- | --- | --- |
| `event_id` | per event | Standard catalog code; see the table under [Event Categories](#event-categories) |
| `event_name` | per event | The game's own event name, unchanged from the simplelog era |
| `event_data` | per event | The original `event_data_complex` payload, verbatim |
| `game_segment` | per event | `{ "level": <int> }` — the level the event occurred in |
| `game_state` | per event | `{ "stab": <float>, "nmol": <int> }` — see below |
| `game_time` | per event | Seconds since session start (set by the package) |
| `session_sequence_index` | per event | Event ordinal within the session (set by the package) |
| `player_id` | per session | The `player_id` URL parameter, when present (see [Study recruitment](#study-recruitment)) |
| `player_history` | per session | `{ "lv": <int>, "st": <int> }` — see below |
| `platform` | per session | `{ "user_agent": "..." }` (set by the package) |

Not sent: `game_configuration` (Crystal has no developer-set simulation
parameters, so it would ship an empty object on every request), `condition`,
`instance_id`, `authoritative_timestamp`, `private_metadata`.

#### `game_state` — the board just before the event

`game_state` describes the instant **before** the event, per the standard. Two
scalars, deliberately: every field here is paid on every event.

| Key | Type | Meaning |
| --- | --- | --- |
| `stab` | float | Crystal stability, 0..1. The game's core guiding variable — the score the player is trying to raise. |
| `nmol` | int | Molecules currently placed on the board. |

Both are derived inside the logging shim from payloads the game already sends
(`endStability`, `stability`, `numMolecules`), so no gameplay code changed.
`stab` makes a rotate, a museum close or a question answer interpretable: those
events otherwise say nothing about the state of the board.

#### `player_history` — cumulative progress

| Key | Type | Meaning |
| --- | --- | --- |
| `lv` | int | Levels completed this session. |
| `st` | int | Stars earned across all levels, summed from the COMPLETE payload. |

Stars gate level access (see the table below) but are not shown as a running
total during play, which is why they belong in `player_history` rather than
`game_state`.

#### Measured cost

Enrichment was gated on a measurement, not an estimate: `make bytes` replays a
representative session through both the branch-head and the enriched bundle and
sums the real captured POST bodies.

| | bytes | per event |
| --- | --- | --- |
| baseline (`event_id` + `game_segment` only) | 83,725 | 845.7 |
| enriched | 94,393 | 953.5 |
| **delta** | **+10,668** | **+12.74%** |

Per field: `game_state` +6.90%, `player_history` +5.80%. `game_configuration`
was measured at +3.07% for an empty object and dropped. Representative session:
4 levels × (1 BEGIN + 12 MOLECULE_RELEASE + 8 MOLECULE_ROTATE + 1
CLEAR_BTN_PRESS + 1 COMPLETE) + 4 QUESTION_ANSWER + 2 MUSEUM_CLOSE + 1
BACK_TO_MENU = 99 events.

#### Study recruitment

A `player_id` URL parameter is validated against `/^([a-zA-Z][0-9]{3})$/`; an
invalid value **redirects the browser** to
`https://fielddaylab.wisc.edu/studies/crystal`. This is game behaviour and is
preserved. A valid value feeds the 1.0 `player_id` element directly — it is not
duplicated into `game_state` or `event_data`.

#### Change Log
Versions:
1. Original Version
1. Added return to menu log (7/25/2019)
1. Simple log now sends player_id (if present) from the URL to log.php (9/24/2019)
1. Ported to opengamedata-log-js 3.0.0-rc1, OGD 1.0 schema; `level` moved from the payload into `game_segment`, `event_id` added
1. OGD 1.0 enrichment: `game_state` and `player_history` added


### Game Notes:
- The game has 9 levels, refered to in the logs as 0-8.
- Each level involves putting atoms in a crystaline formation. Fill the box to complete the level (The box does not need to be completely filled). Players fill the box with crystals by rotating and moving the crystals around until they are densely packed.
- The player gets a stability score for each level. Different score threshholds are required for different amount of stars.
- Stars are collected to unlock gems in the museum and more levels.
- Later levels (lvl4+) have atoms that have charge, which give more or less stability depending on how they are placed.
- Stability is calculated by adding charge (stability due to charge) + pack (stability given by filling squares in the box).

#### Certain numbers of starts are required for each level.
| Level | Number of Stars Required |
| --- | --- |
|1 | available from start|
|2 | |
|3 | |
|4 | |
|5 | |
|6 | |
|7 | 13|
|8 | 15|
|9 | 16|

### Event Categories

| Event name | `event_id` | Standard catalog type |
| --- | --- | --- |
| [BEGIN](#BEGIN) | 3100 | Segmentation → ExclusiveTopologicalSegments → StartSegmentLevel |
| [COMPLETE](#COMPLETE) | 3101 | Segmentation → ExclusiveTopologicalSegments → EndSegmentLevel |
| [MOLECULE_RELEASE](#MOLECULE_RELEASE) | 4101 | PlayerAction → PuzzleConstructedResponse → PlaceObjectValid |
| [MOLECULE_ROTATE](#MOLECULE_ROTATE) | 4105 | PlayerAction → PuzzleConstructedResponse → EndRotateObject |
| [CLEAR_BTN_PRESS](#CLEAR_BTN_PRESS) | 4001 | PlayerAction → UniversalPlayerActions → CancelSubmission |
| [QUESTION_ANSWER](#QUESTION_ANSWER) | 2118 | NarrativeCommunication → Dialog → SubmitResponse |
| [MUSEUM_CLOSE](#MUSEUM_CLOSE) | 2102 | NarrativeCommunication → Dialog → ExitDialog |
| [BACK_TO_MENU](#BACK_TO_MENU) | 1200 | Meta → MenuApplicationNavigation → OpenMainMenu |

Per-event payloads (the contents of `event_data`) are unchanged and documented
below.


<a name="COMPLETE"/>

#### COMPLETE
Occurs when player completes a level.
Note: This event is not always accurate. Assume that any COMPLETE event with pack=0 and charge=0 is false.

| event Name | Description | Note |
| --- | --- | --- |
|0 |int | number of stars achieved in level 1|
|1 |int | number of stars achieved in level 2|
|2 |int | number of stars achieved in level 3|
|3 |int | number of stars achieved in level 4|
|4 |int | number of stars achieved in level 5|
|5 |int | number of stars achieved in level 6|
|6 |int | number of stars achieved in level 7|
|7 |int | number of stars achieved in level 8|
|8 |int | number of stars achieved in level 9|
|stability |{'pack': 'int', 'charge': 'int'} | See game notes. |




<a name="BEGIN"/>

#### BEGIN
Occurs when player starts a level.

| event Name | Description | Note |
| --- | --- | --- |
|stars_0 |int | number of stars achieved in level 1|
|stars_1 |int | number of stars achieved in level 2|
|stars_2 |int | number of stars achieved in level 3|
|stars_3 |int | number of stars achieved in level 4|
|stars_4 |int | number of stars achieved in level 5|
|stars_5 |int | number of stars achieved in level 6|
|stars_6 |int | number of stars achieved in level 7|
|stars_7 |int | number of stars achieved in level 7|
|stars_8 |int | number of stars achieved in level 8|




<a name="MOLECULE_RELEASE"/>

#### MOLECULE_RELEASE


| event Name | Description | Note |
| --- | --- | --- |
|event_custom | string | always "MOLECULE_RELEASE" |
|startPosition |Object of subobjects. Suboject name is coord_n where n is an integer starting at 0. Suboject values are x and y coordinates. Example: {'coord_0': {'x': 'int', 'y': 'int'}, 'coord_1': {'x': 'int', 'y': 'int'}, 'coord_2': {'x': 'int', 'y': 'int'}} | may be more coords, not sure if upper limit exists |
|endPosition  |Object of subobjects. Suboject name is coord_n where n is an integer starting at 0. Suboject values are x and y coordinates. Example: {'coord_0': {'x': 'int', 'y': 'int'}, 'coord_1': {'x': 'int', 'y': 'int'}, 'coord_2': {'x': 'int', 'y': 'int'}} | may be more coords, not sure if upper limit exists |
|time |float | |
|startStability |{'pack': 'int', 'charge': 'int'} | |
|endStability |{'pack': 'int', 'charge': 'int'} | |




<a name="MOLECULE_ROTATE"/>

#### MOLECULE_ROTATE
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|isStamp |bool | |
|startRotation |int | |
|endRotation |int | |
|numRotations |int | |
|startStability |{'pack': 'int', 'charge': 'int'} | |
|endStability |{'pack': 'int', 'charge': 'int'} | |




<a name="CLEAR_BTN_PRESS"/>

#### CLEAR_BTN_PRESS
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|numTimesPressed |int | |
|numMolecules |int | |
|stability |{'pack': 'int', 'charge': 'int'} | |




<a name="QUESTION_ANSWER"/>

#### QUESTION_ANSWER
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|answer |int | |
|answered |int | |
|question |int | |




<a name="MUSEUM_CLOSE"/>

#### MUSEUM_CLOSE
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|timeOpen |float | |




<a name="BACK_TO_MENU"/>

#### BACK_TO_MENU
| event Name | Description | Note |
| --- | --- | --- |
|event_custom | string | |


