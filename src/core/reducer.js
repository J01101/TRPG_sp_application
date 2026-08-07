/**
 * 규칙 엔진의 심장.
 *
 *   applyAction(state, resolution, ctx) → { state, event }
 *
 * 순수 함수다. 저장소도 네트워크도 DOM도 건드리지 않는다.
 * IndexedDB는 결과를 받아 적기만 하고, LLM은 resolution을 만들어주기만 하고,
 * UI는 event를 그리기만 한다. 셋 다 이 함수의 주변부다.
 *
 * resolution 형태 (LLM의 Call A 출력, 또는 콘솔 하네스의 직접 입력):
 *   { actor, action_id, target_id, stat?, dc_tier?, advantage? }
 */

import { rollD20, rollExpr, rollRatio, rollChance } from './rng.js';
import { hostilesIn, witnessesIn } from './state.js';
import {
  modOf,
  resolveStat,
  resolveDC,
  findTarget,
  findNodeCheck,
  getAction,
  getLightSource,
} from '../data/resolvers.js';

const VALENCE = {
  attacked: -3,
  attacked_witnessed: -2,
  helped: 2,
};

export function applyAction(state, resolution, ctx) {
  const s = structuredClone(state);
  const { ruleset, module } = ctx;

  const event = {
    seq: s.seq + 1,
    round: s.clock.round,
    actor: resolution.actor,
    action_id: resolution.action_id,
    target_id: resolution.target_id ?? null,
    roll: null,
    outcome: null,
    effects: [],
    witnesses: [],
    flags_set: [],
    companion: null,
    rejected: null,
    notes: [],
  };

  const actor = s.characters[resolution.actor];
  if (!actor) return reject(s, event, `알 수 없는 행위자: ${resolution.actor}`);

  let action;
  try {
    action = getAction(ruleset, resolution.action_id);
  } catch (e) {
    return reject(s, event, e.message);
  }

  if (action.modes && !action.modes.includes(s.clock.mode)) {
    return reject(s, event, `현재 모드(${s.clock.mode})에서 사용할 수 없는 액션`);
  }

  // 동료 제약: 정책이 금지한 액션은 플레이어의 명시적 지시가 있어야 한다
  if (actor.role === 'companion' && !resolution.player_ordered) {
    const forb = actor.policy?.forbidden_actions ?? [];
    if (forb.includes(action.id)) {
      return reject(s, event, `동료는 ${action.id}를 스스로 수행하지 않는다`);
    }
  }

  const target = findTarget(module, resolution.target_id);

  // ── 1. 행동별 사전 조건 검사 ────────────────────────────────
  const guard = guardAction(s, ctx, action, target, resolution);
  if (guard) return reject(s, event, guard);

  // ── 2. 판정 ────────────────────────────────────────────────
  let success = true;
  if (action.check) {
    const r = performCheck(s, ctx, actor, action, target, resolution);
    s.rng = r.rng;
    event.roll = r.roll;
    success = r.success;
  }
  event.outcome = success ? 'success' : 'fail';

  // ── 3. 효과 적용 ───────────────────────────────────────────
  applyEffects(s, ctx, event, action, target, resolution, success, actor);

  // ── 4. 시간 진행 ───────────────────────────────────────────
  const cost = action.turn_cost ?? ruleset.clock.default_turn_cost;
  if (cost > 0) advanceClock(s, ctx, event, cost);

  // ── 5. 랜덤 인카운터 ───────────────────────────────────────
  checkEncounter(s, ctx, event, action);

  // ── 6. 트리거 ──────────────────────────────────────────────
  runTriggers(s, ctx, event);

  // ── 7. 동료 자율 행동 ──────────────────────────────────────
  if (actor.role !== 'companion') runCompanion(s, ctx, event);

  // ── 8. 목격과 기억 ─────────────────────────────────────────
  recordMemories(s, ctx, event);

  // ── 9. 기록 ────────────────────────────────────────────────
  s.seq = event.seq;
  return { state: s, event };
}

/** 편의 래퍼 */
export function step(state, resolution, ctx) {
  return applyAction(state, resolution, ctx).state;
}

// ══════════════════════════════════════════════════════════════

function reject(s, event, reason) {
  event.rejected = reason;
  event.outcome = 'rejected';
  s.seq = event.seq;
  return { state: s, event };
}

function areaState(s, areaId) {
  return s.world.areas[areaId];
}

function isRevealed(s, areaId, nodeId) {
  return !!areaState(s, areaId)?.revealed[nodeId];
}

