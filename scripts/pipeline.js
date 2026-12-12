#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

// ===== Detection: Method C (check-in) =====

function stripAtMentions(text) {
  return text.replace(/@[\w.+-]+\s*[,;:!?.\s]*[-–—:]?\s*/gi, '').trim();
}

function firstLine(body) {
  return body.split('\n')[0].trim();
}

function isCheckIn(post) {
  // ciA: check-in phrase at start of first line (after @mention strip)
  const stripped = stripAtMentions(firstLine(post.body));
  if (/^(Re)?\s*[Cc]heck(\s?-?\s*(in|ing(\s+in)?))\b/i.test(stripped)) return true;

  // ciB: short post containing "check in", or Day N at start
  const body = post.body.trim();
  if (body.length < 100 && /\bcheck[\s-]*in\b/i.test(body)) return true;
  if (/^day\s*\d+/i.test(stripped) && body.length < 200) return true;

  // ciC extensions: Day N at start without length cap, checking-in + Day N in body,
  // short multi-line with Day N lines, embedded check-in variants with future-plan exclusion
  if (/^day\s*\d+\b/i.test(stripped)) return true;
  if (body.length < 300 && /\bchecking?\s+in\b.*\bday\s*\d+/i.test(body)) return true;

  const lines = body.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length <= 3 && lines.some(l => /^day\s*\d+\b/i.test(stripAtMentions(l)))) return true;

  if (body.length < 200 && /\b(checking\s+in|check[\s-]*in)\b/i.test(body)) {
    if (/will\s+be\s+checking|going\s+to\s+check|check\s+in\s+(if|whether|how|when)/i.test(body)) return false;
    return true;
  }

  return false;
}

// ===== Pipeline =====

function computeUsers(posts) {
  const userMap = {};

  for (const post of posts) {
    const author = post.author;
    if (!userMap[author]) {
      userMap[author] = {
        username: author,
        checkIns: 0,
        totalPosts: 0,
        firstSeen: post.timestamp,
        lastSeen: post.timestamp
      };
    }

    const user = userMap[author];
    user.totalPosts++;

    if (post.epoch < new Date(user.firstSeen).getTime() / 1000) {
      user.firstSeen = post.timestamp;
    }
    if (post.epoch > new Date(user.lastSeen).getTime() / 1000) {
      user.lastSeen = post.timestamp;
    }

    if (isCheckIn(post)) {
      user.checkIns++;
    }
  }

  // Sort by checkIns descending, then totalPosts descending
  return Object.values(userMap).sort((a, b) => {
    if (b.checkIns !== a.checkIns) return b.checkIns - a.checkIns;
    return b.totalPosts - a.totalPosts;
  });
}

function run(inputPath, outputPath) {
  const postsRaw = fs.readFileSync(inputPath, 'utf8');
  const posts = JSON.parse(postsRaw);

  const users = computeUsers(posts);

  const views = {
    meta: {
      lastUpdated: new Date().toISOString(),
      schemaVersion: 1,
      totalPosts: posts.length,
      totalUsers: users.length
    },
    users,
    duels: [],
    activeDuels: []
  };

  fs.writeFileSync(outputPath, JSON.stringify(views, null, 2) + '\n');
  console.log(`Pipeline complete: ${posts.length} posts, ${users.length} users → ${outputPath}`);
}

// CLI
if (require.main === module) {
  const inputPath = process.argv[2] || path.join(__dirname, '..', 'data', 'posts.json');
  const outputPath = process.argv[3] || path.join(__dirname, '..', 'data', 'views.json');
  run(inputPath, outputPath);
}

module.exports = { isCheckIn, computeUsers, run };
