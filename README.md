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
npm test          # Node 러너. 34개 테스트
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
  harness/
    console.js          LLM 없이 대본을 돌리는 실행기 (Node 전용)

test/
  suite.js              테스트 본문 34개. 러너에 의존하지 않음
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

## 세로 슬라이스 완료 기준

- [x] 라운드와 광원이 매 턴 정확히 감소
- [x] 광원 소진 → `inDarkness` → 판정에 disadvantage
- [x] 에스카 공격 → 플래그 → 2번 방 매복 3마리
- [x] 같은 시드 + 같은 입력 = 완전히 동일한 로그

## 다음

- `src/store/idb.js` — 상태 저장. 로그는 append-only, 스냅샷은 N턴마다
- `src/llm/callA.js` — 판단 요청. 후보 목록 생성 + 응답 스키마 검증
- `src/llm/callB.js` — 묘사 요청
- `src/ui/` — 마지막

## 알려진 튜닝 지점

- `ruleset.json`의 `clock.hour_in_rounds` — 현재 10. 룰북 공식 환산값이지만 텍스트 플레이에는 빡빡하다. 20~30 검토.
- `characters.json`의 `voice.triggers` — 동료 발언 빈도. LLM 대사를 붙인 뒤 재조정 필요.
- 몬스터 id는 생성 순서에 묶인다. Call A에 넘길 후보 목록에 현재 구역의 개체 id를 반드시 포함시킬 것.