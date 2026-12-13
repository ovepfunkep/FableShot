# FableShot Arena · club MVP · ARENA-CORE-01

## Scope and ownership

This checkpoint implements deterministic TypeScript rules for individual club events. The reference is the supplied Tomsk protocol of 12 December 2026. A club result carries no federation certification, rank or official record claim. The first client can be a single organizer's offline device. A guest needs only a name and a stable local entrant ID. See ARENA-LAN-03 below for the current transport boundary. No cloud service, payment or extra package is needed.

The engine has no UI, storage, network, clock, signature verification or random draw. It reuses the pure target profile and diameter checks in `target.ts`. Keep the following existing contracts separate.

| Existing contract | Boundary |
| --- | --- |
| `tournaments.ts`, `TournamentsScreen.tsx` | Personal diary passport with starts, places, session links and attachments. Never treat a personal edit as a shared result. |
| `group-room-membership.ts`, `LocalRoomSeriesStore.java` | FS1 invitation, room ID, P-256 signed requests, public key fingerprint as entry ID and local host receipts. Existing room finalization stays independent. |
| `group-series.ts` | Training journal with stable end ID, ordinal, revision, nullable result and acknowledgement. Arena addresses a scheduled round and series explicitly. |
| `group-leaderboard.ts`, `persistence.ts` | Training standings, history and diary queue stay unchanged. A partial training series, a deletion or a leaderboard position cannot confirm an arena result. |

## Running a category

Create one `Arena` per `(arenaId, categoryId)` with `createArena(config)`. A host must assign a unique category ID to each bow class, gender division (omitted means open) and conditions plan. An entrant belongs to the category in which the organizer registers them. The host checks eligibility at registration. Multiple categories in the same event progress separately. Never merge their places.

Every entrant in that category follows the same ordered plan. Set distance in metres, profile ID, face diameter in millimetres, series count and arrows per series on each round. The plan may explicitly change conditions between rounds. Each submitted series must match its own round. Use a separate category for an alternative course. Duels have their own fixed conditions. Manual match cards inherit that target. A future adapter must reject mismatched source conditions before constructing a card.

Use `applyArenaEvent(state, event)` to return a new frozen state. Read `qualification(state)`, `bracket(state)` and the final `state.result`. Generate event IDs outside the engine. Supply the authenticated actor, arena and category IDs on every event. Match addresses include both entrant IDs in the displayed order.

| Format | Organizer sequence |
| --- | --- |
| Qualification only | Register, open qualification, collect series, confirm each active card, finalize. |
| Qualification + duels | Register, open qualification, collect and confirm, seed, start matches, record cards or explicit walkovers, finalize. |
| Duels only | Register, record a full manual order or the outcome of an explicit draw with a reason, seed, start matches, record results, finalize. |

The five phases are `registration`, `qualification`, `seeded`, `matches` and `finalized`. An event can skip phases as shown above. A draw records a permutation so a replay cannot draw again. Empty or singleton fields produce no duel winner. Seeding requires at least two active entrants. A qualification-only result needs at least one confirmed card.

## Scoring and places

