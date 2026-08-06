/**
 * 시드 기반 결정론적 난수.
 *
 * 모든 함수는 순수 함수다. RNG 상태(uint32 하나)를 인자로 받아
 * { value, state } 형태로 새 상태를 함께 돌려준다.
 * 이 상태를 게임 상태 안에 넣어두면, 같은 시드 + 같은 입력 = 같은 결과가 보장된다.
 *
 * Math.random()은 절대 쓰지 않는다. 재현이 불가능해지고 버그를 잡을 수 없다.
 */

/** 문자열/숫자 시드를 uint32로 변환 */
export function seedFrom(input) {
  if (typeof input === 'number') return input >>> 0;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < String(input).length; i++) {
    h ^= String(input).charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32. [0,1) 부동소수 하나와 다음 상태를 반환 */
export function nextFloat(state) {
  const a = (state + 0x6d2b79f5) | 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { value: ((t ^ (t >>> 14)) >>> 0) / 4294967296, state: a };
}

/** 1..sides 정수 하나 */
export function rollDie(sides, state) {
  const r = nextFloat(state);
  return { value: Math.floor(r.value * sides) + 1, state: r.state };
}

/**
 * "1d8", "2d6+1", "1d10-2", "3" 형태의 식을 굴린다.
 * 반환: { total, rolls, modifier, state }
 */
export function rollExpr(expr, state) {
  if (typeof expr === 'number') return { total: expr, rolls: [], modifier: expr, state };
  const m = String(expr).trim().match(/^(\d*)d(\d+)\s*([+-]\s*\d+)?$/i);
  if (!m) {
    const n = Number(expr);
    if (Number.isFinite(n)) return { total: n, rolls: [], modifier: n, state };
    throw new Error(`주사위 식을 해석할 수 없음: ${expr}`);
  }
  const count = m[1] === '' ? 1 : Number(m[1]);
  const sides = Number(m[2]);
  const modifier = m[3] ? Number(m[3].replace(/\s/g, '')) : 0;

  let s = state;
  const rolls = [];
  for (let i = 0; i < count; i++) {
    const r = rollDie(sides, s);
    rolls.push(r.value);
    s = r.state;
  }
  return { total: rolls.reduce((a, b) => a + b, 0) + modifier, rolls, modifier, state: s };
}

/**
 * d20 판정용. mode: 'none' | 'advantage' | 'disadvantage'
 * 반환: { raw, rolls, dropped, state }
 */
export function rollD20(mode, state) {
  if (mode === 'advantage' || mode === 'disadvantage') {
    const a = rollDie(20, state);
    const b = rollDie(20, a.state);
    const pick = mode === 'advantage' ? Math.max(a.value, b.value) : Math.min(a.value, b.value);
    const drop = mode === 'advantage' ? Math.min(a.value, b.value) : Math.max(a.value, b.value);
    return { raw: pick, rolls: [a.value, b.value], dropped: drop, state: b.state };
  }
  const r = rollDie(20, state);
  return { raw: r.value, rolls: [r.value], dropped: null, state: r.state };
}

/**
 * "1:6", "3:6" 같은 확률 표기. 1d(den) <= num 이면 hit.
 * 룰북의 "1:6 chance of being stuck shut" 표기를 그대로 쓴다.
 */
export function rollRatio(ratio, state) {
  const m = String(ratio).match(/^(\d+)\s*:\s*(\d+)$/);
  if (!m) throw new Error(`비율 표기를 해석할 수 없음: ${ratio}`);
  const num = Number(m[1]);
  const den = Number(m[2]);
  const r = rollDie(den, state);
  return { hit: r.value <= num, roll: r.value, num, den, state: r.state };
}

/** 0..1 확률값 판정 (동료 발언 트리거 등에 사용) */
export function rollChance(p, state) {
  const r = nextFloat(state);
  return { hit: r.value < p, value: r.value, state: r.state };
}

/** 배열에서 하나 고르기 */
export function pick(arr, state) {
  const r = rollDie(arr.length, state);
  return { value: arr[r.value - 1], index: r.value - 1, state: r.state };
}