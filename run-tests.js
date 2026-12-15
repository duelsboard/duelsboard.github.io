#!/usr/bin/env node
'use strict';

const { readdirSync } = require('fs');
const { join } = require('path');
const { spawnSync } = require('child_process');

const testDir = join(__dirname, 'test');
const files = readdirSync(testDir)
  .filter(f => f.endsWith('.test.js'))
  .sort();

if (files.length === 0) {
  console.error('No test files found in test/');
  process.exit(1);
}

let passed = 0;
let failed = 0;

for (const file of files) {
  const result = spawnSync(process.execPath, [join(testDir, file)], {
    stdio: 'inherit',
    cwd: __dirname,
  });
  if (result.status === 0) {
    console.log(`  ✓ ${file}`);
    passed++;
  } else {
    console.log(`  ✗ ${file}`);
    failed++;
  }
}

console.log(`\n${passed + failed} files: ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