function guardAction(s, ctx, action, target, resolution) {
  const { module } = ctx;
  const areaId = s.party.areaId;

  if (action.id === 'move') {
    if (!target || target.kind !== 'exit') return '이동 대상이 출구가 아니다';
    if (target.areaId !== areaId) return '현재 구역의 출구가 아니다';
    if (target.node.stub) return '아직 구현되지 않은 구역이다 (stub)';
    if (target.node.hidden && !isRevealed(s, areaId, target.node.id)) return '아직 발견되지 않은 통로다';
    if (!target.node.to) return '던전 밖으로 나가는 출구다 (슬라이스 범위 밖)';
    return null;
  }

  if (['search', 'listen', 'force_door', 'pick_lock', 'climb'].includes(action.id)) {
    if (!target) return '대상을 찾을 수 없다';
    if (target.areaId !== areaId) return '현재 구역에 없는 대상이다';
    // 부모가 숨겨져 있으면 자식에 접근할 수 없다
    if (target.parentId && !isRevealed(s, areaId, target.parentId)) {
      const parent = findTarget(module, target.parentId);
      if (parent?.node.hidden) return '아직 발견되지 않은 대상이다';
    }
    return null;
  }

  if (action.id === 'use_item') {
    const item = (s.characters[resolution.actor].inventory ?? []).find(
      (i) => i.id === resolution.target_id
    );
    if (!item) return '소지하지 않은 물품이다';
    if ((item.qty ?? 1) < 1) return '남아 있지 않다';
    return null;
  }

  if (action.id === 'attack_melee' || action.id === 'attack_ranged') {
    const t = findCombatant(s, resolution.target_id);
    if (!t) return '공격 대상을 찾을 수 없다';
    if (!t.alive) return '이미 쓰러진 대상이다';
    if (t.location !== areaId && t.areaId !== areaId) return '현재 구역에 없는 대상이다';
    return null;
  }

  return null;
}

function findCombatant(s, id) {
  return s.npcs[id] ?? s.monsters[id] ?? null;
}

/** 어둠 페널티: 암시야가 없는 존재는 disadvantage */
function darknessMode(s, actor, requested) {
  if (s.clock.inDarkness && !actor.dark_adapted) {
    if (requested === 'advantage') return 'none'; // 상쇄
    return 'disadvantage';
  }
  return requested ?? 'none';
}

function performCheck(s, ctx, actor, action, target, resolution) {
  const { ruleset } = ctx;

  // 공격 판정: DC 대신 대상 AC
  if (action.check.vs === 'target_ac') {
    const t = findCombatant(s, resolution.target_id);
    const ac = t.ac ?? monsterOf(ctx, t.monsterId)?.ac ?? 10;
    const stat = action.check.stat;
    const atk = (actor.attacks ?? []).find((a) => a.id === resolution.weapon_id) ?? actor.attacks?.[0];
    const bonus = atk?.bonus ?? modOf(actor, stat);
    const mode = darknessMode(s, actor, resolution.advantage);
    const d = rollD20(mode, s.rng);
    const total = d.raw + 0 + (d.raw === 20 || d.raw === 1 ? 0 : 0) + bonus;
    const success = d.raw === 20 ? true : d.raw === 1 ? false : total >= ac;
    return {
      rng: d.state,
      success,
      roll: { kind: 'attack', dice: '1d20', mode, rolls: d.rolls, raw: d.raw, bonus, total, vs: ac, weapon: atk?.id ?? null },
    };
  }

  const stat = resolveStat(action.check.stat, actor) ?? resolution.stat ?? 'STR';
  const dc = resolveDC(ruleset, { actionCheck: action.check, targetNode: target?.node, resolution });
  const bonus = modOf(actor, stat) + (resolution.bonus ?? 0);
  const mode = darknessMode(s, actor, resolution.advantage);
  const d = rollD20(mode, s.rng);
  const total = d.raw + bonus;
  const success = d.raw === 20 ? true : d.raw === 1 ? false : total >= dc;

  return {
    rng: d.state,
    success,
    roll: { kind: 'check', dice: '1d20', mode, rolls: d.rolls, raw: d.raw, stat, bonus, total, vs: dc },
  };
}

function monsterOf(ctx, id) {
  return (ctx.bestiary?.monsters ?? []).find((m) => m.id === id) ?? null;
}

// ══════════════════════════════════════════════════════════════

