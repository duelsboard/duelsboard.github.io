'use strict';

// ===== Detector-vs-ground-truth harness: curated GT vs detector events =====
//
// Aligns the curated events in ground-truth/ground-truth.json with the detector events emitted by
// scripts/gt-emit.js and classifies every one of them. It reports; it never repairs — a disagreement
// between a human curation and the detector is information, and the standing repo decision is to
// accept a missed duel over inventing one (.agents/MEMORY.md "Accept missed duels over phantoms").
//
// Identity. Every actor, counterpart and participant on BOTH sides goes through `canonicalName`
// (scripts/identities.js + data/identities.json) and is then compared as an exact canonical string.
// Never ground-truth/identities.json: that is an older copy of the same map (it lacks the "frosty sun"
// alias data/identities.json carries), so trusting it would mis-resolve exactly the cases this harness
// exists to catch. The alias layer is load-bearing here: GT actor "Lou Bloom" is the post author
// "Deleted Account", GT's "Kn0wbie" posted as "Deleted member 520853", and GT commission E22 names the
// raw "@Asklepios", which is Polemistes only through that map. A pairing that stops resolving surfaces
// as `conflict:duel` — that is the harness's identity alarm. A commission carries a SECOND identity claim:
// its `counterpart` field NAMES the pair ("KOmega + timonk"), canonicalized to a set that must equal the
// detector pair the commission maps to. That set is consumed (setPairKey below), so a commission filed under
// one duel whose counterpart declares a different pair also lands in `conflict:duel`.
//
// Duel mapping (mapDuels). A GT duel's pair key is its two canonical names sorted and joined with '|';
// a detector duel key adds a `#<startPostNumber>` anchor, so the pair half is what maps across. When a
// pair re-forms (several detector duels share a pair), the GT duel maps to the one whose
// [startEpoch, endEpoch] span covers the most GT event epochs, tie-broken by key. GT duels with no
// detector pair, and detector duels no GT duel claims, become `unmappedGtDuels` / `unmappedDetDuels` —
// the recall gap and the phantom candidates — and their events classify as `unmapped:duel-gt` /
// `unmapped:duel-det` instead of being forced into a match. On today's data the gap is D01, D02, D03:
// three pairings the current detector never formed (report §7 expected gap).
//
// Matching is by (postNumber, canonicalActor), then kind. A post can carry a GT event and a detector
// event at DIFFERENT numbers (the corpus renumbered: GT's commission E12 cites id 3784885, which is
// corpus #27 — fine — while E06's cited id resolves to #19 yet the agreement the detector acted on is
// #20), so a GT event also tries the number its cited post id actually has in the corpus, and a
// detector `start` additionally anchors its duel's proposal post. Both keys are canonicalized, so
// nothing is dropped at the seam.
//
//   1. kind crosswalk below  =>  `match`;
//   2. same post + actor + pair, kinds incompatible, unique  =>  `conflict:kind` (both kinds, the
//      detector pattern, and any alternatives on that post recorded);
//   3. same post + actor, pair sets differ  =>  `conflict:duel` (the identity-mismatch class);
//   4. otherwise  `missing` (GT side) or `extra` (detector side).
//
// Kind crosswalk — the two vocabularies are NOT isomorphic, and the gaps are the point:
//   GT checkin                 <-> det checkin        (R1: one check-in classifier, no hard/soft split)
//   GT hard-checkin            <-> det checkin | start (an OPENING hard-checkin — opens=true, the
//                                                      "first" check-in — is the Duel start the detector
//                                                      records; a mid/non-opening one pairs with a check-in)
//   GT proposal                <-> det proposal       (P14/P15)
//   GT accept                  <-> det start          (the accept post IS the state machine's start)
//   GT commission              <-> det start P1       (a commission is a P1 start whose author is the
//                                                      organizer, not a participant)
//   GT concede | forfeit       <-> det end P6|P8|P12|P17
//   GT draw                    <-> det end P7
//   GT end                     <-> det end (any)
//   GT restart                 <-> det restart P10
// A GT `proposal` on a post the detector folded into a `start` is a `conflict:kind` (both kinds are recorded
// — loosening proposal~start would wash out a distinction the human curator was drawing). It is PINNED at 0
// in test/fixtures/gt-diff-golden.json rather than auto-reconciled, and it does NOT fire on today's corpus:
// E06 and E21 are curated proposals whose cited posts carry NO detector lifecycle event at all (the state
// machine never recorded a start or proposal on the post GT filed), so they read as `missing`, not
// `conflict:kind` — there is no detector record on that post to disagree with. A real proposal/start collision
// on the SAME post would still land here; the class is exercised by name in test/gt-diff.test.js.
//
// Sub-tags on a `match`: `match+date` when the curated date differs from the corpus forum-local day
// (today: E06, GT 2024-05-01 vs post #19 stamped 2024-05-02 — a curation drift reported by
// `summary.gtDateMismatches`, never a match, because E06 has no detector counterpart at all);
// `match+anchor` when the pair agrees but the post does not, i.e. the state machine acted on the duel's
// start/proposal anchor post while the curator filed the event one post away (`anchorGtPostNumber` and
// `anchorDetPostNumber` record both); `match+status` when GT's curated
// opens/closes differs from the detector's derivation. In that comparison a Phase-3 silence-sweep end
// (P9/P11 — decided by the corpus EDGE, not by a post) never counts as a close: a truncated corpus
// necessarily leaves GT's last boxes open, and comparing against the edge would manufacture a status
// conflict out of the harness's own window.
//
// Check-ins are harness-synthesized, not detector output (design R1), so they carry their own counters
// (`missingCheckin` / `extraCheckin`) and are excluded from the lifecycle recall/precision numbers —
// otherwise the apparatus would move the headline metric.
//
// Classification enum (closed, report §4; exported as CLASSES and asserted by the tests):
//   match, missing, missing:checkin, extra, extra:checkin,
//   conflict:kind, conflict:duel, conflict:status, unmapped:duel-gt, unmapped:duel-det
// `conflict:status` is reachable when post, actor, pair AND kind all agree and only opens/closes differ, and
// it DOES fire on today's corpus: 2 records, both inside D05 (Lou Bloom|Toni7#39) — E15 (GT's accept leaves
// the duel unopened while the detector's start opens it) and E30 (GT closes D05 only at its SECOND concede,
// E32, while the state machine ends it at the FIRST concede post #60). A status disagreement that ALSO
// disagrees on kind is NOT here — it is `conflict:kind` (0 today); a status difference on a proposal stays a
// `match+status` tag. `summary.conflictStatusNote` reports the live counts, so the note can never claim empty.
//
// Window discipline (report §7): an unmatched detector event whose ref lies outside the analyzed window
// is tagged `outsideWindow`, and one decided at the window edge is tagged `windowEdge` /
// `silenceSweepEnd`. They stay `extra` per the report's enum — GT genuinely has no counterpart — but
// carry `meta.windowNote` and the per-record tags, so the viewer and a reader can separate state-machine
// drift at the truncation edge from a real detection find. Deviation documented in the harness README
// notes below rather than by adding enum members.
//
// Pure and deterministic: no fs, no clock. `meta.generatedAt` appears only when the caller passes one.

