/**
 * 시드 데이터(data/*.json)로부터 초기 게임 상태를 만든다.
 *
 * 시드는 절대 변하지 않고, 상태만 변한다.
 * 상태는 통째로 직렬화 가능해야 한다 — 스냅샷으로 IndexedDB에 그대로 들어가고,
 * 그대로 꺼내서 이어서 돌릴 수 있어야 하기 때문이다.
 *
 * 이벤트 로그는 상태의 일부가 아니다. applyAction이 event를 반환하고,
 * 그것을 append-only로 쌓는 건 store의 일이다.
 */

import { seedFrom } from './rng.js';

export function newGame(seeds, { seed = 'default' } = {}) {
  const { ruleset, module, characters } = seeds;

  const chars = {};
  for (const c of characters.characters) {
    chars[c.id] = structuredClone(c);
  }

  const npcs = {};
  for (const n of module.npcs ?? []) {
    npcs[n.id] = {
      id: n.id,
      name: n.name,
      monsterId: n.monster_id,
      traits: n.traits ?? [],
      attitude: n.initial_attitude ?? 'neutral',
      location: n.location,
      hidden: n.hidden ?? false,
      alive: true,
      hp: null, // 전투에 들어갈 때 bestiary에서 채운다
      valenceSum: 0,
      memories: [],
    };
  }

  const areas = {};
  for (const a of module.areas) {
    areas[a.id] = { visited: false, revealed: {}, consumed: {}, entered: 0 };
  }
  areas[module.start.area_id].visited = true;
  areas[module.start.area_id].entered = 1;

  return {
    meta: {
      rulesetId: ruleset.id,
      moduleId: module.id,
      seed,
      schemaVersion: '0.1',
    },
    rng: seedFrom(seed),
    seq: 0,
    clock: {
      mode: 'crawling',
      round: 0,
      light: { source: null, remainingRounds: 0 },
      encounterCounter: 0,
      inDarkness: module.defaults.light === 'total_darkness',
    },
    party: { areaId: module.start.area_id, members: Object.keys(chars) },
    characters: chars,
    npcs,
    monsters: {},
    world: { areas, flags: {} },
    companionMeta: { lastVoiceRound: 0 },
  };
}

/** 특정 구역에 있는 살아있는 적대 개체 목록 */
export function hostilesIn(state, areaId) {
  const out = [];
  for (const m of Object.values(state.monsters)) {
    if (m.areaId === areaId && m.alive && m.attitude === 'hostile') out.push(m);
  }
  for (const n of Object.values(state.npcs)) {
    if (n.location === areaId && n.alive && n.attitude === 'hostile') out.push(n);
  }
  return out;
}

/** 특정 구역에서 사건을 목격할 수 있는 존재 (동료 포함) */
export function witnessesIn(state, areaId, excludeId = null) {
  const out = [];
  for (const n of Object.values(state.npcs)) {
    if (n.location === areaId && n.alive && n.id !== excludeId) out.push(n.id);
  }
  for (const c of Object.values(state.characters)) {
    if (c.role === 'companion' && c.id !== excludeId) out.push(c.id);
  }
  return out;
}

/**
 * NPC·동료의 기억을 "이미 꺼냈다"로 표시한다.
 *
 * Call B가 상태에 남길 수 있는 유일한 흔적이다.
 * 그마저도 id를 돌려주는 것뿐이고, 실제 표시는 시스템이 한다.
 */
export function surfaceMemories(state, ids = []) {
  if (!ids.length) return state;
  const s = structuredClone(state);
  const holders = [...Object.values(s.npcs), ...Object.values(s.monsters), ...Object.values(s.characters)];
  for (const h of holders) {
    for (const m of h.memories ?? []) {
      if (ids.includes(memoryId(h.id, m))) m.surfaced = true;
    }
  }
  return s;
}

/** 기억의 안정적인 식별자. LLM에게 노출되는 id다 */
export function memoryId(holderId, memory) {
  return `${holderId}#${memory.event_seq}`;
}

/** 아직 꺼내지 않은 기억을 가진 존재들 (해당 구역 한정) */
export function unsurfacedMemories(state, areaId) {
  const out = [];
  const inArea = [
    ...Object.values(state.npcs).filter((n) => n.location === areaId && n.alive),
    ...Object.values(state.monsters).filter((m) => m.areaId === areaId && m.alive),
    ...Object.values(state.characters).filter((c) => c.role === 'companion'),
  ];
  for (const h of inArea) {
    for (const m of h.memories ?? []) {
      if (m.surfaced) continue;
      out.push({
        id: memoryId(h.id, m),
        holder_id: h.id,
        holder_name: h.name,
        role: m.role,
        summary: m.summary,
        rounds_ago: state.clock.round - m.round,
      });
    }
  }
  return out;
}