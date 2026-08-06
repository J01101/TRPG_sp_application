/**
 * 시드 데이터(data/*.json)로부터 초기 게임 상태를 만든다.
 *
 * 시드는 절대 변하지 않고, 상태만 변한다.
 * 상태는 통째로 직렬화 가능해야 한다 — IndexedDB에 그대로 들어가고,
 * 그대로 꺼내서 이어서 돌릴 수 있어야 하기 때문이다.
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
    log: [],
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