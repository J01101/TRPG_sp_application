/**
 * LLM 없이 규칙 엔진만 돌려보는 하네스.
 *
 *   node src/harness/console.js
 *   node src/harness/console.js --seed=my-seed
 *
 * Call A(LLM 판단)를 사람이 손으로 대신하는 셈이다.
 * 여기서 10턴이 깔끔하게 도는 걸 확인한 다음에 API를 붙인다.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { newGame } from '../core/state.js';
import { applyAction } from '../core/reducer.js';

const here = dirname(fileURLToPath(import.meta.url));
const load = (n) => JSON.parse(readFileSync(join(here, '..', '..', 'data', n), 'utf8'));

const ctx = {
  ruleset: load('ruleset.json'),
  module: load('module.json'),
  characters: load('characters.json'),
  bestiary: load('bestiary.json'),
};

const seed = process.argv.find((a) => a.startsWith('--seed='))?.split('=')[1] ?? 'demo';

/** 손으로 쓴 resolution 대본. 나중에 이 자리를 LLM Call A가 채운다. */
const SCRIPT = [
  { actor: 'pc', action_id: 'use_item', target_id: 'torch' },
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

const areaName = (id) => ctx.module.areas.find((a) => a.id === id)?.name ?? id;

function line(state, event) {
  const c = state.clock;
  const head = `[R${String(c.round).padStart(2)} 光${String(c.light.remainingRounds).padStart(2)}] ${event.actor} · ${event.action_id}${event.target_id ? ` → ${event.target_id}` : ''}`;
  const out = [head];

  if (event.rejected) {
    out.push(`   ✗ 거부: ${event.rejected}`);
    return out.join('\n');
  }

  if (event.roll) {
    const r = event.roll;
    const dice = r.rolls.length > 1 ? `[${r.rolls.join(',')}]→${r.raw}` : `${r.raw}`;
    out.push(
      `   d20 ${dice}${r.mode !== 'none' ? ` (${r.mode})` : ''} ${r.bonus >= 0 ? '+' : ''}${r.bonus} = ${r.total} vs ${r.vs}  ${event.outcome === 'success' ? '성공' : '실패'}`
    );
  }

  for (const e of event.effects) {
    if (e.type === 'clock' || e.type === 'check_only') continue;
    if (e.type === 'light' && e.action === 'tick') continue;
    if (e.type === 'move') out.push(`   → ${areaName(e.to)}`);
    else if (e.type === 'light') out.push(`   ◈ 광원 ${e.action}${e.remaining != null ? ` (${e.remaining})` : ''}`);
    else if (e.type === 'reveal') out.push(`   ◇ 발견: ${e.name}`);
    else if (e.type === 'loot') out.push(`   ◆ 획득: ${e.item}${e.value_gp ? ` (${e.value_gp} gp)` : ''}`);
    else if (e.type === 'discovery') out.push(`   ◇ ${e.text}`);
    else if (e.type === 'hp') out.push(`   ✸ ${e.target} HP ${e.delta} → ${e.remaining}`);
    else if (e.type === 'death') out.push(`   ☠ ${e.target} 쓰러짐`);
    else if (e.type === 'spawn') out.push(`   ▲ ${e.monster} ×${e.count} 등장 (${e.attitude ?? '반응판정'})`);
    else if (e.type === 'npc_move') out.push(`   ↷ ${e.npc} → ${areaName(e.to)}`);
    else if (e.type === 'attitude') out.push(`   ☯ ${e.npc} 태도 ${e.from} → ${e.to}`);
    else if (e.type === 'encounter') out.push(`   ⚑ 조우: ${e.desc}`);
    else if (e.type === 'condition') out.push(`   ✦ ${e.target} 상태이상: ${e.apply} (${e.rounds}R)`);
    else if (e.type === 'noise') out.push(`   ♪ 소음`);
  }

  for (const n of event.notes) out.push(`   · ${n}`);

  for (const a of event.companion?.acts ?? []) {
    if (a.kind === 'attack') out.push(`   ⚔ 동료 공격 → ${a.target}: ${a.total} vs ${a.vs} ${a.hit ? `명중 ${a.damage}` : '빗나감'}`);
    if (a.kind === 'cure') out.push(`   ✚ 동료 치유 → pc +${a.heal} (${a.hp})`);
    if (a.kind === 'voice') out.push(`   💬 동료 발언 트리거: ${a.trigger}`);
  }

  return out.join('\n');
}

let state = newGame(ctx, { seed });
const events = [];
console.log(`시드: ${seed}   시작: ${areaName(state.party.areaId)}   광원: 없음(암흑)\n`);

for (const r of SCRIPT) {
  const res = applyAction(state, r, ctx);
  state = res.state;
  events.push(res.event);
  console.log(line(state, res.event));
}

const pc = state.characters.pc;
const comp = state.characters.elbin;
const voices = events.filter((e) => e.companion?.acts?.some((a) => a.kind === 'voice')).length;

console.log(`
─────────────────────────────────────
위치      ${areaName(state.party.areaId)}
라운드    ${state.clock.round}
광원      ${state.clock.light.remainingRounds}R ${state.clock.inDarkness ? '(암흑)' : ''}
PC HP     ${pc.hp.current}/${pc.hp.max}
동료 HP   ${comp.hp.current}/${comp.hp.max}
동료 발언 ${voices}회
동료 기억 ${comp.memories.length}건
전리품    ${pc.inventory.filter((i) => i.value_gp).map((i) => i.name).join(', ') || '없음'}
이벤트    ${events.length}건`);