function applyEffects(s, ctx, event, action, target, resolution, success, actor) {
  const { module, ruleset } = ctx;
  const areaId = s.party.areaId;

  switch (action.id) {
    case 'move': {
      const to = target.node.to;
      s.party.areaId = to;
      areaState(s, to).visited = true;
      areaState(s, to).entered += 1;
      event.effects.push({ type: 'move', from: areaId, to });
      applyOnEnter(s, ctx, event, to);
      break;
    }

    case 'search':
    case 'listen': {
      if (!success) {
        event.notes.push('아무것도 찾지 못했다');
        break;
      }
      revealChildren(s, ctx, event, target, action.id);
      break;
    }

    case 'use_item': {
      const item = actor.inventory.find((i) => i.id === resolution.target_id);
      const src = getLightSource(ruleset, item.id);
      if (src) {
        lightSource(s, ctx, event, src, item);
      } else {
        event.effects.push({ type: 'use_item', item: item.id });
      }
      break;
    }

    case 'attack_melee':
    case 'attack_ranged': {
      const t = findCombatant(s, resolution.target_id);
      markHostility(s, event, t, VALENCE.attacked);
      if (!success) {
        event.notes.push('빗나갔다');
        break;
      }
      const atk = (actor.attacks ?? []).find((a) => a.id === resolution.weapon_id) ?? actor.attacks[0];
      const dmg = rollExpr(atk.damage, s.rng);
      s.rng = dmg.state;
      const proto = monsterOf(ctx, t.monsterId);
      if (t.hp == null) t.hp = proto?.hp ?? 1;
      t.hp -= dmg.total;
      event.effects.push({ type: 'hp', target: t.id, delta: -dmg.total, remaining: t.hp, dice: atk.damage, rolls: dmg.rolls });
      if (t.hp <= 0) {
        t.alive = false;
        event.effects.push({ type: 'death', target: t.id });
      }
      break;
    }

    default:
      event.effects.push({ type: 'check_only', success });
  }

  if (action.noisy) event.effects.push({ type: 'noise', level: 'loud' });
}

/** 구역 진입 시 발동하는 것들 (반사광, 조건부 매복 등) */
function applyOnEnter(s, ctx, event, areaId) {
  const { module } = ctx;
  const area = module.areas.find((a) => a.id === areaId);
  if (!area) return;

  // 조건부 NPC (플래그로 켜지는 매복). 재진입해도 중복 배치되면 안 된다.
  const st = areaState(s, areaId);
  area.conditional_npcs?.forEach((c, i) => {
    if (!s.world.flags[c.when_flag]) return;
    const key = `__cond_${i}`;
    if (st.consumed[key]) return;
    st.consumed[key] = true;
    spawn(s, ctx, event, areaId, c.monster, c.count, c.attitude, c.note);
  });

  // 진입 판정이 걸린 feature (2번 방의 반사 벽)
  for (const f of area.features ?? []) {
    if (!f.on_enter) continue;
    const lightOn = s.clock.light.remainingRounds > 0;
    if (!lightOn) continue;
    const pc = s.characters.pc;
    const check = f.on_enter.check;
    const dc = resolveDC(ctx.ruleset, { actionCheck: check, targetNode: f, resolution: {} });
    const d = rollD20(darknessMode(s, pc, 'none'), s.rng);
    s.rng = d.state;
    const total = d.raw + modOf(pc, check.stat);
    if (total < dc) {
      const dur = rollExpr(f.on_enter.on_fail.duration_rounds ?? '1d4', s.rng);
      s.rng = dur.state;
      pc.conditions = pc.conditions ?? [];
      pc.conditions.push({ id: f.on_enter.on_fail.apply, remaining: dur.total });
      event.effects.push({ type: 'condition', target: 'pc', apply: f.on_enter.on_fail.apply, rounds: dur.total });
    }
  }
}