- Use one-based round and series numbers. Record integer scores 1–10, `X` on an eligible profile and explicit `M` for zero. Reduced faces restrict the numeric zones. A short array is incomplete, including an empty draft. A full card of misses is a valid zero. Never pad missing arrows.
- For Tomsk use two rounds of ten three-arrow series at 18 m. Choose the actual face for the division. Sum both rounds, then compare counts of tens (including X), then nines. The 526 with 18 tens precedes the 526 with 16. Test cards reconstruct those counts and totals. They are illustrative arrow sequences.
- Only confirmed active cards receive places. Exact ties share competition rank (1, 1, 3). To seed an exact tie the organizer records a full order and explanation. Only tied blocks may move. No ID or registration-order fallback decides a seed.
- Seed into the smallest power of two using mirrored seed pairs. Only an entrant opposite a vacant first-round slot advances by BYE. A pending feeder never creates one. Six entrants give seeds 1 and 2 a BYE. Seventeen give 32 slots with only 16 versus 17 contested in the first round.
- Recurve and barebow award 2/1/0 per complete three-arrow end. Stop at six or more set points, at most five ends. Compound compares the sum of all five three-arrow ends. A partial last end contributes only to running arrow totals.
- At 5–5 or equal compound totals require one extra arrow each. Higher points win. Equal points require the organizer's closest-to-center ruling with side and reason. Keep the regulation totals and set points unchanged and display the shoot-off separately. The record version identifies the actor and event in the audit. No coordinate inference.
- Before seeding, record DNS, DNF or withdrawal with a reason. Keep actual arrows and exclude that entrant from ranking and seeds. After seeding, wait for a real pairing and record an explicit organizer walkover with loser, status and reason. Keep the partial card. A walkover counts as a round exit for placing. A withdrawn semifinal loser cannot shoot for bronze. Record a further walkover if applicable. Two absent opponents require club adjudication outside this MVP and cannot produce an automatic winner.
- Gold and silver come from the final. With at least four entrants the optional bronze match uses the two semifinal losers and determines third and fourth. Otherwise semifinal losers share third. Earlier exits share fifth, ninth, seventeenth and so on by round, regardless of score or seed. Finalization requires every contested match including scheduled bronze to be resolved.

## Authority, audit and corrections

| Actor | Permitted action |
| --- | --- |
| Organizer on the authoritative host | Configure, register guests and linked members, enter scores, confirm qualification cards, record exits, seed, start, adjudicate, correct and finalize. |
| Authenticated linked room member | Submit or replace only their own unconfirmed qualification series. Match recording stays with the organizer in this version. |
| Guest or spectator | No direct writes. A later client may read the host's public standings. |

The reducer assumes validated JSON commands from a trusted host. It checks actor permissions against the category. It cannot authenticate an actor string. The organizer identity must be reserved by the host. Never accept role claims from a packet.

Each accepted change increments the category version once. An identical retry with the same actor and event ID returns the same state, including after finalization. Conflicting reuse is rejected. Qualification series are independently revisioned by entrant, round and series. A higher revision replaces the draft, a lower or identical one has no effect, and conflicting content at the same revision fails. Other commands require the exact expected category version. Reject stale commands and refresh before a new decision. The host keeps the original event, version and invalidated match IDs for replay.

1. Confirmation freezes a complete qualification card. An organizer correction needs a replacement complete series at a higher revision and a reason. The previous revision remains in the audit.
2. Before matches start, a correction to a seeded field requires `reopen-qualification` to discard the draw and seed afresh. From `start-matches` onward require `retain-seeds`. Show the revised qualification alongside the locked draw. No live reseeding.
3. A complete decisive organizer card confirms a match. To revise one, preview `downstream(matches, matchId)`. Require a reason and explicit `invalidate: true` whenever dependants exist. Drop dependent cards, including both medal matches after a semifinal change, and recompute pairings. Retain unaffected branches. Re-enter affected results after checking the new pairings. A stale card cannot silently restore a voided result.
4. Finalization freezes a versioned snapshot with configuration, roster, seeds, actual series, qualification table, matches and places. Keep its audit alongside it. A later amendment would need a new linked edition. This engine never edits a finalized result.

## ARENA-LAN-03 · room adapter and native boundary

On the current Android build, open a group room on the organizer phone. During Arena registration, open «Комната организатора» and refresh. The organizer can register a signed room participant by fingerprint alongside manual guests. This reads the room's participant list only. It never imports training scores or writes training actions. An older host's FS1 QR still leads to a group room. Entering the invitation in Arena reports that tournament exchange is unavailable.

The supplied Android implementation **cannot serve Arena requests yet**. Both the encrypted socket and browser POST terminate at `LocalRoomSeriesStore.receive`. Its synchronous handler only understands training snapshots, join, finish and series. `LocalRoomProbePlugin.publish` is outbound, with no inbound WebView callback. The browser can be a client on an allowed origin with local network access. It cannot listen on the Android socket. The TS receiver below is a transport contract backed by the organizer store. No current build advertises Arena or elects a replacement host.

### Wire contract for a capable host

