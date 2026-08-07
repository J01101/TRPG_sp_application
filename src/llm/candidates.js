/**
 * Call A에 넘길 후보 목록을 만든다.
 *
 * 이 파일이 LLM의 재량 범위를 물리적으로 결정한다.
 * 여기 없는 것은 LLM이 고를 수 없고, 고르면 검증에서 떨어진다.
 *
 * 순수 함수다. 네트워크도 프롬프트 문자열도 여기 없다.
 *
 * 원칙 셋:
 * - 숨겨진 것은 목록에 넣지 않는다. 발견은 판정으로만 열린다.
 * - 갈 수 없는 곳은 targets가 아니라 blocked에 넣는다. 서술은 가능하되 선택은 불가.
 * - 대상마다 적용 가능한 액션을 함께 준다. 벽화에 자물쇠 따기를 시도하지 못하게.
 */

import { modOf } from '../data/resolvers.js';

const COMMON = ['improvise'];

export function buildCandidates(state, ctx, { recentEvents = [] } = {}) {
  const { ruleset, module } = ctx;
  const areaId = state.party.areaId;
  const area = module.areas.find((a) => a.id === areaId);
  const st = state.world.areas[areaId];

  const targets = [];
  const blocked = [];

  // ── 출구 ──────────────────────────────────────────────
  for (const ex of area.exits ?? []) {
    if (ex.hidden && !st.revealed[ex.id]) continue; // 아직 모르는 통로

    if (ex.stub || !ex.to) {
      blocked.push({
        id: ex.id,
        name: `${ex.dir}쪽 ${ex.desc}`,
        kind: 'exit',
        reason: ex.to ? '지금은 갈 수 없다' : '던전 밖으로 나가는 길',
      });
      continue;
    }

    const acts = ['move', ...COMMON];
    if (ex.kind === 'door') acts.push('listen', 'force_door');
    if (ex.locked) acts.push('pick_lock');

    targets.push({
      id: ex.id,
      name: `${ex.dir}쪽 ${ex.desc}`,
      kind: 'exit',
      applicable_actions: acts,
    });
  }

  // ── 상호작용 요소 ─────────────────────────────────────
  const walkFeatures = (features) => {
    for (const f of features ?? []) {
      const known = !f.hidden || st.revealed[f.id];
      if (!known) continue;

      const acts = ['search', ...COMMON];
      if (f.climbable) acts.push('climb');
      if (f.check?.stat === 'DEX' || f.locked) acts.push('pick_lock');

      targets.push({
        id: f.id,
        name: f.name ?? f.id,
        kind: 'feature',
        desc: f.desc ?? null,
        depleted: !!st.consumed[f.id],
        applicable_actions: acts,
      });
      walkFeatures(f.children);
    }
  };
  walkFeatures(area.features);

  // ── 구역 자체 ─────────────────────────────────────────
  targets.push({
    id: area.id,
    name: `${area.name} 전체`,
    kind: 'area',
    applicable_actions: ['listen', 'search', ...COMMON],
  });

  // ── 이 구역의 존재들 ──────────────────────────────────
  const beings = [];
  for (const n of Object.values(state.npcs)) {
    if (n.location !== areaId || !n.alive) continue;
    if (n.hidden && !st.revealed[n.id]) continue;
    beings.push({
      id: n.id,
      name: n.name,
      kind: 'npc',
      attitude: n.attitude,
      traits: n.traits ?? [],
      unsurfaced_memories: (n.memories ?? []).filter((m) => !m.surfaced).length,
    });
  }
  for (const m of Object.values(state.monsters)) {
    if (m.areaId !== areaId || !m.alive) continue;
    beings.push({ id: m.id, name: m.name, kind: 'monster', attitude: m.attitude, traits: [] });
  }
  for (const b of beings) {
    targets.push({
      id: b.id,
      name: b.name,
      kind: b.kind,
      attitude: b.attitude,
      applicable_actions: ['talk', 'attack_melee', 'attack_ranged', ...COMMON],
    });
  }

  // ── 행위자 ────────────────────────────────────────────
  const actors = [];
  for (const c of Object.values(state.characters)) {
    const forbidden = c.role === 'companion' ? (c.policy?.forbidden_actions ?? []) : [];
    const allowedByPolicy = c.role === 'companion' ? (c.policy?.allowed_actions ?? null) : null;

    const allowed = ruleset.actions
      .filter((a) => !a.modes || a.modes.includes(state.clock.mode))
      .filter((a) => !forbidden.includes(a.id))
      .filter((a) => !allowedByPolicy || allowedByPolicy.includes(a.id))
      .map((a) => a.id);

    actors.push({
      id: c.id,
      name: c.name,
      role: c.role,
      stat_mods: Object.fromEntries(ruleset.stats.map((s) => [s, modOf(c, s)])),
      hp: `${c.hp.current}/${c.hp.max}`,
      conditions: (c.conditions ?? []).map((x) => x.id),
      allowed_actions: allowed,
      note:
        c.role === 'companion'
          ? '동료는 스스로 판단해 행동한다. 플레이어가 명시적으로 지시했을 때만 actor로 지정하고 player_ordered를 true로 둘 것'
          : null,
    });
  }

  // ── 소지품 ────────────────────────────────────────────
  const items = (state.characters.pc.inventory ?? [])
    .filter((i) => (i.qty ?? 1) > 0)
    .map((i) => ({ id: i.id, name: i.name, qty: i.qty ?? 1 }));

  // ── 액션 사전 ─────────────────────────────────────────
  const actions = ruleset.actions
    .filter((a) => !a.modes || a.modes.includes(state.clock.mode))
    .map((a) => ({
      id: a.id,
      name: a.name,
      hint: a.trigger_hint ?? null,
      needs_check: !!a.check,
      note: a.note ?? null,
    }));

  return {
    clock: {
      round: state.clock.round,
      mode: state.clock.mode,
      light_remaining: state.clock.light.remainingRounds,
      in_darkness: state.clock.inDarkness,
    },
    area: {
      id: area.id,
      name: area.name,
      first_visit: st.entered <= 1,
      sensory: area.sensory ?? {},
    },
    actors,
    actions,
    targets,
    blocked,
    items,
    difficulty_tiers: ruleset.difficulty_tiers.map((t) => ({ id: t.id, hint: t.hint })),
    recent: recentEvents.slice(-4).map((e) => ({
      seq: e.seq,
      actor: e.actor,
      action: e.action_id,
      target: e.target_id,
      outcome: e.outcome,
    })),
  };
}

/** 특정 대상에 그 액션을 쓸 수 있는가 */
export function isApplicable(candidates, actionId, targetId) {
  if (actionId === 'use_item') return candidates.items.some((i) => i.id === targetId);
  const t = candidates.targets.find((x) => x.id === targetId);
  if (!t) return false;
  return t.applicable_actions.includes(actionId);
}