const { canonicalName } = require('./identities');

const SCHEMA_VERSION = 1;

// The closed classification enum, exported so a test can assert no record drifts outside it.
const CLASSES = Object.freeze([
  'match', 'missing', 'missing:checkin', 'extra', 'extra:checkin',
  'conflict:kind', 'conflict:duel', 'conflict:status',
  'unmapped:duel-gt', 'unmapped:duel-det',
]);

// GT kind -> the detector kinds it may pair with.
// 'hard-checkin' maps to BOTH the synthesized check-in AND the detector 'start': a curated
// opening check-in (label "first", opens=true) IS the moment the detector models as the Duel
// start (D01's "Checking in, @Simorgh." at #4). The pairing is still post+actor+pair-gated and
// the record stays check-in-kind, so it never enters the lifecycle recall/precision basis.
const KIND_CROSSWALK = {
  'checkin': ['checkin'],
  'hard-checkin': ['checkin', 'start'],
  'proposal': ['proposal'],
  'accept': ['start'],
  'commission': ['start'],
  'concede': ['end'],
  'forfeit': ['end'],
  'draw': ['end'],
  'end': ['end'],
  'restart': ['restart'],
};
// The patternIds that make a crosswalk row true where the detector kind alone is ambiguous.
const PATTERN_CONSTRAINTS = {
  commission: ['P1'],
  concede: ['P6', 'P8', 'P12', 'P17'],
  forfeit: ['P6', 'P8', 'P12', 'P17'],
  draw: ['P7'],
  restart: ['P10'],
};

const isCheckinKind = kind => kind === 'checkin' || kind === 'hard-checkin';

// A GT counterpart comes in two shapes: one name ("Ūruz") or an organizer's pair string
// ("KOmega + timonk"). Both become a canonical SET. The ' + ' split is GT's own convention and the only
// one it uses, and it is the documented rule for commissions.
function counterpartSet(value) {
  if (value == null || value === '') return [];
  return String(value).split(/\s\+\s/).map(s => canonicalName(s.trim())).filter(Boolean).sort();
}

// A duel's canonical pair key: participants resolved and sorted.
function pairKey(names) {
  return (names || []).map(canonicalName).filter(Boolean).slice().sort().join('|');
}

// The pair key for an ALREADY-canonical set (a `counterpartSet`): sorted + joined exactly like `pairKey`, so a
// curated counterpart string and a detector duel key compare on the same footing (the commission alarm below).
function setPairKey(set) {
  return (set || []).slice().sort().join('|');
}

// The epoch span a detector duel covers. `startEpoch`/`endEpoch` are the raw fields computeDuels keeps
// (processDuels strips them, which is why the harness calls computeDuels directly). A start post can
// predate a re-formation, so the raw span is preferred and the post numbers are only a fallback.
// `end` is null for an active duel, and a null end means "open to the window edge" — see mapDuels.
function detSpan(d) {
  return {
    start: d.startEpoch != null ? d.startEpoch : null,
    end: d.endEpoch != null ? d.endEpoch : null,
  };
}

