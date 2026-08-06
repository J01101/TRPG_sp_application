/**
 * 시드 JSON 안의 "문자열로 표현된 규칙"을 해석하는 곳.
 *
 *   "STR|DEX"          → 둘 중 수정치가 높은 쪽을 자동 선택
 *   "from_target"      → 대상 노드가 들고 있는 난이도를 사용
 *   "from_caster"      → 시전자의 시전 능력치
 *   "easy|normal|..."  → ruleset.difficulty_tiers에서 DC 숫자 조회
 *
 * 이 해석을 여기 한곳에 모아두는 게 중요하다.
 * 여기저기서 즉석 파싱하기 시작하면 다른 룰셋을 얹을 때 전부 다시 찾아야 한다.
 */

/** 능력치 수정치 */
export function modOf(character, stat) {
  const s = character?.stats?.[stat];
  if (!s) return 0;
  return typeof s === 'number' ? s : s.mod ?? 0;
}

/**
 * 능력치 식 해석.
 * "STR"       → "STR"
 * "STR|DEX"   → 수정치가 높은 쪽 (동률이면 앞쪽). 룰북 의도가 "둘 중 아무거나"이므로 자동 선택한다.
 * "from_caster" → character.spellcasting.stat
 */
export function resolveStat(expr, character) {
  if (!expr) return null;
  if (expr === 'from_caster') return character?.spellcasting?.stat ?? 'WIS';
  if (expr === 'from_llm') return null; // 호출부에서 LLM이 준 값을 써야 함
  if (!String(expr).includes('|')) return expr;

  const options = String(expr).split('|').map((s) => s.trim());
  let best = options[0];
  let bestMod = modOf(character, best);
  for (const o of options.slice(1)) {
    const m = modOf(character, o);
    if (m > bestMod) {
      best = o;
      bestMod = m;
    }
  }
  return best;
}

/** difficulty tier id → DC 숫자 */
export function dcOfTier(ruleset, tierId) {
  const t = ruleset.difficulty_tiers.find((x) => x.id === tierId);
  if (!t) throw new Error(`알 수 없는 난이도 등급: ${tierId}`);
  return t.dc;
}

/**
 * 판정의 DC를 확정한다.
 * 우선순위: 명시된 숫자 dc > 대상 노드의 check > resolution이 고른 dc_tier > 액션 기본값
 */
export function resolveDC(ruleset, { actionCheck, targetNode, resolution }) {
  if (actionCheck?.dc != null && typeof actionCheck.dc === 'number') return actionCheck.dc;

  const wantsTarget = actionCheck?.dc_tier === 'from_target';
  if (wantsTarget) {
    const t = findNodeCheck(targetNode);
    if (t?.dc != null) return t.dc;
    if (t?.dc_tier) return dcOfTier(ruleset, t.dc_tier);
  }

  if (resolution?.dc_tier && resolution.dc_tier !== 'from_target') {
    return dcOfTier(ruleset, resolution.dc_tier);
  }
  if (actionCheck?.dc_tier && !['from_target', 'from_llm'].includes(actionCheck.dc_tier)) {
    return dcOfTier(ruleset, actionCheck.dc_tier);
  }
  // 마지막 안전망: 대상에 난이도가 없고 LLM도 안 골랐으면 normal
  return dcOfTier(ruleset, 'normal');
}

/** 노드에 붙은 check 정보를 찾는다 (reveal.check, on_move.check, retrieve.check 순) */
export function findNodeCheck(node) {
  if (!node) return null;
  return (
    node.check ??
    node.reveal?.check ??
    node.on_move?.check ??
    node.on_enter?.check ??
    node.retrieve?.check ??
    node.climbable?.check ??
    null
  );
}

/** module 안에서 id로 노드를 찾는다. area / exit / feature / child / npc 전부 대상 */
export function findTarget(module, targetId) {
  if (!targetId) return null;

  for (const area of module.areas) {
    if (area.id === targetId) return { kind: 'area', node: area, areaId: area.id };

    for (const ex of area.exits ?? []) {
      if (ex.id === targetId) return { kind: 'exit', node: ex, areaId: area.id };
    }
    const found = walkFeatures(area.features ?? [], targetId, area.id, null);
    if (found) return found;
  }
  const npc = (module.npcs ?? []).find((n) => n.id === targetId);
  if (npc) return { kind: 'npc', node: npc, areaId: npc.location };
  return null;
}

function walkFeatures(features, targetId, areaId, parentId) {
  for (const f of features) {
    if (f.id === targetId) {
      return { kind: parentId ? 'child' : 'feature', node: f, areaId, parentId };
    }
    const deeper = walkFeatures(f.children ?? [], targetId, areaId, f.id);
    if (deeper) return deeper;
  }
  return null;
}

/** 특정 area의 노드를 전부 평탄화 (후보 목록 생성용) */
export function nodesInArea(module, areaId) {
  const area = module.areas.find((a) => a.id === areaId);
  if (!area) return [];
  const out = [];
  for (const ex of area.exits ?? []) out.push({ kind: 'exit', node: ex });
  const walk = (fs, parentId) => {
    for (const f of fs) {
      out.push({ kind: parentId ? 'child' : 'feature', node: f, parentId });
      walk(f.children ?? [], f.id);
    }
  };
  walk(area.features ?? [], null);
  for (const nid of area.npcs ?? []) out.push({ kind: 'npc', node: { id: nid } });
  return out;
}

/** ruleset.actions 조회 */
export function getAction(ruleset, actionId) {
  const a = ruleset.actions.find((x) => x.id === actionId);
  if (!a) throw new Error(`알 수 없는 액션: ${actionId}`);
  return a;
}

/** light source 정의 조회 */
export function getLightSource(ruleset, id) {
  return ruleset.light.sources.find((s) => s.id === id) ?? null;
}