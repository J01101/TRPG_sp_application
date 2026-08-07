/**
 * Call A 검증.
 *
 * 네트워크를 타지 않는다. 목 클라이언트로 재시도 루프까지 전부 확인한다.
 * 실제 API는 여기서 검증할 수 없고, 검증해서도 안 된다 —
 * 여기서 봐야 할 것은 "LLM이 이상한 답을 줘도 상태가 오염되지 않는가"다.
 */

import { newGame } from '../src/core/state.js';
import { applyAction } from '../src/core/reducer.js';
import { buildCandidates, isApplicable } from '../src/llm/candidates.js';
import { callA, validateCallA, buildCallAPrompt, CALL_A_SCHEMA } from '../src/llm/callA.js';
import { parseJsonLoose } from '../src/llm/gemini.js';

export function defineLlmSuite({ test, assert, ctx }) {
  const fresh = (seed = 'llm') => newGame(ctx, { seed });
  const lit = (s) => applyAction(s, { actor: 'pc', action_id: 'use_item', target_id: 'torch' }, ctx).state;

  /** 정해진 응답을 순서대로 돌려주는 목 */
  function mockClient(responses) {
    const calls = [];
    return {
      calls,
      async generateJson(req) {
        calls.push(req);
        const r = responses[Math.min(calls.length - 1, responses.length - 1)];
        if (r instanceof Error) throw r;
        return typeof r === 'function' ? r(req) : r;
      },
    };
  }

  const ok = (resolution, interpretation = '문을 연다') => ({
    interpretation,
    unclear: false,
    clarify_question: null,
    resolutions: [resolution],
  });

  // ══════════════════════════════════════════════════════
  // 후보 목록
  // ══════════════════════════════════════════════════════

  test('candidates: 1번 방의 출구·요소·구역이 목록에 들어간다', () => {
    const c = buildCandidates(fresh(), ctx);
    const ids = c.targets.map((t) => t.id);
    assert.ok(ids.includes('e1_to_2'), '갈 수 있는 출구');
    assert.ok(ids.includes('f1_mural'), '벽화');
    assert.ok(ids.includes('f1_pillars'), '기둥');
    assert.ok(ids.includes('area_1'), '구역 자체');
  });

  test('candidates: 숨겨진 것은 목록에 없다', () => {
    const c = buildCandidates(fresh(), ctx);
    const ids = c.targets.map((t) => t.id);
    assert.ok(!ids.includes('f1_hidden_niche'), '숨겨진 벽감은 발견 전까지 없어야 한다');
    assert.ok(!ids.includes('eska'), '숨어 있는 에스카도 마찬가지');
    assert.ok(!c.blocked.some((b) => b.id === 'f1_hidden_niche'), 'blocked에도 넣지 않는다');
  });

  test('candidates: 발견하면 목록에 나타난다', () => {
    let s = fresh();
    s.world.areas.area_1.revealed.f1_hidden_niche = true;
    const c = buildCandidates(s, ctx);
    assert.ok(c.targets.some((t) => t.id === 'f1_hidden_niche'));
  });

  test('candidates: stub 출구는 blocked로 간다', () => {
    const c = buildCandidates(fresh(), ctx);
    assert.ok(!c.targets.some((t) => t.id === 'e1_to_14'));
    assert.ok(c.blocked.some((b) => b.id === 'e1_to_14'));
  });

  test('candidates: 대상마다 적용 가능한 액션이 다르다', () => {
    const c = buildCandidates(fresh(), ctx);
    assert.ok(isApplicable(c, 'move', 'e1_to_2'));
    assert.ok(!isApplicable(c, 'search', 'e1_to_2'), '출구를 수색할 수는 없다');
    assert.ok(isApplicable(c, 'search', 'f1_mural'));
    assert.ok(!isApplicable(c, 'pick_lock', 'f1_mural'), '벽화에 자물쇠는 없다');
    assert.ok(isApplicable(c, 'climb', 'f1_pillars'), '기둥은 오를 수 있다');
    assert.ok(isApplicable(c, 'use_item', 'torch'), '소지품은 use_item 대상');
  });

  test('candidates: 동료의 allowed_actions에는 금지 액션이 없다', () => {
    const c = buildCandidates(fresh(), ctx);
    const comp = c.actors.find((a) => a.role === 'companion');
    assert.ok(comp);
    assert.ok(!comp.allowed_actions.includes('search'));
    assert.ok(!comp.allowed_actions.includes('force_door'));
    assert.ok(comp.allowed_actions.includes('attack_melee'));
  });

  test('candidates: 시계와 광원이 그대로 실린다', () => {
    const c = buildCandidates(lit(fresh()), ctx);
    assert.equal(c.clock.in_darkness, false);
    assert.equal(c.clock.light_remaining, 9);
    assert.equal(c.clock.round, 1);
  });

  test('candidates: 이 구역의 적만 목록에 오른다', () => {
    let s = lit(fresh());
    s = applyAction(s, { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' }, ctx).state;
    s = applyAction(s, { actor: 'pc', action_id: 'move', target_id: 'e1_to_2' }, ctx).state;
    const c = buildCandidates(s, ctx);
    const monsters = c.targets.filter((t) => t.kind === 'monster');
    assert.equal(monsters.length, 3, '2번 방 매복 3마리');
    assert.ok(monsters.every((m) => m.attitude === 'hostile'));
  });

  test('candidates: 프롬프트에 후보와 플레이어 입력이 모두 들어간다', () => {
    const c = buildCandidates(fresh(), ctx);
    const p = buildCallAPrompt(c, '벽화를 살펴본다');
    assert.ok(p.includes('f1_mural'));
    assert.ok(p.includes('벽화를 살펴본다'));
    const withErr = buildCallAPrompt(c, '벽화를 살펴본다', ['알 수 없는 action_id: teleport']);
    assert.ok(withErr.includes('거부된 이유'));
    assert.ok(withErr.includes('teleport'));
  });

  // ══════════════════════════════════════════════════════
  // 검증
  // ══════════════════════════════════════════════════════

  test('validate: 정상 응답을 통과시키고 모르는 필드는 버린다', () => {
    const c = buildCandidates(fresh(), ctx);
    const v = validateCallA(
      ok({ actor: 'pc', action_id: 'search', target_id: 'f1_mural', dc_tier: 'normal', 딴짓: 1 }),
      c,
      ctx.ruleset
    );
    assert.ok(v.ok, v.errors.join(' / '));
    assert.deepEqual(v.value.resolution, {
      actor: 'pc',
      action_id: 'search',
      target_id: 'f1_mural',
      dc_tier: 'normal',
    });
  });

  test('validate: 없는 액션·대상은 거부한다', () => {
    const c = buildCandidates(fresh(), ctx);
    assert.ok(!validateCallA(ok({ actor: 'pc', action_id: 'teleport', target_id: 'f1_mural' }), c, ctx.ruleset).ok);
    assert.ok(!validateCallA(ok({ actor: 'pc', action_id: 'search', target_id: 'f9_없음' }), c, ctx.ruleset).ok);
    assert.ok(!validateCallA(ok({ actor: '용병', action_id: 'search', target_id: 'f1_mural' }), c, ctx.ruleset).ok);
  });

  test('validate: 대상에 안 맞는 액션은 거부하고 가능한 목록을 알려준다', () => {
    const c = buildCandidates(fresh(), ctx);
    const v = validateCallA(ok({ actor: 'pc', action_id: 'pick_lock', target_id: 'f1_mural' }), c, ctx.ruleset);
    assert.ok(!v.ok);
    assert.ok(v.errors[0].includes('search'), '재요청 때 쓸 수 있게 가능 액션을 붙여야 한다');
  });

  test('validate: 숨겨진 대상과 blocked 대상은 고를 수 없다', () => {
    const c = buildCandidates(fresh(), ctx);
    assert.ok(!validateCallA(ok({ actor: 'pc', action_id: 'search', target_id: 'f1_hidden_niche' }), c, ctx.ruleset).ok);
    const v = validateCallA(ok({ actor: 'pc', action_id: 'move', target_id: 'e1_to_14' }), c, ctx.ruleset);
    assert.ok(!v.ok);
    assert.ok(v.errors[0].includes('선택할 수 없는'));
  });

  test('validate: 숫자 DC나 알 수 없는 등급은 거부한다', () => {
    const c = buildCandidates(fresh(), ctx);
    assert.ok(!validateCallA(ok({ actor: 'pc', action_id: 'search', target_id: 'f1_mural', dc_tier: '12' }), c, ctx.ruleset).ok);
    assert.ok(!validateCallA(ok({ actor: 'pc', action_id: 'search', target_id: 'f1_mural', dc_tier: 'very_hard' }), c, ctx.ruleset).ok);
    assert.ok(!validateCallA(ok({ actor: 'pc', action_id: 'search', target_id: 'f1_mural', stat: 'LUK' }), c, ctx.ruleset).ok);
  });

  test('validate: 동료는 player_ordered 없이 지정할 수 없다', () => {
    const c = buildCandidates(fresh(), ctx);
    assert.ok(!validateCallA(ok({ actor: 'elbin', action_id: 'attack_melee', target_id: 'area_1' }), c, ctx.ruleset).ok);
    const good = validateCallA(
      ok({ actor: 'elbin', action_id: 'listen', target_id: 'area_1', player_ordered: true }),
      c,
      ctx.ruleset
    );
    assert.ok(good.ok, good.errors.join(' / '));

    // 동료가 할 수 없는 액션은 지시해도 안 된다
    assert.ok(
      !validateCallA(
        ok({ actor: 'elbin', action_id: 'search', target_id: 'f1_mural', player_ordered: true }),
        c,
        ctx.ruleset
      ).ok,
      '동료의 금지 액션은 지시로도 열리지 않는다'
    );
  });

  test('validate: 여러 개나 0개를 돌려주면 거부한다', () => {
    const c = buildCandidates(fresh(), ctx);
    const two = { interpretation: 'x', unclear: false, resolutions: [
      { actor: 'pc', action_id: 'search', target_id: 'f1_mural' },
      { actor: 'pc', action_id: 'listen', target_id: 'area_1' },
    ] };
    assert.ok(!validateCallA(two, c, ctx.ruleset).ok);
    assert.ok(!validateCallA({ interpretation: 'x', unclear: false, resolutions: [] }, c, ctx.ruleset).ok);
  });

  test('validate: unclear는 resolutions가 비고 질문이 있어야 한다', () => {
    const c = buildCandidates(fresh(), ctx);
    const good = validateCallA(
      { interpretation: '', unclear: true, clarify_question: '어느 쪽 벽을 말하는 건가?', resolutions: [] },
      c,
      ctx.ruleset
    );
    assert.ok(good.ok);
    assert.equal(good.value.resolution, null);

    assert.ok(!validateCallA({ interpretation: '', unclear: true, resolutions: [] }, c, ctx.ruleset).ok, '질문이 없다');
    assert.ok(
      !validateCallA(
        { interpretation: '', unclear: true, clarify_question: 'q', resolutions: [{ actor: 'pc', action_id: 'listen', target_id: 'area_1' }] },
        c,
        ctx.ruleset
      ).ok,
      'unclear인데 행동이 있다'
    );
  });

  test('validate: 형태가 아예 틀리면 거부한다', () => {
    const c = buildCandidates(fresh(), ctx);
    assert.ok(!validateCallA(null, c, ctx.ruleset).ok);
    assert.ok(!validateCallA('문자열', c, ctx.ruleset).ok);
    assert.ok(!validateCallA({ interpretation: 1, unclear: 'yes', resolutions: {} }, c, ctx.ruleset).ok);
  });

  // ══════════════════════════════════════════════════════
  // 재시도 루프
  // ══════════════════════════════════════════════════════

  test('callA: 한 번에 통과하면 재요청하지 않는다', async () => {
    const client = mockClient([ok({ actor: 'pc', action_id: 'search', target_id: 'f1_mural' })]);
    const r = await callA({ client, state: fresh(), ctx, playerInput: '벽화를 본다' });
    assert.ok(!r.unclear);
    assert.equal(r.attempts, 1);
    assert.equal(client.calls.length, 1);
    assert.equal(r.resolution.action_id, 'search');
  });

  test('callA: 첫 응답이 틀리면 오류를 붙여 한 번 더 묻는다', async () => {
    const client = mockClient([
      ok({ actor: 'pc', action_id: 'teleport', target_id: 'f1_mural' }),
      ok({ actor: 'pc', action_id: 'search', target_id: 'f1_mural' }),
    ]);
    const r = await callA({ client, state: fresh(), ctx, playerInput: '벽화를 본다' });
    assert.ok(!r.unclear);
    assert.equal(r.attempts, 2);
    assert.equal(client.calls.length, 2);
    assert.ok(client.calls[1].user.includes('거부된 이유'), '재요청에 오류가 실려야 한다');
    assert.ok(client.calls[1].user.includes('teleport'));
  });

  test('callA: 끝까지 실패하면 예외 대신 unclear로 떨어진다', async () => {
    const client = mockClient([ok({ actor: 'pc', action_id: 'teleport', target_id: 'f1_mural' })]);
    const r = await callA({ client, state: fresh(), ctx, playerInput: '순간이동' });
    assert.ok(r.unclear);
    assert.equal(r.resolution, null);
    assert.ok(r.clarify_question);
    assert.ok(r.errors.length > 0);
    assert.equal(client.calls.length, 2);
  });

  test('callA: 네트워크 오류도 루프를 죽이지 않는다', async () => {
    const client = mockClient([new Error('타임아웃')]);
    const r = await callA({ client, state: fresh(), ctx, playerInput: '벽화를 본다' });
    assert.ok(r.unclear);
    assert.ok(r.errors.some((e) => e.includes('타임아웃')));
  });

  test('callA: 오류 후 성공하면 정상 진행한다', async () => {
    const client = mockClient([new Error('일시 오류'), ok({ actor: 'pc', action_id: 'listen', target_id: 'area_1' })]);
    const r = await callA({ client, state: fresh(), ctx, playerInput: '귀를 기울인다' });
    assert.ok(!r.unclear);
    assert.equal(r.attempts, 2);
  });

  test('callA: 프롬프트에 스키마가 함께 전달된다', async () => {
    const client = mockClient([ok({ actor: 'pc', action_id: 'listen', target_id: 'area_1' })]);
    await callA({ client, state: fresh(), ctx, playerInput: '듣는다' });
    assert.equal(client.calls[0].schema, CALL_A_SCHEMA);
    assert.ok(client.calls[0].system.includes('숫자를 쓰지 않는다'));
  });

  // ══════════════════════════════════════════════════════
  // 엔진과의 접합 — 여기가 핵심
  // ══════════════════════════════════════════════════════

  test('통합: callA가 낸 resolution은 엔진에서 거부되지 않는다', async () => {
    const cases = [
      { input: '벽화를 살펴본다', res: { actor: 'pc', action_id: 'search', target_id: 'f1_mural', dc_tier: 'normal' } },
      { input: '동쪽으로 간다', res: { actor: 'pc', action_id: 'move', target_id: 'e1_to_2' } },
      { input: '기둥을 오른다', res: { actor: 'pc', action_id: 'climb', target_id: 'f1_pillars', dc_tier: 'normal' } },
      { input: '귀를 기울인다', res: { actor: 'pc', action_id: 'listen', target_id: 'area_1' } },
    ];
    for (const c of cases) {
      const s = lit(fresh());
      const r = await callA({ client: mockClient([ok(c.res)]), state: s, ctx, playerInput: c.input });
      assert.ok(!r.unclear, `${c.input}: unclear로 떨어졌다`);
      const { event } = applyAction(s, r.resolution, ctx);
      assert.notEqual(event.outcome, 'rejected', `${c.input}: 엔진이 거부했다 — ${event.rejected}`);
    }
  });

  test('통합: 검증을 통과한 것만 엔진에 닿는다', async () => {
    const s = lit(fresh());
    const before = JSON.stringify(s);
    const client = mockClient([ok({ actor: 'pc', action_id: 'move', target_id: 'e1_to_14' })]); // stub
    const r = await callA({ client, state: s, ctx, playerInput: '북쪽으로 간다' });
    assert.ok(r.unclear, 'stub 출구는 검증에서 걸러져야 한다');
    assert.equal(JSON.stringify(s), before, '상태는 손대지 않는다');
  });

  // ══════════════════════════════════════════════════════
  // 응답 파싱
  // ══════════════════════════════════════════════════════

  test('parseJsonLoose: 코드펜스와 잡텍스트를 견딘다', () => {
    assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 });
    assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(parseJsonLoose('```\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(parseJsonLoose('네, 답은 이렇습니다: {"a":1} 이상입니다.'), { a: 1 });
    let threw = false;
    try {
      parseJsonLoose('완전히 JSON이 아님');
    } catch {
      threw = true;
    }
    assert.ok(threw);
  });
}