// The `<pair>#<startPostNumber>` anchor inside a DUEL KEY. An event RECORD id can itself be suffixed
// `<id>#<duelKey>` (scripts/gt-emit.js finalize), so the pair sits BETWEEN two `#`s there but at the FRONT of
// a plain duel key. Peel by anchor POSITION, never by part-count: the LAST `#` is always the duel key's own
// `<startPostNumber>` anchor (strip it), then a leading `<id>#` prefix is dropped by its FIRST `#` if present.
// `det:p4:end#Alpha|Bravo#2` -> Alpha|Bravo; `Alpha|Bravo#2` -> Alpha|Bravo; `Alpha|Bravo` -> Alpha|Bravo.
// Position-based, so it never depends on how many `#`s the head happens to carry (the split form silently
// returned "det:p4:end" for the collision form — turning a real match into a phantom conflict:duel).
function detPairFromKey(key) {
  const raw = String(key);
  const anchor = raw.lastIndexOf('#');
  if (anchor < 0) return raw;                       // no anchor: the key is its own pair
  const head = raw.slice(0, anchor);                // <pair>  OR  <id>#<pair>
  const prefix = head.indexOf('#');
  return prefix < 0 ? head : head.slice(prefix + 1); // drop a leading <id># prefix
}

// Does this detector event satisfy the GT kind's crosswalk row? Takes the EVENT OBJECT (not a kind string):
// the ambiguous rows — commission, concede, forfeit, draw, restart — are decided by the event's patternId,
// so a bare kind cannot answer the question.
function kindEquiv(gtKind, detEvent) {
  if (!detEvent) return false;
  const allowed = KIND_CROSSWALK[gtKind];
  if (!allowed || !allowed.includes(detEvent.kind)) return false;
  const constraint = PATTERN_CONSTRAINTS[gtKind];
  return constraint ? constraint.includes(detEvent.patternId) : true;
}

// Map GT duels to detector duels by pair, resolving re-formations by GT-event-epoch containment.
// `gtDuelEpochs` maps a GT duel id to the epochs of its events, resolved through the window's join.
const NO_OVERLAP = Object.freeze({ reason: 'no detector duel for this pair overlaps the curated event epochs' });
function mapDuels(gt, detectorDuels, gtDuelEpochs) {
  const detByPair = new Map();
  for (const d of detectorDuels) {
    const pair = pairKey(d.participants);
    if (!detByPair.has(pair)) detByPair.set(pair, []);
    detByPair.get(pair).push(d);
  }

  const duelMap = {};
  const usedBy = new Map();
  const unmappedGtDuels = [];
  for (const [gtDuel, participants] of Object.entries(gt.duels)) {
    const pair = pairKey(participants);
    const candidates = detByPair.get(pair) || [];
    if (candidates.length === 0) {
      unmappedGtDuels.push({ gtDuel, pair, participants: participants.map(canonicalName) });
      continue;
    }    const epochs = (gtDuelEpochs.get(gtDuel) || []).slice().sort((a, b) => a - b);
    // Coverage = how many of this GT duel's event epochs fall inside the detector duel's span. An open
    // detector duel (no endEpoch) covers everything from its start onward.
    const scored = candidates.map(d => {
      const { start, end } = detSpan(d);
      const covered = start == null ? 0 : epochs.filter(t => t >= start && (end == null || t <= end)).length;
      return { d, covered };
    }).sort((a, b) => (b.covered - a.covered) || a.d.key.localeCompare(b.d.key));
    // Same-pair with ZERO curated events inside its span is not a match: pairing them would assert an
    // agreement that does not exist (a re-formation the curation never saw, or a phantom duel), and every
    // event of both sides would then be graded against the wrong opponent. Leave both sides unmapped —
    // the gap becomes visible twice, once as unmapped:duel-gt and once as unmapped:duel-det, which is the
    // honest reading.
    if (!scored.length || scored[0].covered === 0) {
      unmappedGtDuels.push({ gtDuel, pair, participants: participants.map(canonicalName), reason: NO_OVERLAP.reason });
      continue;
    }
    const best = scored[0].d;
    duelMap[gtDuel] = best.key;
    usedBy.set(best.key, (usedBy.get(best.key) || []).concat(gtDuel));
  }

  const unmappedDetDuels = detectorDuels
    .filter(d => !usedBy.has(d.key))
    .map(d => ({
      key: d.key, pair: pairKey(d.participants), participants: d.participants,
      status: d.status, outcome: d.outcome, winner: d.winner,
    }));

  return { duelMap, unmappedGtDuels, unmappedDetDuels, usedBy };
}

// The GT half of a record.
function gtFields(g) {
  return {
    gtId: g.id, gtKind: g.kind, gtDate: g.date, gtDuel: g.duel,
    actor: g.actor, post: g.post, postNumber: g.postNumber, page: g.page,
    gtOpens: g.opens, gtCloses: g.closes, corpusDate: g.corpusDate,
  };
}

