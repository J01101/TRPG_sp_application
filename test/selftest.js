/**
 * runner.js(브라우저용 셔임)가 node:assert와 같은 판정을 내는지 확인한다.
 * 브라우저를 열지 않고도 셔임의 건전성을 검증하기 위한 것.
 *   node test/selftest.js
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRunner, assert } from './runner.js';
import { defineSuite } from './suite.js';
import { defineStoreSuite } from './store-suite.js';
import { defineLlmSuite } from './llm-suite.js';
import { defineCallBSuite } from './callb-suite.js';

const here = dirname(fileURLToPath(import.meta.url));
const load = (n) => JSON.parse(readFileSync(join(here, '..', 'data', n), 'utf8'));
const ctx = {
  ruleset: load('ruleset.json'), module: load('module.json'),
  characters: load('characters.json'), bestiary: load('bestiary.json'),
};

const { test, run } = createRunner();
defineSuite({ test, assert, ctx });
defineStoreSuite({ test, assert, ctx });
defineLlmSuite({ test, assert, ctx });
defineCallBSuite({ test, assert, ctx });
const { results, pass, fail, total } = await run();
for (const r of results) if (!r.ok) console.log(`✗ ${r.name}\n  ${r.error}`);
console.log(`${pass}/${total} 통과${fail ? `, ${fail} 실패` : ''}`);
process.exit(fail ? 1 : 0);