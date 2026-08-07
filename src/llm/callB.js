/**
 * Call B — 묘사 요청.
 *
 *   확정된 결과 → 문장
 *
 * Call A와 정반대다. 저기서는 자유 서술이 들어오고 구조화된 값이 나갔지만,
 * 여기서는 구조화된 사실이 들어가고 자유 서술이 나온다.
 *
 * 이 호출은 상태를 바꿀 수 없다. 유일한 예외가 surfaced_memory_ids인데,
 * 그마저도 "이 기억을 꺼냈다"는 id 목록일 뿐이고 표시는 시스템이 한다.
 * 구조적으로 쓸 곳이 없다는 게 최선의 방어다.
 *
 * 실패해도 게임은 멈추지 않는다. 검증에 두 번 실패하면 템플릿 서술로 대체한다.
 * 밋밋할지언정 진행은 된다.
 */

import { buildNarrationFacts } from './narration.js';
import { memoryId } from '../core/state.js';

export const CALL_B_SCHEMA = {
  type: 'object',
  properties: {
    narration: { type: 'string' },
    companion_line: { type: 'string', nullable: true },
    npc_lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { npc_id: { type: 'string' }, line: { type: 'string' } },
        required: ['npc_id', 'line'],
      },
    },
    surfaced_memory_ids: { type: 'array', items: { type: 'string' } },
  },
  required: ['narration', 'npc_lines', 'surfaced_memory_ids'],
};

export const SYSTEM_PROMPT = `당신은 TRPG의 서술자다. 규칙을 판단하지 않는다.

주어진 사실 명세를 읽고, 그것을 장면으로 옮긴다. 결과는 이미 확정되어 있다.

절대 금지:
- 수치를 만들지 않는다. 체력, 난이도, 거리, 시간, 개수를 새로 지어내지 않는다.
- 판정 결과와 다른 결말을 쓰지 않는다. 실패는 실패로, 성공은 성공으로 쓴다.
- 사실 명세에 없는 아이템·출구·인물·통로를 등장시키지 않는다.
- 시간을 진행시키지 않는다. "한참 뒤에", "다음 날" 같은 표현을 쓰지 않는다.
- 플레이어의 다음 행동을 대신 정하지 않는다. "당신은 문을 열기로 한다" 같은 문장 금지.
- 플레이어에게 무엇을 하라고 제안하거나 선택지를 나열하지 않는다.

서술 방침:
- 감각 정보 위주로 쓴다. 빛, 소리, 냄새, 온도, 질감.
- 3~4문장. 짧게.
- blocked_reason이 있으면 규칙 용어가 아니라 픽션 안의 사정으로 쓴다.
  "그 출구는 구현되지 않았다"가 아니라 "무너진 돌더미가 길을 막고 있다".
- 실패했을 때 아무 일도 없었던 것처럼 쓰지 않는다. 시간과 자원은 이미 소모되었다.

동료:
- companion.voice_trigger가 있을 때만 companion_line을 쓴다. 없으면 null.
- 동료의 traits와 speech_note에 맞춰 한두 문장으로.

기억:
- unsurfaced_memories에 항목이 있으면, 그 인물이 먼저 그 일을 꺼내게 할 수 있다.
- 꺼냈다면 해당 id를 surfaced_memory_ids에 넣는다. 꺼내지 않았으면 빈 배열.
- 억지로 다 꺼내지 않는다. 장면에 맞는 것만.

npc_lines의 npc_id는 present 목록 안의 id여야 한다.`;

export function buildCallBPrompt(facts, errors = null) {
  const parts = ['## 확정된 사실', JSON.stringify(facts, null, 1)];
  if (errors?.length) {
    parts.push('', '## 직전 응답이 거부된 이유', errors.map((e) => `- ${e}`).join('\n'), '고쳐서 다시 쓸 것.');
  }
  return parts.join('\n');
}

/**
 * 사실 명세에 등장하는 숫자만 서술에 허용한다.
 * 서술이 수치를 지어내는 걸 막는 값싼 방어책이다.
 */
function strayDigits(narration, facts) {
  const allowed = new Set((JSON.stringify(facts).match(/\d+/g) ?? []));
  const used = narration.match(/\d+/g) ?? [];
  return [...new Set(used.filter((n) => !allowed.has(n)))];
}

