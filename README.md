# TRPG_sp_application

룰북을 데이터로 입력하면 GM과 동료 플레이어를 대신해주는 솔로 플레이용 TRPG 시스템.

현재 단계: **세로 슬라이스** — Shadowdark(Quickstart) 룰셋, Lost Citadel 1~3번 방, PC 1명 + 동료 1명으로 한 턴이 도는지 검증 중.

## 설계 원칙

- **판정과 자원은 시스템이 소유한다.** LLM은 묘사와 전개만 담당하고, 주사위·수치·상태를 바꾸지 못한다.
- **엔진 코어는 순수 함수다.** `applyAction(state, resolution, ctx) → { state, event }`. 저장소·네트워크·DOM을 건드리지 않는다.
- **난수는 시드 기반이다.** 같은 시드 + 같은 입력 = 같은 결과. `Math.random()`은 쓰지 않는다.
- **시드 데이터는 불변이다.** `data/`는 읽기만 하고, 변하는 것은 상태뿐이다.

## 실행

### 테스트 (택 1 — 둘 다 같은 `test/suite.js`를 돌린다)

```bash
npm test          # Node 러너. 111개 테스트
npm run test:shim # 브라우저용 assert 셔임이 같은 판정을 내는지 확인
```

또는 **프로젝트 루트를 연 상태에서** `test/index.html`에 우클릭 → Open with Live Server.

> 루트를 열어야 한다. `test/` 폴더만 열면 Live Server의 루트가 `test/`가 되어
> `data/`와 `src/`가 서버 범위 밖으로 나간다.
> `file://`로 직접 열면 ES 모듈과 `fetch`가 CORS에 막혀 실패한다.

### 콘솔 주행

```bash
npm run play                    # 손으로 쓴 대본 10턴
node src/harness/console.js --seed=abc
```

## 구조

```
data/                 불변 시드. 룰북과 어드벤처에서 1회 추출
  ruleset.json          판정식, DC, 시계, 광원, 액션, 반응표
  module.json           Lost Citadel 1~3번 방
  characters.json       PC(이리엘) + 동료(엘빈)
  bestiary.json         에터캡, 비스트맨

src/
  core/
    rng.js              시드 난수, 주사위, advantage/disadvantage
    state.js            newGame, 조회 헬퍼
    reducer.js          applyAction — 엔진 본체
  data/
    resolvers.js        "STR|DEX", "from_target" 등 문자열 규칙 해석
    load.js             브라우저용 fetch 로더
  store/
    session.js          세션 저장 전략 (스냅샷 + append-only 로그)
    backend-idb.js      IndexedDB 백엔드
    backend-memory.js   인메모리 백엔드 (테스트·비저장 세션용)
  llm/
    candidates.js       후보 목록 생성. LLM의 재량 범위를 물리적으로 결정
    callA.js            판단 요청 — 프롬프트, 검증, 재시도
    narration.js        사실 명세 생성. 서술이 다룰 수 있는 것의 전부
    callB.js            묘사 요청 — 프롬프트, 검증, 대체 서술
    gemini.js           Google AI Studio 클라이언트
  harness/
    console.js          LLM 없이 대본을 돌리는 실행기 (Node 전용)

test/
  suite.js              엔진 테스트 35개. 러너에 의존하지 않음
  store-suite.js        저장 테스트 21개
  llm-suite.js          Call A 테스트 27개 (네트워크 없음)
  callb-suite.js        Call B 테스트 28개 (네트워크 없음)
  runner.js             브라우저용 assert 셔임 + 러너
  index.html            브라우저 테스트 페이지
  node.js               Node 러너
  selftest.js           셔임 건전성 확인

document/
  shadowdark-engine-schema-v0.md   스키마 설계 문서
```

의존성은 없다. `node --test`는 Node 내장 기능이고, `npm install`을 할 일이 없다.

## 한 턴의 파이프라인

`reducer.js`의 `applyAction`이 순서대로 탄다.

1. 검증 — 액션·행위자·모드·동료 제약
2. 사전 조건 — stub 출구, 미발견 대상, 미소지 물품 등 거부
3. 판정 — d20 + 수정치 vs DC/AC (암흑이면 disadvantage)
4. 효과 — 이동, 발견, 전리품, 피해, 점화
5. 시간 — `turn_cost`만큼 라운드 진행 → 광원 차감 → 암흑 전환
6. 랜덤 인카운터
7. 트리거 — 플래그, NPC 이동, 매복 배치
8. 동료 자율 행동 — 정책 평가, 발언 트리거
9. 목격과 기억 — 목격자 기록, 태도 재계산

