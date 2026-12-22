#!/usr/bin/env node
'use strict';

// ===== Detector-vs-ground-truth harness: the CLI =====
//
//   node scripts/gt-harness.js [--posts F] [--gt F] [--out-detector F] [--out-diff F]
//                              [--timestamp ISO] [--stdout]
//
// Reads the scraped corpus and the curated ground truth, runs the REAL detector over the bounded
// analyzed window (gt-window -> gt-emit -> gt-diff) and writes two artifacts:
//
//   ground-truth/detector.json   the detector's events in ground-truth shape (report §3)
//   ground-truth/gt-diff.json    the curated-vs-detector diff (report §4)
//
// Deliberately NOT part of the daily cron: .github/workflows/cron.yml is untouched. This is a
// dev/audit artifact, run by hand and committed like ground-truth/viewer.html, so a detector change
// lands as a REVIEWED artifact diff instead of an unattended nightly rewrite. It writes only the two
// artifacts above — never data/, never data/identities.json (scripts/AGENTS.md caveat). The overlay
// pass that now embeds these two files into ground-truth/viewer.html lives in build.py, not here: this
// harness still writes only the two artifacts and touches neither build.py nor viewer.template.html.
//
// Deterministic by construction: no clock is read, so unchanged inputs reproduce the artifacts
// byte-for-byte. Pass --timestamp <iso> (or set GT_HARNESS_TIMESTAMP) only if a build stamp is
// genuinely wanted; the committed artifacts carry NONE, which is what lets test/gt-corpus.test.js
// compare them against the golden fixture without normalizing a timestamp.
//
// Exit code 0 when the harness ran and the artifacts were written — a GT-vs-detector DIFFERENCE is the
// expected product, not a failure. Exit 1 on a hard input/contract error.

const fs = require('fs');
const path = require('path');

const { buildWindow } = require('./gt-window');
const { emitDetector } = require('./gt-emit');
const { buildDiff, CLASSES } = require('./gt-diff');

const DEFAULTS = {
  posts: 'data/posts.json',
  gt: 'ground-truth/ground-truth.json',
  outDetector: 'ground-truth/detector.json',
  outDiff: 'ground-truth/gt-diff.json',
};

function parseArgs(argv) {
  const opts = Object.assign({ stdout: false }, DEFAULTS);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v == null) throw new Error('missing value for ' + a);
      return v;
    };
    switch (a) {
      case '--posts': opts.posts = next(); break;
      case '--gt': opts.gt = next(); break;
      case '--out-detector': opts.outDetector = next(); break;
      case '--out-diff': opts.outDiff = next(); break;
      case '--timestamp': opts.generatedAt = next(); break;
      case '--stdout': opts.stdout = true; break;
      case '--help': case '-h': opts.help = true; break;
      default: throw new Error('unknown argument: ' + a);
    }
  }
  if (!opts.generatedAt && process.env.GT_HARNESS_TIMESTAMP) opts.generatedAt = process.env.GT_HARNESS_TIMESTAMP;
  return opts;
}

// The whole harness in one call. `posts` and `gt` are PARSED inputs, so a test can drive this with
// fixtures and never touch the filesystem. Enforces the artifact contract here rather than trusting a
// test to notice: closed classification enum, unique event ids, every emitted event inside the corpus.
function runHarness({ posts, gt, generatedAt }) {
  const window = buildWindow({ gt, posts });
  // A fresh array per run: the detector caches its author map on the array it is handed.
  const detector = emitDetector({ posts: window.corpus.slice(), window, generatedAt });
  const diff = buildDiff({ gt, det: detector, window });

  const bad = diff.records.filter(r => !CLASSES.includes(r.class)).map(r => r.class);
  if (bad.length) throw new Error('record class outside the enum: ' + [...new Set(bad)].join(', '));
  const ids = detector.duels.flatMap(d => d.events.concat(d.checkins).map(e => e.id));
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dup.length) throw new Error('duplicate detector event id: ' + [...new Set(dup)].join(', '));
  const known = new Set(window.corpus.map(p => p.number));
  const stray = ids.filter(id => {
    const m = /^det:p(\d+):/.exec(id);
    return m && !known.has(Number(m[1]));
  });
  if (stray.length) throw new Error('emitted event references a post outside the corpus: ' + stray.join(', '));

  return { window, detector, diff };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('usage: node scripts/gt-harness.js [--posts F] [--gt F] [--out-detector F] [--out-diff F] [--timestamp ISO] [--stdout]');
    return 0;
  }
  const root = path.join(__dirname, '..');
  const readJson = (p) => JSON.parse(fs.readFileSync(path.isAbsolute(p) ? p : path.join(root, p), 'utf8'));
  const posts = readJson(opts.posts);
  const gt = readJson(opts.gt);

  const { window, detector, diff } = runHarness({ posts, gt, generatedAt: opts.generatedAt });
  const json = (x) => JSON.stringify(x, null, 2) + '\n';

  if (opts.stdout) {
    process.stdout.write(json({ detector, diff }));
  } else {
    for (const [file, doc] of [[opts.outDetector, detector], [opts.outDiff, diff]]) {
      const target = path.isAbsolute(file) ? file : path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, json(doc));
      console.log('wrote ' + path.relative(root, target));
    }
  }

  const s = diff.summary;
  console.log(`window ${window.pageCount}p mode=${window.mode} corpus=${window.corpusPosts} window=${window.windowPosts} ` +
    `end=#${window.windowEnd.number}; GT ${gt.events.length} curated-ev / ${Object.keys(gt.duels).length} duels vs detector ` +
    `${detector.meta.detectorEvents} lifecycle-ev + ${detector.meta.detectorCheckins} synthesized-checkin (=${s.detRecords} det records) / ${detector.meta.detectorDuels} duels`);
  console.log(`match=${s.match} missing=${s.missing} (+${s.missingCheckin}ci) extra=${s.extra} (+${s.extraCheckin}ci) ` +
    `conflict ${s.conflictKind}kind/${s.conflictDuel}duel/${s.conflictStatus}status ` +
    `unmappedGT=[${s.unmappedGtDuels.join(',')}] unmappedDet=[${s.unmappedDetDuels.join(',')}] ` +
    `recall=${s.recall} precision=${s.precision} precisionExclEdge=${s.precisionEdgeExcluded}`);
  if (window.gtDateMismatches.length) {
    console.log('GT dates disagree with the corpus for ' + window.gtDateMismatches.map(d => d.gtId).join(', '));
  }
  // Make numbering drift as loud as the date drift above: a deleted / re-numbered post cannot be paired by
  // number, so it must announce itself instead of reading as an ordinary gap.
  if (window.numberingMismatches.length) {
    console.log('numbering drift: a GT post number runs backwards against the corpus for ' +
      window.numberingMismatches.map(m => m.gtId).join(', '));
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exit(main());
  } catch (e) {
    console.error('gt-harness: ' + e.message);
    process.exit(1);
  }
}

module.exports = { runHarness, parseArgs, DEFAULTS };