/** 수색/엿듣기 성공 시 숨겨진 하위 노드를 연다 */
function revealChildren(s, ctx, event, target, actionId) {
  const areaId = s.party.areaId;
  const st = areaState(s, areaId);
  const node = target.node;

  const candidates = [];
  if (node.hidden && !st.revealed[node.id]) candidates.push(node);
  for (const c of node.children ?? []) {
    if (!st.revealed[c.id]) candidates.push(c);
  }
  // 구역 단위 엿듣기: area의 hidden feature 중 reveal.action이 맞는 것
  if (actionId === 'listen' && target.kind === 'area') {
    const area = ctx.module.areas.find((a) => a.id === areaId);
    for (const f of area.features ?? []) {
      if (f.hidden && f.reveal?.action === 'listen' && !st.revealed[f.id]) candidates.push(f);
    }
  }

  for (const c of candidates) {
    if (c.reveal?.action && c.reveal.action !== actionId) continue;
    st.revealed[c.id] = true;
    event.effects.push({ type: 'reveal', node: c.id, name: c.name ?? c.id });
    for (const loot of c.loot ?? []) {
      if (st.consumed[c.id]) continue;
      s.characters.pc.inventory.push({ id: loot.id, name: loot.name, slots: loot.slots ?? 1, value_gp: loot.value_gp });
      st.consumed[c.id] = true;
      event.effects.push({ type: 'loot', node: c.id, item: loot.id, value_gp: loot.value_gp ?? 0 });
    }
  }

  // on_search 배열 (2번 방의 꾸러미)
  for (const os of node.on_search ?? []) {
    if (st.consumed[`${node.id}:${os.type}`]) continue;
    if (os.type === 'roll') {
      const r = rollExpr(os.dice, s.rng);
      s.rng = r.state;
      if (os.on.includes(r.total)) {
        event.effects.push({ type: 'discovery', node: node.id, text: os.effect, roll: r.total });
      }
      if (os.once) st.consumed[`${node.id}:${os.type}`] = true;
    } else if (os.type === 'loot') {
      for (const it of os.items ?? []) {
        s.characters.pc.inventory.push({ id: it.id, name: it.name, slots: it.slots ?? 1, value_gp: it.value_gp });
        event.effects.push({ type: 'loot', node: node.id, item: it.id, value_gp: it.value_gp ?? 0 });
      }
      st.consumed[`${node.id}:${os.type}`] = true;
    }
  }

  if (event.effects.filter((e) => ['reveal', 'loot', 'discovery'].includes(e.type)).length === 0) {
    event.notes.push('새로 찾은 것은 없다');
  }
}

function lightSource(s, ctx, event, src, item) {
  const prev = s.clock.light.remainingRounds;
  if (ctx.ruleset.light.single_active_timer && prev > 0) {
    event.notes.push('이미 켜진 광원이 있어 기존 타이머에 편승한다');
    event.effects.push({ type: 'light', action: 'ride_along', remaining: prev });
    return;
  }
  item.qty = (item.qty ?? 1) - 1;
  s.clock.light = { source: src.id, remainingRounds: src.duration_rounds };
  s.clock.inDarkness = false;
  event.effects.push({ type: 'light', action: 'lit', source: src.id, remaining: src.duration_rounds });
}

// ══════════════════════════════════════════════════════════════

function advanceClock(s, ctx, event, cost) {
  s.clock.round += cost;
  event.effects.push({ type: 'clock', delta_rounds: cost, round: s.clock.round });

  // 상태이상 지속시간
  for (const c of Object.values(s.characters)) {
    if (!c.conditions?.length) continue;
    c.conditions = c.conditions
      .map((x) => (x.remaining != null ? { ...x, remaining: x.remaining - cost } : x))
      .filter((x) => x.remaining == null || x.remaining > 0);
  }

  if (s.clock.light.remainingRounds > 0) {
    s.clock.light.remainingRounds = Math.max(0, s.clock.light.remainingRounds - cost);
    event.effects.push({ type: 'light', action: 'tick', remaining: s.clock.light.remainingRounds });
    if (s.clock.light.remainingRounds === 0) {
      s.clock.light.source = null;
      s.clock.inDarkness = true;
      event.effects.push({ type: 'light', action: 'expired' });
    }
  }
  s.clock.encounterCounter += cost;
}