export function validateCallB(raw, facts, { maxLength = 1200, checkDigits = true } = {}) {
  const errors = [];

  if (!raw || typeof raw !== 'object') return { ok: false, value: null, errors: ['객체가 아니다'] };
  if (typeof raw.narration !== 'string' || !raw.narration.trim()) errors.push('narration이 비어 있다');
  if (raw.narration && raw.narration.length > maxLength) {
    errors.push(`서술이 너무 길다 (${raw.narration.length}자). ${maxLength}자 이내로 줄일 것`);
  }
  if (raw.companion_line != null && typeof raw.companion_line !== 'string') {
    errors.push('companion_line은 문자열이거나 null이어야 한다');
  }
  if (raw.companion_line && !facts.companion?.voice_trigger) {
    errors.push('동료가 말할 차례가 아니다. companion_line은 null이어야 한다');
  }

  const lines = raw.npc_lines ?? [];
  if (!Array.isArray(lines)) errors.push('npc_lines는 배열이어야 한다');
  else {
    const presentIds = facts.present.map((p) => p.id);
    for (const l of lines) {
      if (!l || typeof l.npc_id !== 'string' || typeof l.line !== 'string') {
        errors.push('npc_lines 항목은 { npc_id, line }이어야 한다');
        continue;
      }
      if (!presentIds.includes(l.npc_id)) {
        errors.push(`이 자리에 없는 인물이 말했다: ${l.npc_id}. 가능: ${presentIds.join(', ') || '없음'}`);
      }
    }
  }

  const surfaced = raw.surfaced_memory_ids ?? [];
  if (!Array.isArray(surfaced)) errors.push('surfaced_memory_ids는 배열이어야 한다');
  else {
    const valid = facts.unsurfaced_memories.map((m) => m.id);
    for (const id of surfaced) {
      if (!valid.includes(id)) errors.push(`꺼낼 수 없는 기억 id: ${id}`);
    }
  }

  if (checkDigits && typeof raw.narration === 'string') {
    const stray = strayDigits(raw.narration + (raw.companion_line ?? ''), facts);
    if (stray.length) {
      errors.push(`사실 명세에 없는 수치를 썼다: ${stray.join(', ')}. 숫자 대신 말로 쓸 것`);
    }
  }

  if (errors.length) return { ok: false, value: null, errors };

  return {
    ok: true,
    value: {
      narration: raw.narration.trim(),
      companion_line: raw.companion_line?.trim() || null,
      npc_lines: lines.map((l) => ({ npc_id: l.npc_id, line: l.line.trim() })),
      surfaced_memory_ids: surfaced,
    },
    errors: [],
  };
}

/**
 * LLM 없이 만드는 대체 서술.
 * 밋밋하지만 사실은 정확하다. 진행이 멈추는 것보다 낫다.
 */
export function fallbackNarration(facts) {
  const w = facts.what_happened;
  const sentences = [];

  if (w.blocked_reason) {
    sentences.push(`${w.target ?? '그것'}에 손을 뻗었지만 뜻대로 되지 않는다.`);
  } else {
    const target = w.target ? `${w.target}에 ` : '';
    sentences.push(`${w.actor}이(가) ${target}${w.action}을(를) 시도했다. ${w.outcome}.`);
  }

  for (const c of facts.changes.slice(0, 3)) sentences.push(`${c}.`);
  for (const n of w.notes ?? []) sentences.push(`${n}.`);

  if (facts.scene.just_went_dark) sentences.push('빛이 사라지고 사방이 완전한 어둠에 잠긴다.');
  else if (facts.scene.light_running_out) sentences.push('불빛이 눈에 띄게 약해지고 있다.');

  return {
    narration: sentences.join(' '),
    companion_line: null,
    npc_lines: [],
    surfaced_memory_ids: [],
    fallback: true,
  };
}

/**
 * Call B 실행.
 *
 * @returns {{ narration, companion_line, npc_lines, surfaced_memory_ids, attempts, fallback, errors }}
 */
export async function callB({
  client,
  stateBefore,
  stateAfter,
  event,
  ctx,
  maxRetries = 1,
  facts: given = null,
  validateOptions = {},
}) {
  const facts = given ?? buildNarrationFacts({ stateBefore, stateAfter, event, ctx });

  let errors = null;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    let raw;
    try {
      raw = await client.generateJson({
        system: SYSTEM_PROMPT,
        user: buildCallBPrompt(facts, errors),
        schema: CALL_B_SCHEMA,
        temperature: 0.8, // 판단이 아니라 문장이므로 Call A보다 풀어둔다
      });
    } catch (e) {
      errors = [`응답을 받지 못했다: ${e.message}`];
      continue;
    }

    const v = validateCallB(raw, facts, validateOptions);
    if (v.ok) return { ...v.value, attempts: attempt, fallback: false, errors: [] };
    errors = v.errors;
  }

  return { ...fallbackNarration(facts), attempts: maxRetries + 1, errors: errors ?? [] };
}

export { memoryId };