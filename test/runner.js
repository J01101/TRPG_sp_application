/**
 * node:assert / node:test 없이도 돌아가는 최소 러너.
 *
 * Node를 설치하지 않아도 브라우저에서 테스트를 돌리기 위한 것.
 * 쓰는 단언만 구현했다 — 필요해지면 여기 추가하면 된다.
 */

function fmt(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;

  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqual(a[k], b[k])) return false;
  }
  return true;
}

export const assert = {
  ok(v, msg) {
    if (!v) throw new Error(msg ?? `참이어야 하는데 ${fmt(v)}`);
  },
  equal(actual, expected, msg) {
    if (!Object.is(actual, expected)) {
      throw new Error(msg ?? `기대 ${fmt(expected)} / 실제 ${fmt(actual)}`);
    }
  },
  notEqual(actual, expected, msg) {
    if (Object.is(actual, expected)) {
      throw new Error(msg ?? `${fmt(expected)}와 달라야 한다`);
    }
  },
  deepEqual(actual, expected, msg) {
    if (!deepEqual(actual, expected)) {
      throw new Error(msg ?? '깊은 비교 불일치');
    }
  },
  notDeepEqual(actual, expected, msg) {
    if (deepEqual(actual, expected)) {
      throw new Error(msg ?? '깊은 비교가 일치해서는 안 된다');
    }
  },
  match(str, re, msg) {
    if (!re.test(String(str))) {
      throw new Error(msg ?? `${fmt(str)}가 ${re}와 일치하지 않는다`);
    }
  },
};

/** 테스트를 모았다가 한 번에 실행한다 */
export function createRunner() {
  const cases = [];
  const test = (name, fn) => cases.push({ name, fn });

  // 동기·비동기 테스트를 모두 받는다 (store 테스트가 async다)
  async function run() {
    const results = [];
    for (const c of cases) {
      const t0 = Date.now();
      try {
        await c.fn();
        results.push({ name: c.name, ok: true, ms: Date.now() - t0 });
      } catch (e) {
        results.push({ name: c.name, ok: false, ms: Date.now() - t0, error: e.message, stack: e.stack });
      }
    }
    return {
      results,
      pass: results.filter((r) => r.ok).length,
      fail: results.filter((r) => !r.ok).length,
      total: results.length,
    };
  }

  return { test, run };
}