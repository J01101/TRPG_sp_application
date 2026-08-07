/**
 * 세로 슬라이스 완료 기준 검증 — 테스트 본문.
 *
 * 러너에 의존하지 않는다. Node에서도(test/node.js), 브라우저에서도(test/index.html)
 * 같은 이 파일을 그대로 돌린다.
 *
 * @param {(name: string, fn: () => void) => void} test  테스트 등록 함수
 * @param {object} assert  equal / deepEqual / notEqual / notDeepEqual / ok / match
 * @param {object} ctx     { ruleset, module, characters, bestiary }
 */

import { newGame } from '../src/core/state.js';
import { applyAction, step } from '../src/core/reducer.js';
import { seedFrom, nextFloat, rollExpr, rollD20, rollRatio } from '../src/core/rng.js';
import { resolveStat, resolveDC, findTarget, dcOfTier } from '../src/data/resolvers.js';

export function defineSuite({ test, assert, ctx }) {
  const fresh = (seed = 'slice-test') => newGame(ctx, { seed });
  const act = (s, r) => step(s, r, ctx);
  const one = (s, r) => applyAction(s, r, ctx);

  /**
   * 시계·광원만 격리해서 보기 위한 컨텍스트.
   * 랜덤 인카운터는 그 자체로 광원을 꺼뜨릴 수 있어서(표 3번: 돌풍),
   * 타이머를 검증할 때는 꺼둔다.
   */
  const quietCtx = {
    ...ctx,
    module: {
      ...ctx.module,
      defaults: { ...ctx.module.defaults, encounter_check_every_rounds: 9999 },
    },
  };
  const qAct = (s, r) => step(s, r, quietCtx);
  const qOne = (s, r) => applyAction(s, r, quietCtx);

  const LIGHT = { actor: 'pc', action_id: 'use_item', target_id: 'torch' };

  // ══════════════════════════════════════════════════════════
  // 1. RNG — 결정론의 토대
  // ══════════════════════════════════════════════════════════

  test('rng: 같은 시드는 같은 수열', () => {
    const a = [];
    const b = [];
    let sa = seedFrom('abc');
    let sb = seedFrom('abc');
    for (let i = 0; i < 50; i++) {
      const ra = nextFloat(sa); sa = ra.state; a.push(ra.value);
      const rb = nextFloat(sb); sb = rb.state; b.push(rb.value);
    }
    assert.deepEqual(a, b);
  });

  test('rng: 다른 시드는 다른 수열', () => {
    const r1 = nextFloat(seedFrom('abc'));
    const r2 = nextFloat(seedFrom('xyz'));
    assert.notEqual(r1.value, r2.value);
  });

  test('rng: 주사위 식 파싱과 범위', () => {
    let s = seedFrom(7);
    for (let i = 0; i < 200; i++) {
      const r = rollExpr('2d6+1', s);
      s = r.state;
      assert.equal(r.rolls.length, 2);
      assert.ok(r.total >= 3 && r.total <= 13, `2d6+1 범위 밖: ${r.total}`);
    }
    const flat = rollExpr(5, seedFrom(1));
    assert.equal(flat.total, 5);
  });

  test('rng: advantage는 높은 쪽, disadvantage는 낮은 쪽', () => {
    let s = seedFrom(99);
    for (let i = 0; i < 100; i++) {
      const adv = rollD20('advantage', s);
      assert.equal(adv.raw, Math.max(...adv.rolls));
      const dis = rollD20('disadvantage', s);
      assert.equal(dis.raw, Math.min(...dis.rolls));
      s = adv.state;
    }
  });

  test('rng: 1:6 비율 표기', () => {
    let s = seedFrom(3);
    let hits = 0;
    const N = 6000;
    for (let i = 0; i < N; i++) {
      const r = rollRatio('1:6', s);
      s = r.state;
      if (r.hit) hits++;
    }
    const rate = hits / N;
    assert.ok(rate > 0.13 && rate < 0.20, `1:6 기대치에서 벗어남: ${rate}`);
  });

  // ══════════════════════════════════════════════════════════
  // 2. 리졸버
  // ══════════════════════════════════════════════════════════

  test('resolvers: "STR|DEX"는 수정치가 높은 쪽을 고른다', () => {
    const s = fresh();
    assert.equal(resolveStat('STR|DEX', s.characters.pc), 'STR');   // 이리엘 STR+3 / DEX+1
    assert.equal(resolveStat('STR|DEX', s.characters.elbin), 'STR'); // 엘빈 STR+2 / DEX-1
    assert.equal(resolveStat('WIS', s.characters.pc), 'WIS');
  });

  test('resolvers: from_caster는 시전 능력치', () => {
    const s = fresh();
    assert.equal(resolveStat('from_caster', s.characters.elbin), 'WIS');
  });

  test('resolvers: 난이도 등급 → DC', () => {
    assert.equal(dcOfTier(ctx.ruleset, 'easy'), 9);
    assert.equal(dcOfTier(ctx.ruleset, 'normal'), 12);
    assert.equal(dcOfTier(ctx.ruleset, 'hard'), 15);
    assert.equal(dcOfTier(ctx.ruleset, 'extreme'), 18);
  });

  test('resolvers: from_target은 대상 노드의 난이도를 쓴다', () => {
    const niche = findTarget(ctx.module, 'f1_hidden_niche');
    const dc = resolveDC(ctx.ruleset, {
      actionCheck: { stat: 'WIS', dc_tier: 'from_target' },
      targetNode: niche.node,
      resolution: {},
    });
    assert.equal(dc, 12); // reveal.check.dc_tier === normal
  });

  test('resolvers: 중첩된 자식 노드도 찾는다', () => {
    const t = findTarget(ctx.module, 'f3_scroll');
    assert.equal(t.kind, 'child');
    assert.equal(t.parentId, 'f3_webs');
    assert.equal(t.areaId, 'area_3');
  });

  // ══════════════════════════════════════════════════════════
  // 3. 초기 상태
  // ══════════════════════════════════════════════════════════

  test('state: 새 게임은 1번 방, 어둠, 광원 없음에서 시작', () => {
    const s = fresh();
    assert.equal(s.party.areaId, 'area_1');
    assert.equal(s.clock.round, 0);
    assert.equal(s.clock.inDarkness, true);
    assert.equal(s.clock.light.remainingRounds, 0);
    assert.equal(s.npcs.eska.attitude, 'suspicious');
    assert.equal(s.characters.pc.hp.current, 8);
    assert.equal(s.characters.elbin.hp.current, 7);
  });

  test('state: 상태는 불변 — 원본이 변하지 않는다', () => {
    const s0 = fresh();
    const before = JSON.stringify(s0);
    act(s0, LIGHT);
    assert.equal(JSON.stringify(s0), before);
  });

  // ══════════════════════════════════════════════════════════
  // 4. 완료 기준 ① 라운드와 광원이 정확히 줄어드는가
  // ══════════════════════════════════════════════════════════

  test('완료기준①: 횃불 점화 후 매 턴 라운드와 광원이 1씩 감소', () => {
    let s = fresh();
    s = qAct(s, LIGHT);

    assert.equal(s.clock.light.source, 'torch');
    assert.equal(s.clock.inDarkness, false);
    // 점화 액션 자체가 1라운드를 쓴다: 10 → 9
    assert.equal(s.clock.round, 1);
    assert.equal(s.clock.light.remainingRounds, 9);
    assert.equal(s.characters.pc.inventory.find((i) => i.id === 'torch').qty, 1);

    const startRound = s.clock.round;
    const startLight = s.clock.light.remainingRounds;
    for (let i = 1; i <= 3; i++) {
      s = qAct(s, { actor: 'pc', action_id: 'listen', target_id: 'area_1' });
      assert.equal(s.clock.round, startRound + i);
      assert.equal(s.clock.light.remainingRounds, startLight - i);
    }
  });

  test('완료기준①: 대화는 시간을 쓰지 않는다 (turn_cost 0)', () => {
    let s = fresh();
    s = qAct(s, LIGHT);
    const r = s.clock.round;
    const l = s.clock.light.remainingRounds;
    s = qAct(s, { actor: 'pc', action_id: 'talk', target_id: 'eska' });
    assert.equal(s.clock.round, r);
    assert.equal(s.clock.light.remainingRounds, l);
  });

  test('완료기준①: 광원이 하나만 유지된다 (편승 규칙)', () => {
    let s = fresh();
    s = qAct(s, LIGHT);
    const qty = s.characters.pc.inventory.find((i) => i.id === 'torch').qty;
    const { state, event } = qOne(s, LIGHT);
    assert.ok(event.effects.some((e) => e.action === 'ride_along'));
    assert.equal(state.characters.pc.inventory.find((i) => i.id === 'torch').qty, qty);
  });

  // ══════════════════════════════════════════════════════════
  // 5. 완료 기준 ② 광원 소진 → 암흑 → disadvantage
  // ══════════════════════════════════════════════════════════

  test('완료기준②: 광원이 0이 되면 inDarkness가 서고 판정에 disadvantage가 붙는다', () => {
    let s = fresh();
    s = qAct(s, LIGHT);
    assert.equal(s.clock.inDarkness, false);

    // 남은 9라운드를 소진
    const seen = [];
    for (let i = 0; i < 9; i++) {
      const res = qOne(s, { actor: 'pc', action_id: 'listen', target_id: 'area_1' });
      s = res.state;
      seen.push(res.event);
    }
    assert.equal(s.clock.light.remainingRounds, 0);
    assert.equal(s.clock.inDarkness, true);

    const expired = seen.find((e) => e.effects.some((x) => x.action === 'expired'));
    assert.ok(expired, '광원 만료 이벤트가 기록되어야 한다');

    const { event } = qOne(s, { actor: 'pc', action_id: 'listen', target_id: 'area_1' });
    assert.equal(event.roll.mode, 'disadvantage');
    assert.equal(event.roll.rolls.length, 2);
    assert.equal(event.roll.raw, Math.min(...event.roll.rolls));
  });

  test('완료기준②: 암흑은 advantage 요청을 상쇄한다', () => {
    const s = fresh(); // 시작부터 암흑
    const { event } = one(s, { actor: 'pc', action_id: 'listen', target_id: 'area_1', advantage: 'advantage' });
    assert.equal(event.roll.mode, 'none');
  });

  // ══════════════════════════════════════════════════════════
  // 6. 완료 기준 ③ 에스카 경보 → 2번 방 매복
  // ══════════════════════════════════════════════════════════

  test('완료기준③: 에스카를 공격하면 플래그가 서고 그녀가 도주한다', () => {
    let s = fresh();
    s = act(s, LIGHT);
    const { state, event } = one(s, {
      actor: 'pc',
      action_id: 'attack_melee',
      target_id: 'eska',
      weapon_id: 'bastard_sword',
    });

    assert.equal(state.world.flags.eska_alarmed, true);
    assert.ok(event.flags_set.includes('eska_alarmed'));
    assert.equal(state.npcs.eska.location, 'area_4');
    assert.ok(event.effects.some((e) => e.type === 'npc_move' && e.npc === 'eska'));
  });

  test('완료기준③: 경보 후 2번 방에 진입하면 적대 에터캡 3마리가 매복해 있다', () => {
    let s = fresh();
    s = act(s, LIGHT);
    s = act(s, { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' });

    // 매복은 진입 시점에 배치된다 (본 적 없는 방에 미리 몬스터를 만들지 않는다)
    const before = Object.values(s.monsters).filter((m) => m.areaId === 'area_2');
    assert.equal(before.length, 0, '진입 전에는 배치되지 않는다');

    s = act(s, { actor: 'pc', action_id: 'move', target_id: 'e1_to_2' });
    assert.equal(s.party.areaId, 'area_2');

    const ambush = Object.values(s.monsters).filter((m) => m.areaId === 'area_2' && m.alive);
    assert.equal(ambush.length, 3);
    assert.ok(ambush.every((m) => m.attitude === 'hostile'));
    assert.ok(ambush.every((m) => m.monsterId === 'ettercap'));
    assert.equal(ambush[0].hp, 14);
    assert.equal(ambush[0].ac, 12);
  });

  test('완료기준③: 공격하지 않으면 매복은 생기지 않는다', () => {
    let s = fresh();
    s = act(s, LIGHT);
    s = act(s, { actor: 'pc', action_id: 'move', target_id: 'e1_to_2' });
    const inArea2 = Object.values(s.monsters).filter((m) => m.areaId === 'area_2');
    assert.equal(inArea2.length, 0);
    assert.equal(s.world.flags.eska_alarmed, undefined);
  });

  test('완료기준③: 목격자인 동료의 기억에 사건이 남는다', () => {
    let s = fresh();
    s = act(s, LIGHT);
    const { state, event } = one(s, {
      actor: 'pc',
      action_id: 'attack_melee',
      target_id: 'eska',
      weapon_id: 'bastard_sword',
    });
    assert.ok(event.witnesses.includes('elbin'));
    const mem = state.characters.elbin.memories;
    assert.equal(mem.length, 1);
    assert.equal(mem[0].role, 'witness');
    assert.equal(mem[0].surfaced, false);
    assert.ok(mem[0].valence < 0);
  });

  // ══════════════════════════════════════════════════════════
  // 7. 완료 기준 ④ 결정론
  // ══════════════════════════════════════════════════════════

  const SCRIPT = [
    LIGHT,
    { actor: 'pc', action_id: 'search', target_id: 'f1_mural' },
    { actor: 'pc', action_id: 'listen', target_id: 'area_1' },
    { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' },
    { actor: 'pc', action_id: 'move', target_id: 'e1_to_2' },
    { actor: 'pc', action_id: 'search', target_id: 'f2_bundles' },
    { actor: 'pc', action_id: 'attack_melee', target_id: 'ettercap_1', weapon_id: 'bastard_sword' },
    { actor: 'pc', action_id: 'move', target_id: 'e2_to_3' },
    { actor: 'pc', action_id: 'search', target_id: 'f3_webs' },
    { actor: 'pc', action_id: 'listen', target_id: 'area_3' },
  ];

  /** 대본을 돌리고 상태와 이벤트를 함께 돌려준다. 로그는 더 이상 상태의 일부가 아니다. */
  function run(seed, script = SCRIPT, c = ctx) {
    let s = newGame(c, { seed });
    const events = [];
    for (const r of script) {
      const res = applyAction(s, r, c);
      s = res.state;
      events.push(res.event);
    }
    return { state: s, events };
  }

  test('완료기준④: 같은 시드 + 같은 입력 = 완전히 동일한 로그', () => {
    const a = run('determinism');
    const b = run('determinism');
    assert.equal(a.events.length, SCRIPT.length);
    assert.deepEqual(a.events, b.events);
    assert.deepEqual(a.state.characters, b.state.characters);
    assert.deepEqual(a.state.npcs, b.state.npcs);
    assert.deepEqual(a.state.monsters, b.state.monsters);
    assert.equal(a.state.rng, b.state.rng);
  });

  test('완료기준④: 다른 시드는 다른 결과를 낸다', () => {
    const a = run('seed-A');
    const b = run('seed-B');
    const rollsA = a.events.map((e) => e.roll?.raw ?? null);
    const rollsB = b.events.map((e) => e.roll?.raw ?? null);
    assert.notDeepEqual(rollsA, rollsB);
  });

  test('완료기준④: 10턴을 돌려도 상태가 깨지지 않는다', () => {
    const { state: s, events } = run('sanity');
    assert.ok(s.clock.round > 0);
    assert.ok(s.characters.pc.hp.current <= s.characters.pc.hp.max);
    assert.ok(s.characters.pc.hp.current >= 0);
    assert.ok(Number.isInteger(s.clock.light.remainingRounds));
    assert.ok(s.clock.light.remainingRounds >= 0);
    assert.equal(s.log, undefined, '로그는 상태에 들어 있지 않아야 한다');
    for (const e of events) {
      assert.ok(['success', 'fail', 'rejected'].includes(e.outcome), `이상한 outcome: ${e.outcome}`);
      assert.ok(Number.isInteger(e.seq));
    }
    // seq는 빠짐없이 1씩 증가
    events.forEach((e, i) => assert.equal(e.seq, i + 1));
  });

  // ══════════════════════════════════════════════════════════
  // 8. 가드 — LLM이 헛소리를 해도 상태가 오염되지 않아야 한다
  // ══════════════════════════════════════════════════════════

  test('가드: stub 출구로는 이동할 수 없다', () => {
    let s = fresh();
    s = act(s, LIGHT);
    const before = s.clock.round;
    const { state, event } = one(s, { actor: 'pc', action_id: 'move', target_id: 'e1_to_14' });
    assert.equal(event.outcome, 'rejected');
    assert.match(event.rejected, /stub/);
    assert.equal(state.party.areaId, 'area_1');
    assert.equal(state.clock.round, before, '거부된 행동은 시간을 쓰지 않는다');
  });

  test('가드: 발견되지 않은 비밀 통로로는 이동할 수 없다', () => {
    let s = fresh();
    s = act(s, LIGHT);
    s = act(s, { actor: 'pc', action_id: 'move', target_id: 'e1_to_2' });
    s = act(s, { actor: 'pc', action_id: 'move', target_id: 'e2_to_3' });
    const { event } = one(s, { actor: 'pc', action_id: 'move', target_id: 'e3_to_4' });
    assert.equal(event.outcome, 'rejected');
  });

  test('가드: 다른 구역의 대상은 조작할 수 없다', () => {
    let s = fresh();
    s = act(s, LIGHT);
    const { event } = one(s, { actor: 'pc', action_id: 'search', target_id: 'f3_webs' });
    assert.equal(event.outcome, 'rejected');
  });

  test('가드: 존재하지 않는 액션은 거부된다', () => {
    const s = fresh();
    const { event } = one(s, { actor: 'pc', action_id: 'teleport', target_id: 'area_3' });
    assert.equal(event.outcome, 'rejected');
  });

  test('가드: 소지하지 않은 물품은 쓸 수 없다', () => {
    const s = fresh();
    const { event } = one(s, { actor: 'pc', action_id: 'use_item', target_id: 'lantern' });
    assert.equal(event.outcome, 'rejected');
  });

  test('가드: 동료는 금지된 액션을 스스로 하지 않지만, 지시하면 한다', () => {
    let s = fresh();
    s = act(s, LIGHT);
    const auto = one(s, { actor: 'elbin', action_id: 'search', target_id: 'f1_mural' });
    assert.equal(auto.event.outcome, 'rejected');

    const ordered = one(s, {
      actor: 'elbin',
      action_id: 'search',
      target_id: 'f1_mural',
      player_ordered: true,
    });
    assert.notEqual(ordered.event.outcome, 'rejected');
  });

  // ══════════════════════════════════════════════════════════
  // 9. 발견과 전리품
  // ══════════════════════════════════════════════════════════

  test('발견: 벽화를 수색하면 숨겨진 벽감과 황소뿔이 나온다 (성공 시)', () => {
    // 성공이 나올 때까지 시드를 바꿔가며 찾는다 — 판정 자체는 확률이므로
    let found = null;
    for (const seed of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
      let s = newGame(ctx, { seed });
      s = act(s, LIGHT);
      const { state, event } = one(s, { actor: 'pc', action_id: 'search', target_id: 'f1_mural' });
      if (event.outcome === 'success' && event.effects.some((e) => e.type === 'loot')) {
        found = { state, event };
        break;
      }
    }
    assert.ok(found, '8개 시드 중 최소 하나는 수색에 성공해야 한다');
    assert.ok(found.state.characters.pc.inventory.some((i) => i.id === 'silver_bull_horn'));
    assert.equal(found.state.world.areas.area_1.revealed.f1_hidden_niche, true);
  });

  test('발견: 같은 전리품을 두 번 얻을 수 없다', () => {
    let s = fresh('loot-twice');
    s = act(s, LIGHT);
    for (let i = 0; i < 12; i++) {
      s = act(s, { actor: 'pc', action_id: 'search', target_id: 'f1_mural' });
    }
    const horns = s.characters.pc.inventory.filter((i) => i.id === 'silver_bull_horn');
    assert.ok(horns.length <= 1, `황소뿔이 ${horns.length}개 — 중복 획득`);
  });

  // ══════════════════════════════════════════════════════════
  // 10. 동료
  // ══════════════════════════════════════════════════════════

  test('동료: 적대 개체가 있으면 오더 없이 스스로 공격한다', () => {
    let s = fresh('companion-fight');
    s = act(s, LIGHT);
    s = act(s, { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' });
    s = act(s, { actor: 'pc', action_id: 'move', target_id: 'e1_to_2' });

    const { event } = one(s, { actor: 'pc', action_id: 'listen', target_id: 'area_2' });
    const attacks = event.companion?.acts?.filter((a) => a.kind === 'attack') ?? [];
    assert.equal(attacks.length, 1, '동료가 매복한 에터캡을 공격해야 한다');
  });

  test('동료: 10턴 안에 두 번 이상 먼저 말을 건다', () => {
    const { events } = run('voice-check');
    const voices = events.filter((e) => e.companion?.acts?.some((a) => a.kind === 'voice'));
    assert.ok(voices.length >= 2, `동료 발언이 ${voices.length}회 — 2회 이상이어야 한다`);
  });
}