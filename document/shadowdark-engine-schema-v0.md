# Shadowdark 엔진 스키마 초안 v0

세로 슬라이스(방 3개 · PC 1 · 동료 1 · 10턴 검증)를 돌리기 위한 최소 스키마.
출처는 Shadowdark RPG Quickstart Set V2-4 (Player Guide / GM Guide).

---

## 0. 세 스키마의 관계

```
ruleset.json   (정적, 룰북에서 1회 추출)      ← 규칙. 절대 변하지 않음
module.json    (정적, 어드벤처에서 1회 추출)  ← 던전. 절대 변하지 않음
state (IndexedDB)  (동적, 매 턴 갱신)         ← 정본. 시스템만 씀
   ↕
LLM 출력 계약  (휘발성, 매 턴 2회)            ← 판단 요청 / 묘사 요청
```

원칙: **LLM은 ruleset과 module을 읽을 수만 있고, state는 계약을 통해서만 건드린다.**

---

## 1. 룰셋 스키마 — `ruleset.json`

### 1-1. 코어

```json
{
  "id": "shadowdark-qs-v2.4",
  "stats": ["STR", "DEX", "CON", "INT", "WIS", "CHA"],

  "resolution": {
    "type": "d20_vs_dc",
    "formula": "1d20 + stat_mod + bonus",
    "success": "total >= dc",
    "nat_1": "auto_fail",
    "nat_20": "auto_success",
    "advantage": "roll 2d20, keep highest",
    "disadvantage": "roll 2d20, keep lowest"
  },

  "difficulty_tiers": [
    { "id": "easy",    "dc": 9,  "hint": "좁은 틈 뛰어넘기, 방심한 보초에게 접근" },
    { "id": "normal",  "dc": 12, "hint": "뻑뻑한 문 걷어차기, 허술한 자물쇠 따기" },
    { "id": "hard",    "dc": 15, "hint": "급류 거슬러 헤엄치기, 빈사자 응급처치" },
    { "id": "extreme", "dc": 18, "hint": "한 손으로 미끄러운 절벽 오르기" }
  ],

  "distances": {
    "close": "5ft",
    "near":  "30ft",
    "far":   "시야 내"
  }
}
```

`difficulty_tiers[].hint`가 중요합니다. **LLM이 DC를 숫자로 정하지 않고 이 네 개 중 하나를 고르게** 하는 근거가 되고, `dc` 값은 시스템만 봅니다.

### 1-2. 시계와 광원 — 실시간 문제의 공식 해답

룰북 44쪽에 실시간 추적이 불가능한 경우의 공식 대체 규칙이 있습니다: **1시간 = 10라운드**.
하우스룰이 아니라 룰북이 제공하는 환산이므로 그대로 씁니다.

```json
{
  "clock": {
    "unit": "round",
    "modes": ["crawling", "combat"],
    "hour_in_rounds": 10,
    "default_turn_cost": 1
  },

  "light": {
    "single_active_timer": true,
    "sources": [
      { "id": "torch",   "radius": "near",  "duration_rounds": 10 },
      { "id": "lantern", "radius": "near",  "duration_rounds": 10 },
      { "id": "oil",     "radius": "close", "duration_rounds": 10 }
    ],
    "relight_rule": "기존 타이머가 살아있으면 새 광원은 그 타이머에 편승. 잔량이 얼마 안 남았으면 기존 광원을 모두 끄고 새 타이머 시작",
    "on_expire": {
      "state": "total_darkness",
      "effects": [
        "비-암시야 캐릭터는 대부분의 판정에 disadvantage",
        "매 크롤링 라운드마다 랜덤 인카운터 체크"
      ]
    }
  }
}
```

**`hour_in_rounds`는 튜닝 손잡이입니다.** 물리 테이블에서는 크롤링 라운드 하나가 상당한 분량의 픽션을 덮지만, 텍스트 플레이에서는 방 하나에 3~4행동을 쓰기 쉽습니다. 10을 그대로 쓰면 횃불 하나에 방 3개 정도가 되는데, 실제로 돌려보고 20~30으로 올릴 수 있게 값으로 빼두세요.

