/**
 * Call A — 판단 요청.
 *
 *   플레이어의 자유 서술 → "어떤 규칙이 발동하는가"
 *
 * LLM은 여기서 열거된 값 중에서 고르기만 한다. 숫자를 만들지 않는다.
 * DC조차 숫자가 아니라 등급 id로만 받는다. 실제 DC는 시스템이 조회한다.
 *
 * 검증에 실패하면 오류를 붙여 한 번 재요청하고, 그래도 실패하면
 * 예외를 던지지 않고 unclear로 떨어뜨린다. 게임 루프가 죽으면 안 된다.
 */

import { buildCandidates, isApplicable } from './candidates.js';

export const CALL_A_SCHEMA = {
  type: 'object',
  properties: {
    interpretation: { type: 'string' },
    unclear: { type: 'boolean' },
    clarify_question: { type: 'string', nullable: true },
    resolutions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          actor: { type: 'string' },
          action_id: { type: 'string' },
          target_id: { type: 'string', nullable: true },
          weapon_id: { type: 'string', nullable: true },
          stat: { type: 'string', nullable: true },
          dc_tier: { type: 'string', nullable: true },
          advantage: { type: 'string', nullable: true },
          player_ordered: { type: 'boolean', nullable: true },
        },
        required: ['actor', 'action_id'],
      },
    },
  },
  required: ['interpretation', 'unclear', 'resolutions'],
};

export const SYSTEM_PROMPT = `당신은 TRPG의 규칙 심판이다. 서술은 하지 않는다.

플레이어의 자유 서술을 읽고, 어떤 규칙이 발동하는지만 판단해 JSON으로 답한다.

절대 규칙:
- action_id, target_id, actor는 반드시 주어진 목록 안의 id여야 한다. 만들어내지 말 것.
- 그 target_id의 applicable_actions에 없는 action_id는 고를 수 없다.
- 숫자를 쓰지 않는다. 난이도는 difficulty_tiers의 id로만 답한다.
- 주사위를 굴리지 않는다. 결과를 예측하지도, 서술하지도 않는다.
- 한 번에 하나의 행동만 반환한다.

판정이 필요 없는 경우:
- 훈련된 사람에게 당연한 일은 판정 없이 성공한다. needs_check가 false인 액션을 쓸 것.
- 대화는 판정하지 않는다. talk을 쓴다.

애매할 때:
- 대상이 목록에 없거나, 여러 해석이 가능하거나, 무엇을 하려는지 불분명하면
  unclear를 true로 두고 clarify_question에 한 문장으로 되묻는다. resolutions는 빈 배열.
- 억지로 끼워 맞추는 것보다 되묻는 것이 항상 낫다.

동료:
- 동료는 스스로 행동한다. 플레이어가 명시적으로 지시했을 때만 actor로 지정하고
  player_ordered를 true로 둔다.

blocked 목록의 대상은 고를 수 없다. 그쪽으로 가려 하면 unclear로 되묻는다.`;

/** 후보 목록과 플레이어 입력으로 사용자 프롬프트를 만든다 */
export function buildCallAPrompt(candidates, playerInput, errors = null) {
  const parts = [
    '## 현재 상황',
    JSON.stringify(candidates, null, 1),
    '',
    '## 플레이어의 선언',
    playerInput,
  ];
  if (errors?.length) {
    parts.push(
      '',
      '## 직전 응답이 거부된 이유',
      errors.map((e) => `- ${e}`).join('\n'),
      '위 문제를 고쳐서 다시 답할 것.'
    );
  }
  return parts.join('\n');
}

/**
 * 응답 검증.
 * @returns {{ ok: boolean, value: object|null, errors: string[] }}
 */
