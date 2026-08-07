/**
 * Call B에 넘길 사실 명세를 만든다.
 *
 * 여기 적힌 것만이 일어난 일이다. LLM은 이걸 문장으로 옮길 뿐,
 * 더하거나 뒤집을 수 없다. 결과는 이미 확정되어 있다.
 *
 * 순수 함수다.
 */

import { unsurfacedMemories } from '../core/state.js';

const OUTCOME = { success: '성공', fail: '실패', rejected: '시도 불가' };

export function buildNarrationFacts({ stateBefore, stateAfter, event, ctx }) {
  const { ruleset, module } = ctx;
  const areaId = stateAfter.party.areaId;
  const area = module.areas.find((a) => a.id === areaId);
  const st = stateAfter.world.areas[areaId];

  const actor = stateAfter.characters[event.actor];
  const action = ruleset.actions.find((a) => a.id === event.action_id);

  const facts = {
    what_happened: {
      actor: actor?.name ?? event.actor,
      action: action?.name ?? event.action_id,
      target: describeTarget(module, stateAfter, event.target_id),
      outcome: OUTCOME[event.outcome] ?? event.outcome,
      // 거부는 규칙 위반이 아니라 픽션 안의 사정으로 서술해야 한다
      blocked_reason: event.rejected ?? null,
      notes: event.notes ?? [],
    },

    roll: event.roll
      ? {
          dice: event.roll.rolls,
          used: event.roll.raw,
          mode: event.roll.mode,
          bonus: event.roll.bonus,
          total: event.roll.total,
          needed: event.roll.vs,
          margin: event.roll.total - event.roll.vs,
        }
      : null,

    changes: (event.effects ?? []).map((e) => describeEffect(e, stateAfter, module)).filter(Boolean),

    companion: event.companion
      ? {
          name: stateAfter.characters[event.companion.id]?.name,
          acts: event.companion.acts.map((a) => describeCompanionAct(a, stateAfter)),
          voice_trigger: event.companion.acts.find((a) => a.kind === 'voice')?.trigger ?? null,
          traits: stateAfter.characters[event.companion.id]?.voice?.traits ?? [],
          speech_note: stateAfter.characters[event.companion.id]?.voice?.speech_note ?? null,
        }
      : null,

    scene: {
      area: area.name,
      first_visit: st.entered <= 1 && event.effects?.some((e) => e.type === 'move'),
      sensory: area.sensory ?? {},
      light: stateAfter.clock.inDarkness
        ? '완전한 어둠'
        : `${stateAfter.clock.light.source ?? '광원'} · 남은 ${stateAfter.clock.light.remainingRounds}라운드`,
      light_running_out: !stateAfter.clock.inDarkness && stateAfter.clock.light.remainingRounds <= 3,
      just_went_dark:
        !stateBefore.clock.inDarkness && stateAfter.clock.inDarkness,
    },

    present: presentBeings(stateAfter, areaId),

    unsurfaced_memories: unsurfacedMemories(stateAfter, areaId),

    party: Object.values(stateAfter.characters).map((c) => ({
      id: c.id,
      name: c.name,
      hp: `${c.hp.current}/${c.hp.max}`,
      hurt: c.hp.current / c.hp.max <= 0.5,
      conditions: (c.conditions ?? []).map((x) => x.id),
    })),

    guidance: ruleset.guidance ?? {},
  };

  return facts;
}

function describeTarget(module, state, targetId) {
  if (!targetId) return null;
  const being = state.npcs[targetId] ?? state.monsters[targetId];
  if (being) return being.name;
  for (const a of module.areas) {
    if (a.id === targetId) return a.name;
    for (const ex of a.exits ?? []) if (ex.id === targetId) return `${ex.dir}쪽 ${ex.desc}`;
    const f = findFeature(a.features ?? [], targetId);
    if (f) return f.name ?? f.id;
  }
  const item = state.characters.pc.inventory?.find((i) => i.id === targetId);
  return item?.name ?? targetId;
}

function findFeature(features, id) {
  for (const f of features) {
    if (f.id === id) return f;
    const d = findFeature(f.children ?? [], id);
    if (d) return d;
  }
  return null;
}

function nameOf(state, id) {
  return (
    state.npcs[id]?.name ?? state.monsters[id]?.name ?? state.characters[id]?.name ?? id
  );
}

function describeEffect(e, state, module) {
  switch (e.type) {
    case 'move':
      return `${module.areas.find((a) => a.id === e.to)?.name}으로 이동했다`;
    case 'reveal':
      return `${e.name}을(를) 찾아냈다`;
    case 'loot':
      return `${e.item}을(를) 손에 넣었다${e.value_gp ? ` (${e.value_gp} gp 가치)` : ''}`;
    case 'discovery':
      return e.text;
    case 'hp':
      return `${nameOf(state, e.target)}이(가) 피해를 입었다 (남은 체력 ${e.remaining})`;
    case 'death':
      return `${nameOf(state, e.target)}이(가) 쓰러졌다`;
    case 'spawn':
      return `${e.count}마리가 나타났다`;
    case 'npc_move':
      return `${nameOf(state, e.npc)}이(가) 자리를 떴다`;
    case 'attitude':
      return `${nameOf(state, e.npc)}의 태도가 ${e.from}에서 ${e.to}로 바뀌었다`;
    case 'condition':
      return `${nameOf(state, e.target)}이(가) ${e.apply} 상태가 되었다`;
    case 'encounter':
      return `조우: ${e.desc}`;
    case 'noise':
      return '큰 소리가 났다';
    case 'light':
      if (e.action === 'lit') return '광원을 켰다';
      if (e.action === 'expired') return '광원이 다 타서 꺼졌다';
      if (e.action === 'extinguished') return '광원이 꺼졌다';
      if (e.action === 'ride_along') return '이미 켜진 광원이 있어 새로 켜지 않았다';
      return null;
    default:
      return null;
  }
}

function describeCompanionAct(a, state) {
  if (a.kind === 'attack') {
    return a.hit
      ? `${nameOf(state, a.target)}을(를) 공격해 맞혔다`
      : `${nameOf(state, a.target)}을(를) 공격했지만 빗나갔다`;
  }
  if (a.kind === 'cure') return '치유 주문으로 상처를 덮었다';
  if (a.kind === 'voice') return null;
  return null;
}

function presentBeings(state, areaId) {
  const out = [];
  for (const n of Object.values(state.npcs)) {
    if (n.location !== areaId || !n.alive) continue;
    if (n.hidden && !state.world.areas[areaId].revealed[n.id]) continue;
    out.push({ id: n.id, name: n.name, attitude: n.attitude, traits: n.traits ?? [] });
  }
  for (const m of Object.values(state.monsters)) {
    if (m.areaId !== areaId || !m.alive) continue;
    out.push({ id: m.id, name: m.name, attitude: m.attitude, traits: [] });
  }
  return out;
}