### 1-3. 액션 — LLM이 고르는 후보 목록

```json
{
  "actions": [
    {
      "id": "move",
      "name": "이동",
      "trigger_hint": "인접한 방이나 통로로 이동",
      "check": null,
      "turn_cost": 1
    },
    {
      "id": "search",
      "name": "수색",
      "trigger_hint": "특정 대상을 자세히 조사",
      "check": { "stat": "WIS", "dc_tier": "from_target" },
      "auto_success_if": "대상 위치를 정확히 지목한 경우",
      "turn_cost": 1
    },
    {
      "id": "force_door",
      "name": "문 강제 개방",
      "check": { "stat": "STR", "dc_tier": "from_target" },
      "turn_cost": 1
    },
    {
      "id": "pick_lock",
      "name": "자물쇠 따기",
      "check": { "stat": "DEX", "dc_tier": "from_target" },
      "turn_cost": 1
    },
    {
      "id": "listen",
      "name": "엿듣기",
      "check": { "stat": "WIS", "dc_tier": "normal" },
      "turn_cost": 1
    },
    {
      "id": "attack_melee",
      "name": "근접 공격",
      "check": { "stat": "STR", "vs": "target_ac" },
      "on_hit": "roll weapon damage",
      "turn_cost": 1,
      "mode": "combat"
    },
    {
      "id": "attack_ranged",
      "name": "원거리 공격",
      "check": { "stat": "DEX", "vs": "target_ac" },
      "on_hit": "roll weapon damage",
      "turn_cost": 1,
      "mode": "combat"
    },
    {
      "id": "talk",
      "name": "대화",
      "check": null,
      "note": "사교 판정은 원칙적으로 굴리지 않음. 말한 내용으로 판단",
      "turn_cost": 0
    }
  ]
}
```

`check: null`인 액션이 있다는 게 핵심입니다. 룰북은 "훈련된 일은 그냥 성공한다"를 명시하고, 사교는 CHA 판정이 아니라 발언 내용으로 처리하라고 합니다. 즉 **모든 선언이 판정으로 가지 않습니다.** 이걸 스키마에 박아두지 않으면 LLM이 매사에 주사위를 요구합니다.

`dc_tier: "from_target"`은 DC를 module의 대상 노드가 들고 있다는 뜻입니다. LLM이 아니라 데이터가 난이도를 갖습니다.

### 1-4. NPC 태도 — 요구사항이 규칙으로 이미 존재함

```json
{
  "npc_reaction": {
    "formula": "2d6 + cha_mod",
    "tiers": [
      { "max": 6,    "attitude": "hostile" },
      { "max": 8,    "attitude": "suspicious" },
      { "max": 9,    "attitude": "neutral" },
      { "max": 11,   "attitude": "curious" },
      { "min": 12,   "attitude": "friendly" }
    ],
    "ladder": ["hostile", "suspicious", "neutral", "curious", "friendly"],
    "shift_rule": "이벤트에 따라 사다리를 한 칸씩 이동"
  }
}
```

이 5단계 사다리와 "한 칸 이동"이 원래 목표였던 **NPC 기억·목격자 반영의 걸이**가 됩니다. 어드벤처 원문에도 "PC가 시끄럽게 굴면 태도를 적대 쪽으로 한 칸 옮긴다"는 지시가 곳곳에 있으니, 규칙이 이미 그 구조를 요구하고 있는 셈입니다.

### 1-5. 인카운터 · 사기

```json
{
  "encounter": {
    "danger_levels": {
      "unsafe": { "check_every_rounds": 30 },
      "risky":  { "check_every_rounds": 2 },
      "deadly": { "check_every_rounds": 1 }
    },
    "trigger_roll": "1d6",
    "note": "모듈이 자체 주기와 임계값을 덮어쓸 수 있음"
  },
  "morale": {
    "trigger": "수가 절반으로 줄거나(단일 개체면 HP 절반) ",
    "check": { "stat": "WIS", "dc": 15 },
    "on_fail": "flee"
  }
}
```

### 1-6. `guidance` — 코드로 옮길 수 없는 것