function checkEncounter(s, ctx, event, action) {
  const { module, ruleset } = ctx;
  const every = s.clock.inDarkness
    ? ruleset.encounter.danger_levels.deadly.check_every_rounds
    : module.defaults.encounter_check_every_rounds;

  const noisy = !!action.noisy;
  if (s.clock.encounterCounter < every && !noisy) return;
  s.clock.encounterCounter = 0;

  const trig = module.defaults.encounter_trigger;
  const r = rollExpr(trig.roll, s.rng);
  s.rng = r.state;
  if (!trig.on.includes(r.total)) {
    event.effects.push({ type: 'encounter_check', roll: r.total, result: 'none' });
    return;
  }

  // 표에서 항목 선택. enabled:false는 재굴림 (최대 8회)
  let entry = null;
  let tries = 0;
  while (!entry && tries < 8) {
    const t = rollExpr(module.random_encounters.roll, s.rng);
    s.rng = t.state;
    const cand = module.random_encounters.entries.find(
      (e) => t.total >= e.range[0] && t.total <= e.range[1]
    );
    if (cand?.enabled) entry = cand;
    tries += 1;
  }
  if (!entry) {
    event.effects.push({ type: 'encounter_check', roll: r.total, result: 'none_available' });
    return;
  }

  event.effects.push({ type: 'encounter', id: entry.id, desc: entry.desc });
  if (entry.effect?.type === 'light' && entry.effect.action === 'extinguish_all') {
    s.clock.light = { source: null, remainingRounds: 0 };
    s.clock.inDarkness = true;
    event.effects.push({ type: 'light', action: 'extinguished' });
  }
  if (entry.spawn) {
    const c = rollExpr(entry.spawn.count, s.rng);
    s.rng = c.state;
    spawn(s, ctx, event, s.party.areaId, entry.spawn.monster, c.total, null, null);
  }
}

function spawn(s, ctx, event, areaId, monsterId, count, attitude, note) {
  const proto = monsterOf(ctx, monsterId);
  const n = typeof count === 'number' ? count : 1;
  const created = [];
  for (let i = 0; i < n; i++) {
    const idx = Object.keys(s.monsters).length + 1;
    const id = `${monsterId}_${idx}`;
    let att = attitude;
    if (!att) {
      const r = rollExpr('2d6', s.rng);
      s.rng = r.state;
      att = attitudeFor(ctx.ruleset, r.total);
    }
    s.monsters[id] = {
      id,
      monsterId,
      name: proto?.name ?? monsterId,
      areaId,
      hp: proto?.hp ?? 1,
      ac: proto?.ac ?? 10,
      alive: true,
      attitude: att,
      note: note ?? null,
      memories: [],
      valenceSum: 0,
    };
    created.push(id);
  }
  event.effects.push({ type: 'spawn', area: areaId, monster: monsterId, count: n, ids: created, attitude });
}

function attitudeFor(ruleset, total) {
  for (const t of ruleset.npc_reaction.tiers) {
    if (t.max != null && total <= t.max) return t.attitude;
    if (t.min != null && total >= t.min) return t.attitude;
  }
  return 'neutral';
}

// ══════════════════════════════════════════════════════════════

function runTriggers(s, ctx, event) {
  const { module } = ctx;
  for (const area of module.areas) {
    for (const t of area.triggers ?? []) {
      if (t.once && s.world.flags[`__fired_${t.id}`]) continue;
      if (!triggerMatches(s, t, event)) continue;

      for (const eff of t.effects ?? []) {
        if (eff.type === 'flag') {
          s.world.flags[eff.set] = eff.value;
          event.flags_set.push(eff.set);
        } else if (eff.type === 'npc_move') {
          const n = s.npcs[eff.npc];
          if (n) {
            n.location = eff.to;
            event.effects.push({ type: 'npc_move', npc: eff.npc, to: eff.to });
          }
        } else if (eff.type === 'noise') {
          event.effects.push({ type: 'noise', level: eff.level });
        } else if (eff.type === 'spawn') {
          spawn(s, ctx, event, eff.area, eff.monster, eff.count, eff.attitude, eff.placement);
        }
      }
      if (t.once) s.world.flags[`__fired_${t.id}`] = true;
    }
  }
}

function triggerMatches(s, t, event) {
  const w = t.when;
  if (w.flag) return !!s.world.flags[w.flag];
  if (w.event === 'attacked') {
    return (
      ['attack_melee', 'attack_ranged'].includes(event.action_id) &&
      event.target_id === w.target &&
      event.outcome !== 'rejected'
    );
  }
  return false;
}

// ══════════════════════════════════════════════════════════════

