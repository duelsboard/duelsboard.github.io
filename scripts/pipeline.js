#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { isCheckIn } = require('./duels');
const { processDuels } = require('./duels');
const { computeUserPostCadence } = require('./duels');
const { normalizePosts } = require('./identities');

// ===== Pipeline =====

function computeUsers(posts) {
  posts = normalizePosts(posts); // group stats by canonical display name (merge raw deleted aliases)
  const userMap = {};
  const refEpoch = posts.length > 0 ? Math.max(...posts.map(p => p.epoch)) : Date.now() / 1000;

  for (const post of posts) {
    const author = post.author;
    if (!userMap[author]) {
      userMap[author] = {
        username: author,
        userId: post.userId,
        forumProfileUrl: (post.userId && post.userId !== 0)
          ? 'https://forum.nofap.com/members/.' + post.userId + '/'
          : null,
        checkIns: 0,
        totalPosts: 0,
        firstSeen: post.timestamp,
        lastSeen: post.timestamp
      };
    }

    const user = userMap[author];
    user.totalPosts++;
    // A merged canonical+alias user keeps the REAL profile link: an alias (deleted) post has
    // userId 0, so upgrade from any later post that carries a real userId.
    if ((!user.userId || user.userId === 0) && post.userId && post.userId !== 0) {
      user.userId = post.userId;
      user.forumProfileUrl = 'https://forum.nofap.com/members/.' + post.userId + '/';
    }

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

  // Attach per-participant post cadence (§8b): ALL their posts in the thread since
  // their first post, bucketed by the same day/week/month/year cascade.
  for (const username in userMap) {
    const user = userMap[username];
    const postCadence = computeUserPostCadence(username, posts, refEpoch);
    if (postCadence) {
      user.postCadence = postCadence;
      user.firstPostDate = postCadence.firstPostDate;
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

  // Compute duels and enrich users with duel stats
  const { duels, activeDuels } = processDuels(posts, users);

  const views = {
    meta: {
      lastUpdated: new Date().toISOString(),
      schemaVersion: 5,
      refEpoch: posts.length > 0 ? Math.max(...posts.map(p => p.epoch)) : Math.floor(Date.now() / 1000),
      totalPosts: posts.length,
      totalUsers: users.length
    },
    users,
    duels,
    activeDuels
  };

  fs.writeFileSync(outputPath, JSON.stringify(views, null, 2) + '\n');
  console.log(`Pipeline complete: ${posts.length} posts, ${users.length} users, ${duels.length} duels (${activeDuels.length} active) → ${outputPath}`);
}

// CLI
if (require.main === module) {
  const inputPath = process.argv[2] || path.join(__dirname, '..', 'data', 'posts.json');
  const outputPath = process.argv[3] || path.join(__dirname, '..', 'data', 'views.json');
  run(inputPath, outputPath);
}

module.exports = { isCheckIn, computeUsers, run };