이벤트 로그는 상태의 일부가 아니다. `applyAction`은 `event`를 반환할 뿐이고,
그것을 쌓는 건 store의 일이다.

## 세로 슬라이스 완료 기준

- [x] 라운드와 광원이 매 턴 정확히 감소
- [x] 광원 소진 → `inDarkness` → 판정에 disadvantage
- [x] 에스카 공격 → 플래그 → 2번 방 매복 3마리
- [x] 같은 시드 + 같은 입력 = 완전히 동일한 로그
- [x] 저장 후 다시 열면 같은 상태로 이어진다

## 저장 전략

이벤트는 매 턴 append-only로 쌓고, 스냅샷은 N턴(기본 10)마다만 찍는다.
로드는 가장 가까운 스냅샷에서 시작해 그 이후 이벤트만 재생한다.

- 이벤트 레코드는 `{ resolution, event }` 두 개를 담는다.
  재생에는 `resolution`이 필요하고, 과거 이력을 다시 그릴 때는 `event`가 필요하다.
- 세이브 파일(`export()`)에는 시드와 resolution 배열만 넣는다. 스냅샷은 넣지 않는다 —
  스냅샷은 엔진 버전에 묶여 있어서 다른 버전으로 가져가면 오히려 해가 된다.
- 되감기(`rewind()`)는 이후 이벤트와 스냅샷을 버린다. 되감고 다른 선택을 하면
  원래의 미래는 더 이상 이 세션의 것이 아니다.

측정치 (200턴 기준): 상태 13 KB, 이벤트 68 KB, resolution 배열 12 KB, 전량 재생 276 ms.

## Call A

플레이어의 자유 서술 → "어떤 규칙이 발동하는가".

LLM은 열거된 값 중에서 고르기만 한다. DC조차 숫자가 아니라 등급 id로만 받고,
실제 숫자는 시스템이 조회한다. 재량 범위를 결정하는 건 `candidates.js`다 —
거기 없는 것은 고를 수 없고, 고르면 검증에서 떨어진다.

- 숨겨진 것은 후보에 넣지 않는다. 발견은 판정으로만 열린다.
- 갈 수 없는 곳은 `blocked`에 넣는다. 서술은 가능하되 선택은 불가.
- 대상마다 `applicable_actions`를 함께 준다. 벽화에 자물쇠 따기를 시도하지 못하게.
- 검증 실패 시 오류를 붙여 1회 재요청. 그래도 실패하면 예외 대신 `unclear`로 떨어뜨린다.
  게임 루프가 죽으면 안 된다.

동료의 `forbidden_actions`는 절대적이다. 플레이어가 지시해도 열리지 않는다.
발견·해결의 주도권을 플레이어에게 묶어두는 장치인데, 지시로 우회 가능하면 의미가 없다.

## Call B

확정된 결과 → 문장. Call A와 정반대다. 저기서는 자유 서술이 들어오고 구조화된 값이
나갔지만, 여기서는 구조화된 사실이 들어가고 자유 서술이 나온다.

**이 호출은 상태를 바꿀 수 없다.** 유일한 예외가 `surfaced_memory_ids`인데, 그마저도
"이 기억을 꺼냈다"는 id 목록일 뿐이고 표시는 `surfaceMemories()`가 한다.
구조적으로 쓸 곳이 없다는 게 최선의 방어다.

값싼 방어책 하나를 더 걸었다 — **사실 명세에 등장하지 않는 숫자를 서술에 쓰면 거부한다.**
"앞으로 47라운드는 버틸 것 같다" 같은 문장이 그대로 통과하는 걸 막는다.
`validateOptions.checkDigits`로 끌 수 있다.

두 번 실패하면 `fallbackNarration()`이 사실 명세만으로 템플릿 서술을 만든다.
밋밋하지만 사실은 정확하고, 무엇보다 진행이 멈추지 않는다.

## 다음

- `src/core/turn.js` — Call A → applyAction → Call B → surfaceMemories 한 턴 묶기
- `src/ui/` — 마지막

## 알려진 튜닝 지점

- `ruleset.json`의 `clock.hour_in_rounds` — 현재 10. 룰북 공식 환산값이지만 텍스트 플레이에는 빡빡하다. 20~30 검토.
- `characters.json`의 `voice.triggers` — 동료 발언 빈도. LLM 대사를 붙인 뒤 재조정 필요.
- 몬스터 id는 생성 순서에 묶인다. Call A에 넘길 후보 목록에 현재 구역의 개체 id를 반드시 포함시킬 것.