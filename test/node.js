/**
 * Node용 러너 (선택). Node가 설치돼 있으면:
 *
 *   node --test test/node.js
 *
 * 설치가 없으면 test/index.html을 정적 서버로 열면 된다. 같은 suite.js를 돌린다.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { defineSuite } from './suite.js';
import { defineStoreSuite } from './store-suite.js';
import { defineLlmSuite } from './llm-suite.js';
import { defineCallBSuite } from './callb-suite.js';

const here = dirname(fileURLToPath(import.meta.url));
const load = (n) => JSON.parse(readFileSync(join(here, '..', 'data', n), 'utf8'));

const ctx = {
  ruleset: load('ruleset.json'),
  module: load('module.json'),
  characters: load('characters.json'),
  bestiary: load('bestiary.json'),
};

defineSuite({ test, assert, ctx });
defineStoreSuite({ test, assert, ctx });
defineLlmSuite({ test, assert, ctx });
defineCallBSuite({ test, assert, ctx });