1. Select the event locally and attach it to the active native room ID. Merge `localArenas().advertisement(roomId, arenaId)` into the room snapshot only while that event has a working receiver. It returns `arenaV1: true` and an `arena` object containing room, arena and category IDs. The client checks the room against SHA-256 of the invitation secret before sending anything signed. Only the server selects the scope for routing.
2. Keep the existing encrypted exchange and the exact signed frame `{payload, publicKey, signature}`. Its UTF-8 JSON payload contains `roomId, entryId, action: "arenaV1", schema: 1, arenaId, categoryId, eventId, op`. The client reuses its room key on reconnect. The receiver verifies P-256/SHA-256 over the original bytes and derives the actor from the SPKI fingerprint. Unexpected fields including role or actor are rejected.
3. Pass only Arena frames to `localArenas().receive(selectedScope, frame)`. A signed `read` returns the public roster, confirmed standings, matches and places, plus only the signer's own qualification card. A signed `join` adds `name` and queues a request keyed by fingerprint. It has no effect on training membership or ranking. The organizer approves the request locally. A signed `series` adds `item` with the full scheduled series and next consecutive revision. The first revision is 1. Conflicting IDs, stale revisions, locked cards and unbound members never advance the log. Only the organizer confirms cards or records matches.
4. Return the scoped `ArenaReply` only after the operation completes. An accepted event has an immutable audit version. A retry of that event returns the original accepted version and the latest view even after finalization. A failed write gets no acknowledgement. The host saves binding, requests, reducer log, checkpoint and final result as one Web Storage value (schema 2). Offline events retain schema 1. This uses the existing local store's quota and durability limits.
5. The client stores the latest view and pending events together under the room, category, event and member identity. It refreshes the full view before retrying, including on reopening the last room or an online event. One pending edit per series prevents silent replacement. A conflict stays queued for review. A new endpoint requires the same FS1 secret. The room transport authenticates a shared invitation, with no separate host signing key.

The remaining native integration needs a bounded request/reply route from the native listener to the selected organizer store, or an equivalent native transactional implementation with the same validation and replay rules. Keep the WebView responsive, handle app suspension and the socket timeout, and withdraw the capability when the receiver is unavailable. Never acknowledge delivery to a bridge queue as acceptance. Verify both socket and permitted Chrome origins against an Android device, including a restart after commit and before reply.

### Longer-term durability

Advertise optional `arenaV1` alongside existing capabilities. Require mutual support for arena commands. Older peers keep their existing training actions and schemas. Use a distinct arena action and schema version in the signed payload, bound to room ID, arena ID, category ID, event ID and member entry ID. Validate the existing P-256 signature and public key fingerprint, room and registration binding before mapping to the reducer. Decode training `T` as 10, `0` as M and `X` only on a compatible profile in any future explicit import. Require the exact plan position, arrow count and conditions. Never route a training tombstone into confirmed scores.

One organizer device serializes commands. Store configuration, immutable event log, receipt and current version in one transaction in a separate arena store (SQLite on Android or IndexedDB on web). Acknowledge only after commit. Persist a versioned checkpoint and final snapshot. On restore validate the schema and replay committed events in version order. Quarantine corrupt or unsupported data. Keep signing keys private and exclude them from standings and exports.

On disconnect show the last confirmed version as stale. Keep member submissions in a durable local outbox and pause authoritative progression on clients. No automatic host election. Resume with the same host identity, fetch changes after the last version or a full snapshot on gaps, then retry pending IDs and revisions. Surface conflicts and locked cards for review. Loss of the host without a backup cannot be repaired from partial client views.

## Later delivery

Offer an opt-in local diary link keyed by arena, category, entrant and result version. Link only the owner's sessions. Preserve the shared result when personal notes change. Generate PDF protocol and CSV from the same finalized version, including conditions, statuses, shared places, set points versus arrow totals, shoot-off decisions and amendment references. Keep private credentials out of both.

For two- or three-person teams add a separately versioned entrant kind with a frozen roster, member eligibility, shot ownership, team scoring and tie rules. Reuse bracket slots by entrant ID. Individual results alone do not define a team result.
