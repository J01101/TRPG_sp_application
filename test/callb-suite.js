/**
 * Call B 검증.
 *
 * 여기서 봐야 할 것은 하나다 — 서술이 규칙을 넘어설 수 없는가.
 * 결과는 이미 확정되어 있고, Call B가 상태에 남길 수 있는 흔적은
 * surfaced_memory_ids 하나뿐이다.
 */

import { newGame, surfaceMemories, memoryId, unsurfacedMemories } from '../src/core/state.js';
import { applyAction } from '../src/core/reducer.js';
import { buildNarrationFacts } from '../src/llm/narration.js';
import { callB, validateCallB, fallbackNarration, buildCallBPrompt, CALL_B_SCHEMA } from '../src/llm/callB.js';

export function defineCallBSuite({ test, assert, ctx }) {
  const LIGHT = { actor: 'pc', action_id: 'use_item', target_id: 'torch' };

  /** 대본을 돌리고 마지막 턴의 before/after/event를 돌려준다 */
  function turn(script, seed = 'callb') {
    let s = newGame(ctx, { seed });
    let before = s;
    let event = null;
    for (const r of script) {
      before = s;
      const res = applyAction(s, r, ctx);
      s = res.state;
      event = res.event;
    }
    return { stateBefore: before, stateAfter: s, event };
  }

  const factsOf = (script, seed) => {
    const t = turn(script, seed);
    return { ...t, facts: buildNarrationFacts({ ...t, ctx }) };
  };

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

  const say = (narration, extra = {}) => ({
    narration,
    companion_line: null,
    npc_lines: [],
    surfaced_memory_ids: [],
    ...extra,
  });

  // ══════════════════════════════════════════════════════
  // 사실 명세
  // ══════════════════════════════════════════════════════

  test('facts: 주사위 눈과 필요 수치가 그대로 실린다', () => {
    const { facts } = factsOf([LIGHT, { actor: 'pc', action_id: 'search', target_id: 'f1_mural' }]);
    assert.ok(facts.roll);
    assert.equal(facts.roll.needed, 12);
    assert.equal(facts.roll.total, facts.roll.used + facts.roll.bonus);
    assert.equal(facts.roll.margin, facts.roll.total - facts.roll.needed);
  });

  test('facts: 판정이 없는 행동은 roll이 null이다', () => {
    const { facts } = factsOf([LIGHT]);
    assert.equal(facts.roll, null);
    assert.ok(facts.changes.some((c) => c.includes('광원')));
  });

  test('facts: 거부된 행동은 blocked_reason으로 넘어간다', () => {
    const { facts } = factsOf([LIGHT, { actor: 'pc', action_id: 'move', target_id: 'e1_to_14' }]);
    assert.equal(facts.what_happened.outcome, '시도 불가');
    assert.ok(facts.what_happened.blocked_reason);
  });

  test('facts: 광원이 꺼진 순간을 표시한다', () => {
    let s = newGame(ctx, { seed: 'dark' });
    let before = s;
    s = applyAction(s, LIGHT, ctx).state;
    let event;
    for (let i = 0; i < 9; i++) {
      before = s;
      const res = applyAction(s, { actor: 'pc', action_id: 'listen', target_id: 'area_1' }, ctx);
      s = res.state;
      event = res.event;
    }
    const facts = buildNarrationFacts({ stateBefore: before, stateAfter: s, event, ctx });
    assert.equal(facts.scene.just_went_dark, true);
    assert.equal(facts.scene.light, '완전한 어둠');
  });

  test('facts: 광원이 얼마 안 남으면 신호를 준다', () => {
    const script = [LIGHT];
    for (let i = 0; i < 7; i++) script.push({ actor: 'pc', action_id: 'listen', target_id: 'area_1' });
    const { facts } = factsOf(script, 'lowlight');
    assert.equal(facts.scene.light_running_out, true);
  });

  test('facts: 이 자리에 있는 존재만 present에 오른다', () => {
    const { facts } = factsOf([
      LIGHT,
      { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' },
      { actor: 'pc', action_id: 'move', target_id: 'e1_to_2' },
    ]);
    assert.ok(facts.present.length >= 3, '2번 방 매복');
    assert.ok(!facts.present.some((p) => p.id === 'eska'), '에스카는 4번 방으로 도주했다');
  });

  test('facts: 꺼내지 않은 기억이 목록으로 넘어간다', () => {
    const { facts } = factsOf([
      LIGHT,
      { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' },
    ]);
    const mems = facts.unsurfaced_memories;
    assert.ok(mems.length >= 1);
    assert.ok(mems.some((m) => m.holder_id === 'elbin'), '동료가 목격했다');
    assert.ok(mems[0].id.includes('#'));
    assert.ok(mems[0].summary);
  });

  test('facts: 프롬프트에 사실이 실린다', () => {
    const { facts } = factsOf([LIGHT]);
    const p = buildCallBPrompt(facts);
    assert.ok(p.includes('확정된 사실'));
    const withErr = buildCallBPrompt(facts, ['서술이 너무 길다']);
    assert.ok(withErr.includes('거부된 이유'));
  });

  // ══════════════════════════════════════════════════════
  // 검증
  // ══════════════════════════════════════════════════════

  test('validate: 정상 서술을 통과시킨다', () => {
    const { facts } = factsOf([LIGHT]);
    const v = validateCallB(say('부싯돌이 튀고, 기름 먹은 천에 불이 붙는다. 붉은 기둥들이 어둠 속에서 모습을 드러낸다.'), facts);
    assert.ok(v.ok, v.errors.join(' / '));
    assert.equal(v.value.companion_line, null);
  });

  test('validate: 빈 서술과 지나치게 긴 서술을 거부한다', () => {
    const { facts } = factsOf([LIGHT]);
    assert.ok(!validateCallB(say('   '), facts).ok);
    assert.ok(!validateCallB(say('가'.repeat(2000)), facts).ok);
  });

  test('validate: 사실에 없는 수치를 쓰면 거부한다', () => {
    const { facts } = factsOf([LIGHT]);
    const v = validateCallB(say('횃불이 타오른다. 앞으로 47라운드는 버틸 것 같다.'), facts);
    assert.ok(!v.ok);
    assert.ok(v.errors.some((e) => e.includes('47')));
  });

  test('validate: 사실에 있는 수치는 허용한다', () => {
    const { facts } = factsOf([LIGHT]);
    const n = facts.scene.light.match(/\d+/)[0];
    assert.ok(validateCallB(say(`불빛이 타오른다. 남은 시간은 ${n}라운드.`), facts).ok);
  });

  test('validate: 숫자 검사는 끌 수 있다', () => {
    const { facts } = factsOf([LIGHT]);
    assert.ok(validateCallB(say('47개의 기둥이 늘어서 있다.'), facts, { checkDigits: false }).ok);
  });

  test('validate: 이 자리에 없는 인물의 대사를 거부한다', () => {
    const { facts } = factsOf([LIGHT]);
    const v = validateCallB(say('조용하다.', { npc_lines: [{ npc_id: 'eska', line: '누구냐' }] }), facts);
    assert.ok(!v.ok);
    assert.ok(v.errors[0].includes('없는 인물'));
  });

  test('validate: 차례가 아닌데 동료가 말하면 거부한다', () => {
    const { facts } = factsOf([LIGHT]);
    facts.companion = null;
    const v = validateCallB(say('조용하다.', { companion_line: '조심해.' }), facts);
    assert.ok(!v.ok);
    assert.ok(v.errors.some((e) => e.includes('말할 차례')));
  });

  test('validate: 존재하지 않는 기억은 꺼낼 수 없다', () => {
    const { facts } = factsOf([LIGHT]);
    const v = validateCallB(say('조용하다.', { surfaced_memory_ids: ['elbin#999'] }), facts);
    assert.ok(!v.ok);
    assert.ok(v.errors[0].includes('꺼낼 수 없는'));
  });

  test('validate: 형태가 틀리면 거부한다', () => {
    const { facts } = factsOf([LIGHT]);
    assert.ok(!validateCallB(null, facts).ok);
    assert.ok(!validateCallB({ narration: '좋다', npc_lines: '배열아님', surfaced_memory_ids: [] }, facts).ok);
  });

  // ══════════════════════════════════════════════════════
  // 재시도와 대체 서술
  // ══════════════════════════════════════════════════════

  test('callB: 한 번에 통과하면 재요청하지 않는다', async () => {
    const t = turn([LIGHT]);
    const client = mockClient([say('불이 붙는다. 벽화의 붉은색이 되살아난다.')]);
    const r = await callB({ client, ...t, ctx });
    assert.equal(r.attempts, 1);
    assert.equal(r.fallback, false);
    assert.equal(client.calls[0].schema, CALL_B_SCHEMA);
  });

  test('callB: 수치를 지어내면 오류를 붙여 다시 묻는다', async () => {
    const t = turn([LIGHT]);
    const client = mockClient([
      say('횃불이 88라운드는 버틸 듯하다.'),
      say('횃불이 한동안은 버틸 듯하다.'),
    ]);
    const r = await callB({ client, ...t, ctx });
    assert.equal(r.attempts, 2);
    assert.equal(r.fallback, false);
    assert.ok(client.calls[1].user.includes('88'));
  });

  test('callB: 끝까지 실패하면 템플릿 서술로 진행한다', async () => {
    const t = turn([LIGHT, { actor: 'pc', action_id: 'search', target_id: 'f1_mural' }]);
    const client = mockClient([say('벽화에서 99개의 뿔이 보인다.')]);
    const r = await callB({ client, ...t, ctx });
    assert.equal(r.fallback, true);
    assert.ok(r.narration.length > 0);
    assert.ok(r.errors.length > 0);
  });

  test('callB: 네트워크 오류에도 서술이 나온다', async () => {
    const t = turn([LIGHT]);
    const r = await callB({ client: mockClient([new Error('타임아웃')]), ...t, ctx });
    assert.equal(r.fallback, true);
    assert.ok(r.narration.includes('광원') || r.narration.length > 0);
  });

  test('callB: 온도는 Call A보다 높게 보낸다', async () => {
    const t = turn([LIGHT]);
    const client = mockClient([say('불이 붙는다.')]);
    await callB({ client, ...t, ctx });
    assert.ok(client.calls[0].temperature > 0.5, '서술은 판단보다 풀어둔다');
  });

  test('fallback: 거부된 행동도 픽션 안에서 서술된다', () => {
    const { facts } = factsOf([LIGHT, { actor: 'pc', action_id: 'move', target_id: 'e1_to_14' }]);
    const f = fallbackNarration(facts);
    assert.ok(f.narration.length > 0);
    assert.ok(!f.narration.includes('stub'), '규칙 용어가 새어나가면 안 된다');
    assert.ok(!f.narration.includes('rejected'));
  });

  // ══════════════════════════════════════════════════════
  // 기억 표시 — Call B가 상태에 남기는 유일한 흔적
  // ══════════════════════════════════════════════════════

  test('memory: 꺼낸 기억만 surfaced로 바뀐다', () => {
    const t = turn([LIGHT, { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' }]);
    const before = unsurfacedMemories(t.stateAfter, t.stateAfter.party.areaId);
    assert.ok(before.length >= 1);

    const after = surfaceMemories(t.stateAfter, [before[0].id]);
    const left = unsurfacedMemories(after, after.party.areaId);
    assert.equal(left.length, before.length - 1);
    assert.ok(!left.some((m) => m.id === before[0].id));
  });

  test('memory: 표시는 원본 상태를 건드리지 않는다', () => {
    const t = turn([LIGHT, { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' }]);
    const snapshot = JSON.stringify(t.stateAfter);
    const ids = unsurfacedMemories(t.stateAfter, t.stateAfter.party.areaId).map((m) => m.id);
    surfaceMemories(t.stateAfter, ids);
    assert.equal(JSON.stringify(t.stateAfter), snapshot);
  });

  test('memory: id는 안정적이다', () => {
    const t = turn([LIGHT, { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' }]);
    const comp = t.stateAfter.characters.elbin;
    assert.equal(memoryId('elbin', comp.memories[0]), `elbin#${comp.memories[0].event_seq}`);
  });

  test('memory: 빈 목록이면 상태를 그대로 돌려준다', () => {
    const t = turn([LIGHT]);
    assert.equal(surfaceMemories(t.stateAfter, []), t.stateAfter);
  });

  // ══════════════════════════════════════════════════════
  // 한 턴 전체 — Call A는 이미 끝났다는 전제
  // ══════════════════════════════════════════════════════

  test('통합: 확정 → 서술 → 기억 표시가 한 턴 안에서 돈다', async () => {
    const t = turn([LIGHT, { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' }]);
    const mems = unsurfacedMemories(t.stateAfter, t.stateAfter.party.areaId);

    const client = mockClient([
      say('검이 어깨를 스치고, 비명이 천장을 타고 퍼진다.', {
        surfaced_memory_ids: [mems[0].id],
      }),
    ]);
    const r = await callB({ client, ...t, ctx });
    assert.equal(r.fallback, false);

    const next = surfaceMemories(t.stateAfter, r.surfaced_memory_ids);
    assert.ok(unsurfacedMemories(next, next.party.areaId).length < mems.length);

    // 서술은 판정 결과나 체력을 바꾸지 못한다
    assert.equal(next.npcs.eska.hp, t.stateAfter.npcs.eska.hp);
    assert.equal(next.clock.round, t.stateAfter.clock.round);
    assert.equal(next.characters.pc.hp.current, t.stateAfter.characters.pc.hp.current);
  });
}