```json
{
  "guidance": {
    "tone": "죽음이 가깝고 자원이 모자란 던전 탐험. 영웅담이 아니라 도굴에 가까움",
    "gm_principles": ["어둠을 존중할 것", "..."],
    "narration_style": "감각 정보 위주, 짧게"
  }
}
```

이건 시스템이 집행하지 않고 **묘사 요청(Call B) 프롬프트에 그대로 주입**만 합니다. 1장에서 이야기한 `executable` / `guidance` 분리가 여기서 실물이 됩니다.

---

## 2. 상태 스키마 — IndexedDB

### 2-1. 오브젝트 스토어

| 스토어 | 키 | 성격 | 내용 |
|---|---|---|---|
| `campaign` | id | 스냅샷 | ruleset_id, module_id, seed, 생성 시각 |
| `characters` | id | 스냅샷 | PC와 동료 시트 |
| `clock` | 단일 레코드 | 스냅샷 | mode, round, 광원 잔량, 인카운터 카운터 |
| `world` | area_id | 스냅샷 | 방별 발견/소진 상태, 전역 플래그 |
| `npcs` | npc_id | 스냅샷 | 태도, 위치, **기억 배열** |
| `log` | seq (자동증가) | **append-only** | 턴마다 확정된 이벤트 |
| `narration` | seq | 캐시 | LLM 서술문. 정본 아님, 지워도 무방 |

`log`만 추가 전용이고 나머지는 전부 그것의 파생 스냅샷입니다. 이 구조 하나로 세이브·재개·되감기·NPC 기억이 동시에 해결됩니다.

### 2-2. 캐릭터

```json
{
  "id": "pc",
  "role": "player",
  "name": "Yriel",
  "class": "Fighter", "ancestry": "Elf", "level": 1,
  "stats": { "STR": 3, "DEX": 1, "CON": 2, "INT": -1, "WIS": 0, "CHA": 0 },
  "ac": 15, "hp": { "current": 9, "max": 9 },
  "gear_slots": { "used": 7, "max": 10 },
  "inventory": [
    { "id": "torch", "qty": 3 },
    { "id": "longsword", "damage": "1d8", "type": "melee" }
  ],
  "conditions": [],
  "talents": []
}
```

동료도 같은 스키마에 `role: "companion"`과 정책을 얹습니다.

```json
{
  "id": "elbin",
  "role": "companion",
  "policy": {
    "combat":  "가장 가까운 적을 근접 공격",
    "crawl":   "선두의 뒤를 따르며 후방 경계",
    "on_pc_low_hp": "치유 주문 사용",
    "restricted_to": ["heal", "attack_melee", "listen"],
    "forbidden": ["decisive_check"]
  },
  "voice": { "traits": ["과묵함", "신앙심 깊음"], "verbosity": "short" }
}
```

`restricted_to`와 `forbidden`이 "적당히 유능한 동료"를 프롬프트가 아니라 **데이터로** 고정하는 장치입니다.

### 2-3. 시계

```json
{
  "mode": "crawling",
  "round": 14,
  "light": { "source": "torch", "remaining_rounds": 6, "lit_at_round": 10 },
  "encounter_counter": 1,
  "in_darkness": false
}
```

`remaining_rounds`가 IndexedDB에 있다는 것 = 3일 뒤에 열어도 긴장이 그대로 보존된다는 뜻입니다. 실시간 스톱워치로는 불가능한 부분입니다.

### 2-4. NPC — 프로젝트의 핵심

```json
{
  "id": "eska",
  "name": "Eska",
  "traits": ["교활함", "불충함"],
  "attitude": "suspicious",
  "location": "area_1",
  "knows": ["stolen_pearl_hidden_in_area_2"],
  "memories": [
    {
      "round": 9,
      "event_id": 42,
      "role": "witness",
      "summary": "PC가 자기 동족을 벽에 몰아붙이는 걸 천장에서 봤다",
      "valence": -2,
      "surfaced": false
    }
  ]
}
```