export function validateCallA(raw, candidates, ruleset) {
  const errors = [];
  const push = (m) => errors.push(m);

  if (!raw || typeof raw !== 'object') return { ok: false, value: null, errors: ['객체가 아니다'] };
  if (typeof raw.interpretation !== 'string') push('interpretation은 문자열이어야 한다');
  if (typeof raw.unclear !== 'boolean') push('unclear는 불리언이어야 한다');
  if (!Array.isArray(raw.resolutions)) push('resolutions는 배열이어야 한다');

  if (errors.length) return { ok: false, value: null, errors };

  if (raw.unclear) {
    if (raw.resolutions.length) push('unclear일 때 resolutions는 비어 있어야 한다');
    if (!raw.clarify_question) push('unclear일 때 clarify_question이 필요하다');
    return errors.length
      ? { ok: false, value: null, errors }
      : {
          ok: true,
          value: { interpretation: raw.interpretation, unclear: true, clarify_question: raw.clarify_question, resolution: null },
          errors: [],
        };
  }

  if (raw.resolutions.length !== 1) {
    push(`resolutions는 정확히 1개여야 한다 (받은 개수: ${raw.resolutions.length})`);
    return { ok: false, value: null, errors };
  }

  const r = raw.resolutions[0];
  const actor = candidates.actors.find((a) => a.id === r.actor);
  if (!actor) push(`알 수 없는 actor: ${r.actor}`);
  else if (!actor.allowed_actions.includes(r.action_id)) {
    push(`${actor.id}는 ${r.action_id}를 할 수 없다. 가능: ${actor.allowed_actions.join(', ')}`);
  }

  const action = ruleset.actions.find((a) => a.id === r.action_id);
  if (!action) push(`알 수 없는 action_id: ${r.action_id}`);

  if (r.target_id != null) {
    if (!isApplicable(candidates, r.action_id, r.target_id)) {
      const t = candidates.targets.find((x) => x.id === r.target_id);
      if (candidates.blocked.some((b) => b.id === r.target_id)) {
        push(`${r.target_id}는 지금 선택할 수 없는 대상이다`);
      } else if (!t) {
        push(`목록에 없는 target_id: ${r.target_id}`);
      } else {
        push(`${r.target_id}에는 ${r.action_id}를 쓸 수 없다. 가능: ${t.applicable_actions.join(', ')}`);
      }
    }
  } else if (action && action.id !== 'talk') {
    push(`${r.action_id}에는 target_id가 필요하다`);
  }

  if (r.dc_tier != null && !candidates.difficulty_tiers.some((t) => t.id === r.dc_tier)) {
    push(`알 수 없는 난이도 등급: ${r.dc_tier}`);
  }
  if (r.stat != null && !ruleset.stats.includes(r.stat)) push(`알 수 없는 능력치: ${r.stat}`);
  if (r.advantage != null && !['none', 'advantage', 'disadvantage'].includes(r.advantage)) {
    push(`advantage는 none/advantage/disadvantage 중 하나여야 한다`);
  }
  if (actor?.role === 'companion' && !r.player_ordered) {
    push('동료를 actor로 지정하려면 player_ordered가 true여야 한다');
  }
  if (r.actor === 'pc' && r.player_ordered) push('player_ordered는 동료에게만 쓴다');

  if (errors.length) return { ok: false, value: null, errors };

  // 통과한 것만 정규화해서 넘긴다 — 모르는 필드는 버린다
  const resolution = { actor: r.actor, action_id: r.action_id };
  for (const k of ['target_id', 'weapon_id', 'stat', 'dc_tier', 'advantage', 'player_ordered']) {
    if (r[k] != null) resolution[k] = r[k];
  }

  return {
    ok: true,
    value: { interpretation: raw.interpretation, unclear: false, clarify_question: null, resolution },
    errors: [],
  };
}

/**
 * Call A 실행.
 *
 * @param {object}   opts.client        generateJson({ system, user, schema }) → object
 * @param {object}   opts.state         현재 게임 상태
 * @param {object}   opts.ctx           { ruleset, module, bestiary }
 * @param {string}   opts.playerInput   플레이어의 자유 서술
 * @param {object[]} opts.recentEvents  최근 이벤트 (맥락용)
 * @param {number}   opts.maxRetries    검증 실패 시 재요청 횟수 (기본 1)
 *
 * @returns {{ interpretation, unclear, clarify_question, resolution, attempts, errors }}
 */
export async function callA({
  client,
  state,
  ctx,
  playerInput,
  recentEvents = [],
  maxRetries = 1,
  candidates: given = null,
}) {
  const candidates = given ?? buildCandidates(state, ctx, { recentEvents });

  let errors = null;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    let raw;
    try {
      raw = await client.generateJson({
        system: SYSTEM_PROMPT,
        user: buildCallAPrompt(candidates, playerInput, errors),
        schema: CALL_A_SCHEMA,
      });
    } catch (e) {
      errors = [`응답을 받지 못했다: ${e.message}`];
      continue;
    }

    const v = validateCallA(raw, candidates, ctx.ruleset);
    if (v.ok) return { ...v.value, attempts: attempt, errors: [] };
    errors = v.errors;
  }

  // 끝까지 실패하면 되묻는다. 예외를 던져 루프를 죽이지 않는다.
  return {
    interpretation: '',
    unclear: true,
    clarify_question: '무엇을 하려는지 정확히 알아듣지 못했다. 다시 한 번 말해 줄 수 있겠나?',
    resolution: null,
    attempts: maxRetries + 1,
    errors: errors ?? [],
  };
}