// The detector half of a record.
function detFields(ev) {
  return {
    detId: ev.id, detKind: ev.kind, detPattern: ev.patternId || null, detDate: ev.date,
    detDuelKey: ev.duelKey, detOpens: !!ev.opens, detCloses: !!ev.closes,
    outsideWindow: !!ev.outsideWindow, windowEdge: !!ev.windowEdge, silenceSweepEnd: !!ev.silenceSweepEnd,
  };
}

// The close flags to compare. A silence-sweep end is produced by the corpus edge, not by a post, so GT
// (which simply leaves the box open) cannot be compared against it without inventing a conflict out of
// the truncation itself.
function closeMismatch(g, ev) {
  if (ev.kind === 'end' && ev.silenceSweepEnd) return false;
  return g.closes !== !!ev.closes;
}

// A record with the tag slot open.
function mk(cls, fields) {
  return Object.assign({ class: cls, tags: [] }, fields);
}

// The full diff. `gt` is parsed ground-truth.json, `det` the scripts/gt-emit.js document, `window` the
// scripts/gt-window.js model — its GT join re-anchors a GT event whose cited post disagrees with the
// corpus numbering instead of dropping it.
function buildDiff({ gt, det, window }) {
  const detDuels = det.duels;
  const detByKey = new Map(detDuels.map(d => [d.key, d]));
  const detPairByKey = new Map(detDuels.map(d => [d.key, pairKey(d.participants)]));

  // --- GT inventory, canonicalized and resolved to corpus post numbers ---
  const gtEvents = window.gtEvents.map((ev) => {
    const src = ev.src;
    return {
      id: src.id,
      duel: src.duel,
      kind: src.kind,
      date: src.date,
      post: String(src.post),
      page: src.page,
      opens: src.opens === true,
      closes: src.closes === true,
      actor: canonicalName(src.actor),
      counterpartSet: counterpartSet(src.counterpart),
      // The corpus post NUMBER for the cited post id, not the page-guessed one (E06 cites an id whose
      // corpus number differs from the number the detector acted on).
      postNumber: ev.postNumber,
      epoch: ev.epoch,
      corpusDate: ev.post ? ev.post.timestamp.slice(0, 10) : null,
      gtPairKey: pairKey(gt.duels[src.duel]),
    };
  });

  const unresolvedGtEvents = gt.events.length - gtEvents.length;

  const gtDuelEpochs = new Map();
  for (const g of gtEvents) {
    if (g.epoch == null) continue;
    if (!gtDuelEpochs.has(g.duel)) gtDuelEpochs.set(g.duel, []);
    gtDuelEpochs.get(g.duel).push(g.epoch);
  }

  const { duelMap, unmappedGtDuels, unmappedDetDuels, usedBy } = mapDuels(gt, detDuels, gtDuelEpochs);
  // A pair maps to at most ONE GT duel id, because a re-formed pair appears under two GT ids. Keep the
  // duel id whose events actually overlap the detector duel this record came from — `usedBy` is the
  // inverse of duelMap — so an extra is attributed to the right incarnation, not whichever GT id the
  // object literal happened to list first.
  const gtDuelsByPair = new Map();
  for (const [gtDuel, participants] of Object.entries(gt.duels)) {
    const pair = pairKey(participants);
    if (!gtDuelsByPair.has(pair)) gtDuelsByPair.set(pair, []);
    gtDuelsByPair.get(pair).push(gtDuel);
  }
  const gtDuelFor = (detKey) => {
    const pair = detPairByKey.get(detKey);
    const ids = gtDuelsByPair.get(pair) || [];
    const owners = usedBy.get(detKey) || [];
    return owners.find(id => ids.includes(id)) || ids[0] || null;
  };

  // --- detector inventory, indexed by (postNumber, canonical actor) ---
  const detAll = [];
  for (const d of detDuels) for (const ev of d.events.concat(d.checkins || [])) detAll.push(ev);
  const key = (n, actor) => n + ' ' + actor;
  const detByPostActor = new Map();
  const addTo = (map, k, v) => {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(v);
  };
  for (const ev of detAll) addTo(detByPostActor, key(ev.postNumber, canonicalName(ev.actor)), ev);

  // A detector `start` also anchors its duel's PROPOSAL post: GT curates an `accept`/`proposal` for the
  // offer post the state machine folded into the start, and the two posts differ.
  const detByProposalAnchor = new Map();
  for (const ev of detAll) {
    if (ev.kind !== 'start') continue;
    const duel = detByKey.get(ev.duelKey);
    if (duel && duel.proposalPostNumber != null) {
      addTo(detByProposalAnchor, key(duel.proposalPostNumber, canonicalName(ev.actor)), ev);
    }
  }

  const records = [];
  const matchedDet = new Set();
  const claims = []; // { gi, dj, strength } — resolved after both inventories are complete


  // Candidate pool for one GT event: everything the harness can pair it with, at BOTH coordinates the
  // two sides might agree on. A GT event sits at the post number its cited post id has in the corpus,
  // but the state machine may have acted on a NEIGHBOURING post (a re-formation anchor, or the duel's
  // attributed proposal post), so the mapped duel's anchor numbers are also consulted. Every lookup is
  // canonicalized, so nothing is dropped at the seam.
  const candidatesFor = (g) => {
    const duel = duelMap[g.duel] ? detByKey.get(duelMap[g.duel]) : null;
    const numbers = new Set([g.postNumber]);
    if (duel) {
      if (duel.startPostNumber != null) numbers.add(duel.startPostNumber);
      if (duel.proposalPostNumber != null) numbers.add(duel.proposalPostNumber);
    }
    const out = [];
    const seen = new Set();
    for (const n of numbers) {
      for (const map of [detByPostActor, detByProposalAnchor]) {
        for (const ev of map.get(key(n, g.actor)) || []) {
          if (seen.has(ev.id)) continue;
          seen.add(ev.id);
          out.push(ev);
        }
      }
    }
    return out;
  };

  // ---- pass 1: unambiguous kind-crosswalk matches, so a clean pairing is never shadowed ----
  const gtCands = gtEvents.map(candidatesFor);
  // Which GT events would accept a detector event at all. An EXACT claimant is the one whose curated post
  // number the detector event actually carries; when several GT events sit on that same post+actor the
  // earlier-curated one holds it and the rest read as `missing` (with `conflictingGtId` naming the holder).
  // An ANCHOR-ONLY claimant reaches the post solely through the duel's own start/proposal anchor, i.e. the
  // state machine acted one post away from where the curator filed the event. Such a pairing is only taken
  // when the detector record is otherwise unclaimed: then the curation reads as authoritative, which is the
  // report's stance (§1: the GT date is a lookup convenience, the post id is the key), and is tagged
  // `match+anchor` so the one-post disagreement stays visible. If a record already has an exact holder,
  // that holder wins and the anchor-only claimant stays `missing`.
  const exactClaimantsOf = (ev) => gtEvents.filter(q => duelMap[q.duel] && q.postNumber === ev.postNumber &&
    q.actor === canonicalName(ev.actor) && kindEquiv(q.kind, ev));
  const anchorOnlyClaimantsOf = (ev) => gtEvents.filter(q => duelMap[q.duel] &&
    q.actor === canonicalName(ev.actor) && kindEquiv(q.kind, ev) && q.postNumber !== ev.postNumber &&
    (gtCands[gtEvents.indexOf(q)] || []).some(c => c.id === ev.id));

  for (let gi = 0; gi < gtEvents.length; gi++) {
    const g = gtEvents[gi];
    const detKey = duelMap[g.duel];
    if (!detKey) continue;
    const right = gtCands[gi].filter(ev => detPairFromKey(ev.duelKey) === g.gtPairKey && kindEquiv(g.kind, ev));
    if (right.length !== 1) continue;
    const ev = right[0];
    const exact = exactClaimantsOf(ev);
    if (exact.length && exact[0].id !== g.id) continue;        // the exact holder holds this record
    if (!exact.length && anchorOnlyClaimantsOf(ev).length > 1) continue; // two curations want one record
    claims.push({ gi, detId: ev.id, strength: g.postNumber === ev.postNumber ? 'kind' : 'kind+anchor' });
  }
  const claimedDet = new Set(claims.map(c => c.detId));

  // ---- pass 2: (post, actor, pair) fallback, only where that pairing is unique ----
  for (let gi = 0; gi < gtEvents.length; gi++) {
    if (claims.some(c => c.gi === gi)) continue;
    const g = gtEvents[gi];
    const detKey = duelMap[g.duel];
    if (!detKey) continue;
    const open = gtCands[gi].filter(ev => detPairFromKey(ev.duelKey) === g.gtPairKey && !claimedDet.has(ev.id));
    if (open.length !== 1) continue;
    const rival = gtEvents.some((q, qi) => qi !== gi && !claims.some(c => c.gi === qi) &&
      duelMap[q.duel] === detKey && q.postNumber === g.postNumber && q.actor === g.actor);
    if (rival) continue;
    claims.push({ gi, detId: open[0].id, strength: 'post+actor' });
    claimedDet.add(open[0].id);
  }

  // ---- pass 3: post + actor match but the PAIR differs (the identity alarm, report §4 rule 3) ----
  // The two passes above only ever claim a SAME-pair detector record, so an alias regression that routes a
  // curated event onto a DIFFERENT pair would otherwise fall through to a plain `missing` (GT side) plus an
  // unexplained `extra` (detector side) — the exact misread this harness exists to surface. Here a mapped
  // GT duel's unclaimed event looks for an unclaimed detector record at the SAME post + actor belonging to
  // a DIFFERENT pair; when that pairing is unique it is claimed and the classifier reads the pair mismatch
  // as `conflict:duel`. An unmapped GT duel is NOT eligible (its events are `unmapped:duel-gt`).
  for (let gi = 0; gi < gtEvents.length; gi++) {
    if (claims.some(c => c.gi === gi)) continue;
    const g = gtEvents[gi];
    if (!duelMap[g.duel]) continue;
    const rivals = (detByPostActor.get(key(g.postNumber, g.actor)) || [])
      .filter(ev => detPairFromKey(ev.duelKey) !== g.gtPairKey && !claimedDet.has(ev.id));
    if (rivals.length !== 1) continue;
    // The same one-post collision between two curations would be ambiguous, so leave it `missing`.
    const contested = gtEvents.some((q, qi) => qi !== gi && !claims.some(c => c.gi === qi) &&
      q.postNumber === g.postNumber && q.actor === g.actor);
    if (contested) continue;
    claims.push({ gi, detId: rivals[0].id, strength: 'conflict:duel' });
    claimedDet.add(rivals[0].id);
  }

  const detById = new Map(detAll.map(ev => [ev.id, ev]));

  // ---- classify every GT event, one record each ----
  for (let gi = 0; gi < gtEvents.length; gi++) {
    const g = gtEvents[gi];
    const claim = claims.find(c => c.gi === gi);
    const ev = claim ? detById.get(claim.detId) : null;
    const detKey = duelMap[g.duel];

    if (!detKey) {
      // Its GT duel never mapped: the duel-level gap explains the event, so it is not double-counted
      // as a per-event `missing`. The record still exists so the viewer can index it.
      records.push(mk('unmapped:duel-gt', Object.assign(gtFields(g), {
        detId: null, detKind: null, detPattern: null, detDate: null, detDuelKey: null,
        detOpens: false, detCloses: false, outsideWindow: false, windowEdge: false, silenceSweepEnd: false,
        gtPairKey: g.gtPairKey,
      })));
      continue;
    }

    if (!ev) {
      const rec = mk(isCheckinKind(g.kind) ? 'missing:checkin' : 'missing', Object.assign(gtFields(g), {
        detId: null, detKind: null, detPattern: null, detDate: null, detDuelKey: detKey,
        detOpens: false, detCloses: false, outsideWindow: false, windowEdge: false, silenceSweepEnd: false,
        gtPairKey: g.gtPairKey,
      }));
      // Name the GT event that took the detector record this one could also have claimed, so a reader
      // sees a numbering collision instead of an unexplained gap.
      const rival = gtEvents.find(q => q.id !== g.id && q.postNumber === g.postNumber && q.actor === g.actor &&
        claims.some(c => c.gi === gtEvents.indexOf(q)));
      if (rival) rec.conflictingGtId = rival.id;
      records.push(rec);
      continue;
    }

    const merged = Object.assign(gtFields(g), detFields(ev), { gtPairKey: g.gtPairKey, detPairKey: detPairByKey.get(ev.duelKey) });
    matchedDet.add(ev.id);

    // Identity alarm: post + actor match, pair sets differ.
    if (detPairFromKey(ev.duelKey) !== g.gtPairKey) {
      records.push(mk('conflict:duel', merged));
      continue;
    }

    // Commission identity alarm (design §4): an organizer's commission NAMES its pair in the `counterpart`
    // field ("KOmega + timonk"), canonicalized to a set. That set is the curator's INDEPENDENT claim about who
    // the duel is between, so — even though the mapped pair already matched `gtPairKey` above — it must equal
    // the detector pair. A commission filed under one duel whose counterpart declares a different pair is the
    // commission's own identity alarm (a mis-canonicalized name or a mis-filed commission), graded
    // `conflict:duel` rather than quietly matched. On today's corpus every commission's counterpart set equals
    // its detector pair, so this stays 0 and only a regression moves it; `gtCounterpartSet` is recorded so a
    // reader sees the two spellings that disagreed.
    if (g.kind === 'commission' && setPairKey(g.counterpartSet) !== detPairFromKey(ev.duelKey)) {
      records.push(mk('conflict:duel', Object.assign(merged, { gtCounterpartSet: g.counterpartSet })));
      continue;
    }

    if (claim.strength === 'post+actor') {
      // Kinds disagree. Record both kinds and the pattern, plus what else was on that post.
      const others = candidatesFor(g)
        .filter(x => x.id !== ev.id && detPairFromKey(x.duelKey) === g.gtPairKey)
        .map(x => ({ detId: x.id, detKind: x.kind, detPattern: x.patternId || null }));
      records.push(mk('conflict:kind', Object.assign(merged, { alternatives: others })));
      continue;
    }

    // A crosswalk match. Sub-tags carry the caveats; the class stays `match`.
    const rec = mk('match', merged);
    if (isCheckinKind(g.kind) || ev.kind === 'checkin') rec.tags.push('checkin');
    if (ev.silenceSweepEnd) rec.tags.push('windowEdge');
    if (g.corpusDate && g.date !== g.corpusDate) rec.tags.push('match+date');
    // The pair agreed but the post did not: the state machine acted one post away from where the curator
    // filed the event. `match+anchor` says so, and `anchorGtPostNumber`/`anchorDetPostNumber` keep BOTH
    // coordinates legible — `postNumber` alone is GT's, and would hide which post the detector acted on.
    if (claim.strength !== 'kind') {
      rec.tags.push('match+anchor');
      rec.anchorGtPostNumber = g.postNumber;
      rec.anchorDetPostNumber = ev.postNumber;
    }
    const opensDiffers = g.opens !== !!ev.opens;
    if (opensDiffers || closeMismatch(g, ev)) rec.tags.push('match+status');
    // conflict:status: post, actor, pair and kind all agree and ONLY the lifecycle flags differ. This is
    // the report's status-semantics case (design §7): GT closes D05 at the SECOND concede (E32) while the
    // state machine ends it at the first concession post (#60), so the same event carries the same kind
    // and a different `closes`.
    if ((opensDiffers || closeMismatch(g, ev)) && g.kind !== 'proposal' && !isCheckinKind(g.kind)) {
      rec.class = 'conflict:status';
    }
    records.push(rec);
  }

  // ---- one record per UNMATCHED detector event (GT side null), the extras ----
  for (const ev of detAll) {
    if (matchedDet.has(ev.id)) continue;
    const pair = detPairByKey.get(ev.duelKey);
    // gtFields/detFields use disjoint key names, so spreading both yields one complete record; the
    // actor and post come from the detector side.
    const base = Object.assign({}, gtFields({
      id: null, kind: null, date: null, duel: gtDuelFor(ev.duelKey),
      actor: canonicalName(ev.actor), post: ev.post, postNumber: ev.postNumber, page: ev.page,
      opens: false, closes: false, corpusDate: null,
    }), detFields(ev), { gtPairKey: pair || null, detPairKey: pair || null });
    if (!usedBy.has(ev.duelKey)) {
      records.push(mk('unmapped:duel-det', base));
      continue;
    }
    const rec = mk(ev.kind === 'checkin' ? 'extra:checkin' : 'extra', base);
    if (ev.silenceSweepEnd) rec.tags.push('windowEdge');
    if (ev.outsideWindow) rec.tags.push('outsideWindow');
    records.push(rec);
  }

  // --- summary, derived ONLY from `records` so the two can never disagree ---
  const count = cls => records.filter(r => r.class === cls).length;
  const checkinTag = cls => records.filter(r => r.class === cls && r.tags.includes('checkin')).length;
  // Lifecycle = every record that is neither a check-in nor a duel-level gap. Check-ins are excluded THREE
  // ways because the 'checkin' tag is only set on MATCHED check-ins: `missing:checkin` / `extra:checkin` carry
  // the check-in in their CLASS, not their tags. A curated check-in could ALSO reach a lifecycle record via
  // `conflict:kind` / `conflict:duel` (a GT check-in paired to a NON-check-in detector record), where neither
  // the class nor the tag names it — so the third guard reads the record's `gtKind` directly, or that check-in
  // would leak into the recall denominator (the report §7 edge case). Class + tag + gtKind closes every path.
  const isCheckinRecord = r => r.tags.includes('checkin') || r.class.includes('checkin') ||
    r.gtKind === 'checkin' || r.gtKind === 'hard-checkin';
  const isLifecycle = r => !isCheckinRecord(r) && !r.class.startsWith('unmapped');
  const lifecycle = records.filter(isLifecycle);
  const gtLifecycle = lifecycle.filter(r => r.gtId).length;
  const detLifecycle = lifecycle.filter(r => r.detId).length;
  const matchLifecycle = lifecycle.filter(r => r.class === 'match').length;
  const pairedDetLifecycle = lifecycle.filter(r => r.detId && r.gtId).length;

  // Edge-excluded precision basis (report §7: separate window-edge drift from a real detection gap). The
  // UNPAIRED detector records a Phase-3 silence sweep drops on the corpus edge (`windowEdge` /
  // `silenceSweepEnd`) are state-machine truncation artifacts, not detection finds — GT genuinely has no
  // counterpart for a duel it left open at the edge. They stay class=extra and stay in the RAW `precision`
  // above; here they are removed from BOTH sides of the ratio, so `precisionEdgeExcluded` reads as the
  // detection rate over the records a complete corpus would have carried. Both metrics ship, raw counts stay.
  const edgeArtifact = r => r.windowEdge || r.silenceSweepEnd || r.tags.includes('windowEdge');
  const detLifecycleExclEdge = lifecycle.filter(r => r.detId && !edgeArtifact(r));
  const pairedDetLifecycleExclEdge = detLifecycleExclEdge.filter(r => r.gtId).length;
  // The live conflict:status ids, so the note below states real counts instead of a hand-written guess.
  const conflictStatusIds = records.filter(r => r.class === 'conflict:status').map(r => r.gtId);

  const summary = {
    match: count('match'),
    matchCheckin: checkinTag('match'),
    missing: count('missing'),
    missingCheckin: count('missing:checkin'),
    extra: count('extra'),
    extraCheckin: count('extra:checkin'),
    conflictKind: count('conflict:kind'),
    conflictDuel: count('conflict:duel'),
    conflictStatus: count('conflict:status'),
    unmappedGtDuels: unmappedGtDuels.map(u => u.gtDuel),
    unmappedDetDuels: unmappedDetDuels.map(u => u.key),
    gtEvents: gt.events.length,
    // The detector inventory split by kind, so a reader never compares GT's curated events against ONE
    // conflated "detector" total: `detRecords` is everything emitted, of which `detLifecycleRecords` are the
    // state machine's lifecycle events and `detCheckinRecords` the harness-synthesized check-ins (design R1).
    detRecords: detAll.length,
    detLifecycleRecords: detAll.filter(ev => ev.kind !== 'checkin').length,
    detCheckinRecords: detAll.filter(ev => ev.kind === 'checkin').length,
    // Recall / precision over LIFECYCLE events only. Synthesized check-ins are apparatus and GT
    // check-ins have no detector event behind them (design R1), so including either would move the
    // headline number without saying anything about detection.
    recall: gtLifecycle === 0 ? null : +(matchLifecycle / gtLifecycle).toFixed(4),
    precision: detLifecycle === 0 ? null : +(pairedDetLifecycle / detLifecycle).toFixed(4),
    recallBasis: 'lifecycle match records / lifecycle GT records whose duel is mapped',
    precisionBasis: 'lifecycle detector records paired to a GT record / all lifecycle detector records',
    // Window-edge fairness metric (report §7): the RAW `precision` above counts every lifecycle detector
    // record, including the two Phase-3 silence-sweep ends the corpus EDGE produced. `precisionEdgeExcluded`
    // drops those windowEdge/silenceSweepEnd records from BOTH numerator and denominator, so it reads as the
    // detection rate over the records a non-truncated corpus would have carried. Raw counts stay unchanged.
    precisionEdgeExcluded: detLifecycleExclEdge.length === 0 ? null : +(pairedDetLifecycleExclEdge / detLifecycleExclEdge.length).toFixed(4),
    precisionEdgeExcludedBasis: 'precision, but detector records tagged windowEdge/silenceSweepEnd are dropped from both numerator and denominator (Phase-3 sweep ends are corpus-edge artifacts, not detection finds)',
    statusTagged: records.filter(r => r.tags.includes('match+status')).length,
    dateTagged: records.filter(r => r.tags.includes('match+date')).length,
    windowEdge: records.filter(r => r.windowEdge || r.tags.includes('windowEdge')).length,
    outsideWindow: records.filter(r => r.outsideWindow).length,
    // GT staleness against this scrape, reported here because it would otherwise look like a gap.
    unresolvedGtEvents,
    gtDateMismatches: window.gtDateMismatches,
    unresolvedGtPosts: window.unresolvedGtPosts,
    // conflict:status is REACHABLE and live on today's corpus — NOT empty — so the note carries the counts
    // read back off the records, never a hand-written claim that could drift out of sync with the artifact.
    conflictStatusNote: 'conflict:status fires when post, actor, pair and kind all agree and opens/closes alone differ; on this corpus it fires ' + conflictStatusIds.length + (conflictStatusIds.length === 1 ? ' time' : ' times') + (conflictStatusIds.length ? ' (' + conflictStatusIds.join(', ') + ')' : '') + ' and conflict:kind is ' + count('conflict:kind') + ' (a status disagreement that also disagrees on kind rides conflict:kind, a matched one rides match+status).',
  };

  return {
    meta: {
      schemaVersion: SCHEMA_VERSION,
      gtEvents: gt.events.length,
      detRecords: detAll.length,
      detLifecycleRecords: detAll.filter(ev => ev.kind !== 'checkin').length,
      detCheckinRecords: detAll.filter(ev => ev.kind === 'checkin').length,
      pages: window.pageCount,
      pageMapMode: window.mode,
      windowEndPost: window.windowEnd,
      keyFormula: det.meta.keyFormula,
      kindCrosswalk: KIND_CROSSWALK,
      classes: CLASSES.slice(),
      subTags: ['match+date', 'match+status', 'match+anchor', 'checkin', 'windowEdge', 'outsideWindow'],
      identitySource: 'data/identities.json via scripts/identities.js canonicalName (never ground-truth/identities.json, a stale copy)',
      checkinNote: det.meta.checkinNote,
      windowNote: 'An extra whose post ref is outside the analyzed window is tagged outsideWindow; one decided by the Phase-3 silence sweep at the corpus edge is tagged windowEdge. They stay class=extra (GT genuinely has no counterpart) so window-edge state-machine drift can be separated from a real detection find without widening the classification enum.',
      // Numbering drift (a deleted / re-numbered post) reaches the diff through the window so BOTH artifacts
      // announce it; empty means the corpus and the curation agree on every post number. See gt-window.js.
      numberingMismatches: window.numberingMismatches || [],
      ...(det.meta.generatedAt ? { generatedAt: det.meta.generatedAt } : {}),
    },
    summary,
    duelMap,
    unmappedGtDuels,
    unmappedDetDuels,
    records,
  };
}

module.exports = {
  buildDiff,
  mapDuels,
  kindEquiv,
  counterpartSet,
  setPairKey,
  pairKey,
  detPairFromKey,
  detSpan,
  KIND_CROSSWALK,
  PATTERN_CONSTRAINTS,
  CLASSES,
  SCHEMA_VERSION,
};