function runCompanion(s, ctx, event) {
  const comp = Object.values(s.characters).find((c) => c.role === 'companion');
  if (!comp || !comp.policy) return;

  const areaId = s.party.areaId;
  const hostiles = hostilesIn(s, areaId);
  const acts = [];

  // 1) 전투: 가장 가까운 적을 공격
  if (hostiles.length > 0) {
    const t = hostiles[0];
    const atk = comp.attacks[0];
    const d = rollD20(darknessMode(s, comp, 'none'), s.rng);
    s.rng = d.state;
    const total = d.raw + atk.bonus;
    const hit = d.raw === 20 ? true : d.raw === 1 ? false : total >= (t.ac ?? 10);
    let dmg = null;
    if (hit) {
      const r = rollExpr(atk.damage, s.rng);
      s.rng = r.state;
      t.hp = (t.hp ?? 1) - r.total;
      if (t.hp <= 0) t.alive = false;
      dmg = r.total;
    }
    acts.push({ kind: 'attack', target: t.id, raw: d.raw, total, vs: t.ac, hit, damage: dmg });
  }

  // 2) 치유: PC의 HP 비율이 임계 이하
  const pc = s.characters.pc;
  const thr = comp.policy.on_ally_hp_below;
  if (thr && pc.hp.current / pc.hp.max <= thr.ratio && !comp.__spentCure) {
    const r = rollExpr('1d6', s.rng);
    s.rng = r.state;
    pc.hp.current = Math.min(pc.hp.max, pc.hp.current + r.total);
    acts.push({ kind: 'cure', target: 'pc', heal: r.total, hp: pc.hp.current });
  }

  // 3) 발언 트리거
  const line = evaluateVoiceTrigger(s, comp, event);
  if (line) {
    acts.push({ kind: 'voice', trigger: line });
    s.companionMeta = { ...(s.companionMeta ?? {}), lastVoiceRound: s.clock.round };
  }

  if (acts.length) event.companion = { id: comp.id, acts };
}

function evaluateVoiceTrigger(s, comp, event) {
  const tg = comp.voice?.triggers ?? {};
  const roll = (p) => {
    const r = rollChance(p, s.rng);
    s.rng = r.state;
    return r.hit;
  };

  if (event.outcome === 'fail' && tg.on_pc_check_fail && roll(tg.on_pc_check_fail)) return 'on_pc_check_fail';
  if (event.effects.some((e) => e.type === 'move') && tg.on_new_area && roll(tg.on_new_area)) return 'on_new_area';
  if (event.effects.some((e) => e.type === 'loot') && tg.on_treasure_seen && roll(tg.on_treasure_seen)) return 'on_treasure_seen';
  if (
    tg.on_light_below_rounds &&
    s.clock.light.remainingRounds > 0 &&
    s.clock.light.remainingRounds <= tg.on_light_below_rounds
  ) {
    return 'on_light_below_rounds';
  }
  // 침묵 감시: 마지막 발언 이후 경과 라운드.
  // 로그를 뒤지지 않고 상태에 들고 있는다 — 로그는 더 이상 상태의 일부가 아니다.
  const since = s.clock.round - (s.companionMeta?.lastVoiceRound ?? 0);
  if (tg.on_idle_rounds && since >= tg.on_idle_rounds) return 'on_idle_rounds';
  return null;
}

// ══════════════════════════════════════════════════════════════

function markHostility(s, event, target, valence) {
  target.valenceSum = (target.valenceSum ?? 0) + valence;
  target.__pendingValence = valence;
}

function recordMemories(s, ctx, event) {
  if (event.outcome === 'rejected') return;
  const areaId = s.party.areaId;
  const ids = witnessesIn(s, areaId, event.actor);
  event.witnesses = ids;

  const isAggression = ['attack_melee', 'attack_ranged'].includes(event.action_id);
  if (!isAggression) return;

  const threshold = ctx.ruleset.npc_reaction.shift_threshold;
  const ladder = ctx.ruleset.npc_reaction.ladder;

  for (const id of ids) {
    const who = s.npcs[id] ?? s.monsters[id] ?? s.characters[id];
    if (!who) continue;
    const isTarget = id === event.target_id;
    const valence = isTarget ? VALENCE.attacked : VALENCE.attacked_witnessed;

    who.memories = who.memories ?? [];
    who.memories.push({
      round: event.round,
      event_seq: event.seq,
      role: isTarget ? 'participant' : 'witness',
      summary: isTarget ? '나를 공격했다' : '동족을 공격하는 것을 보았다',
      valence,
      surfaced: false,
    });

    if (who.attitude) {
      who.valenceSum = (who.valenceSum ?? 0) + (isTarget ? 0 : valence);
      if (Math.abs(who.valenceSum) >= threshold) {
        const i = ladder.indexOf(who.attitude);
        const dir = who.valenceSum < 0 ? -1 : 1;
        const ni = Math.max(0, Math.min(ladder.length - 1, i + dir));
        if (ni !== i) {
          event.effects.push({ type: 'attitude', npc: id, from: who.attitude, to: ladder[ni] });
          who.attitude = ladder[ni];
        }
        who.valenceSum = 0;
      }
    }
  }
}