- `role`이 `"participant"`인지 `"witness"`인지를 구분해야 "그 자리에 있던 목격자의 태도도 달라진다"가 구현됩니다.
- `valence` 누적이 임계를 넘으면 `attitude`를 사다리에서 한 칸 이동시킵니다. 이 판단은 **시스템이** 합니다.
- `surfaced: false`인 기억이 있으면 그 NPC가 등장하는 턴에 묘사 요청으로 넘겨서 **NPC가 먼저 그 얘기를 꺼내게** 하고, 꺼낸 뒤 `true`로 바꿉니다.

### 2-5. 로그 이벤트

```json
{
  "seq": 42,
  "round": 9,
  "actor": "pc",
  "action_id": "attack_melee",
  "target": "beastman_3",
  "roll": { "dice": "1d20", "raw": 14, "mod": 3, "total": 17, "vs": 13, "result": "hit" },
  "effects": [
    { "type": "hp", "target": "beastman_3", "delta": -6 },
    { "type": "clock", "delta_rounds": 1 }
  ],
  "witnesses": ["eska", "elbin"],
  "flags_set": []
}
```

`witnesses`가 2-4의 기억 배열을 자동으로 채웁니다. 이벤트를 쓸 때 그 방에 있던 NPC id를 전부 넣기만 하면 되므로 별도 로직이 거의 필요 없습니다.

---

## 3. LLM 출력 계약

한 턴에 두 번 호출합니다. 사이에 시스템이 낍니다.

### 3-1. Call A — 판단 요청

**보내는 것**
- 현재 방의 상호작용 가능 대상 목록 (id, 이름, 한 줄)
- 캐릭터 시트 요약 (스탯 모디파이어, 소지품 id)
- 사용 가능한 액션 후보 (`ruleset.actions` 중 현재 모드·상황에 맞는 것만 필터)
- `difficulty_tiers`의 id와 hint
- 최근 로그 3~5건
- 플레이어의 자유 서술

**받는 것 — 이 형태만 허용**

```json
{
  "interpretation": "잠긴 문의 자물쇠를 단검 끝으로 따려 한다",
  "unclear": false,
  "clarify_question": null,
  "resolutions": [
    {
      "actor": "pc",
      "action_id": "pick_lock",
      "target_id": "area_11_door",
      "stat": "DEX",
      "dc_tier": "hard",
      "advantage": "none"
    }
  ]
}
```

강제 규칙:

- `action_id`, `target_id`, `stat`, `dc_tier`는 **전부 보낸 목록 안의 값**이어야 함
- 숫자를 직접 쓰는 필드가 하나도 없음 (DC도 tier id로만)
- 애매하면 `unclear: true` + `clarify_question`. **LLM이 임의로 메꾸는 것보다 되묻는 것이 항상 낫다**는 걸 프롬프트에 명시
- `resolutions`는 배열이지만 슬라이스 단계에서는 최대 1개로 제한

검증 실패 시: 오류를 붙여 1회 재요청 → 재실패 시 `unclear: true`로 간주하고 플레이어에게 되물음.

### 3-2. 시스템 구간 (LLM 없음)

1. `resolutions` 검증
2. `dc_tier` → DC 숫자 조회. `from_target`이면 module 노드에서 가져옴
3. 주사위 굴림, 성공/실패 판정
4. 효과 적용: HP, 인벤토리, 플래그, `turn_cost`만큼 라운드 진행
5. 광원 잔량 차감, 0이면 `in_darkness = true`
6. 인카운터 주기 도달 여부 체크
7. 동료 정책 평가 → 해당하면 동료 판정도 여기서 굴림
8. 발언 트리거 평가: 판정 실패 / 새 방 진입 / N턴 무상호작용 / `surfaced: false` 기억 보유
9. `log`에 이벤트 기록, `witnesses` 채움, NPC 태도 재계산

**이 시점에 결과는 전부 확정입니다.** Call B는 이걸 뒤집을 수 없습니다.

### 3-3. Call B — 묘사 요청

**보내는 것**
- 확정된 이벤트 (주사위 눈까지 포함 — 숨기지 않는 편이 신뢰를 줍니다)
- 변화 전/후 상태 (HP 9→3, 광원 7→6)
- 방의 감각 앵커 (module의 `sensory`)
- 발동한 트리거와 그 종류
- 등장 NPC의 태도, traits, `surfaced: false` 기억 요약
- `ruleset.guidance`

**받는 것**

```json
{
  "narration": "단검 끝이 자물쇠 안쪽에서 미끄러진다. 금속이 긁히는 소리가 복도 저편까지 퍼진다.",
  "companion_line": "엘빈이 낮게 말한다. \"소리가 너무 컸어.\"",
  "npc_lines": [],
  "surfaced_memory_ids": []
}
```

금지 사항을 프롬프트에 명시:

- 수치를 새로 만들지 말 것 (HP, DC, 거리, 시간)
- 판정 결과와 다른 결말을 쓰지 말 것
- 없는 아이템·출구·NPC를 등장시키지 말 것
- 시간을 진행시키지 말 것 ("한참 뒤에" 금지)
- 플레이어의 다음 행동을 대신 결정하지 말 것

`surfaced_memory_ids`를 돌려받아 시스템이 해당 기억을 `surfaced: true`로 표시합니다. LLM이 상태를 바꾸는 유일한 경로이고, 그마저도 id를 돌려주는 것뿐입니다.

---

## 4. 부록 — 모듈 스키마 `module.json`

Lost Citadel의 방 서술이 이미 매우 규칙적이라, 거의 기계적으로 옮겨집니다.
원문 패턴: `방 번호 · 이름` → `명사: 감각 서술` → `• 상호작용 요소. 규칙` → `▶ 하위 결과`

```json
{
  "id": "lost-citadel",
  "defaults": {
    "danger_level": "risky",
    "encounter_check_every_rounds": 2,
    "encounter_trigger": "1d6 == 1",
    "light": "total_darkness",
    "doors": { "material": "stone", "stuck_chance": "1:6" }
  },
  "areas": [
    {
      "id": "area_1",
      "name": "벽화의 방",
      "sensory": {
        "walls": "바닥부터 천장까지 보석빛 벽화",
        "pillars": "위아래를 검은 대리석으로 두른 기둥"
      },
      "exits": [ { "to": "area_2", "via": "opening" } ],
      "features": [
        {
          "id": "mural",
          "name": "벽화",
          "desc": "흰 옷의 사람들이 거대한 검은 황소 앞에 무릎 꿇은 장면",
          "children": [
            {
              "id": "hidden_niche",
              "hidden": true,
              "reveal": { "action": "search", "location": "황소상 뒤", "auto": true },
              "loot": [ { "name": "은상감 황소뿔", "value_gp": 30 } ]
            }
          ]
        }
      ],
      "npcs": ["eska"],
      "triggers": [
        {
          "when": "eska_alarmed",
          "effect": { "spawn": { "area": "area_2", "npc": "ettercap", "count": 3, "attitude": "hostile" } }
        }
      ]
    }
  ]
}
```

`hidden` + `reveal`이 발견 게이팅, `children`이 원문의 `▶` 계층, `triggers`가 방을 넘나드는 인과입니다. **원작 어드벤처의 구조가 그대로 이 세 개로 환원됩니다** — 이게 Shadowdark를 첫 룰셋으로 고른 실무적 이득입니다.

---

## 5. 착수 순서

1. `ruleset.json`에서 1-1 ~ 1-3만 채운다 (태도·인카운터는 나중)
2. Lost Citadel의 방 1·2·3만 `module.json`으로 옮긴다
3. 사전생성 캐릭터에서 PC 1명(Fighter Yriel), 동료 1명(Priest Elbin)을 `characters`에 박는다
4. IndexedDB 스토어와 `log` 추가 로직을 만든다
5. Call A → 시스템 구간 → Call B 루프를 붙인다
6. 10턴을 돌려 성공 기준 3개를 확인한다

4번까지는 LLM 없이 콘솔에서 액션 id를 직접 입력해 돌려볼 수 있습니다. 그 상태로 규칙 엔진이 안 깨지는 걸 먼저 확인하고 나서 API를 붙이는 편이 디버깅이 훨씬 쉽습니다.
