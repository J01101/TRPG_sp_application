/**
 * 세션 저장(C안: 스냅샷 + append-only 로그) 검증.
 *
 * 인메모리 백엔드로 돌린다. IndexedDB 백엔드는 같은 인터페이스를 구현하므로
 * 여기서 통과하면 로직은 동일하게 동작한다 (브라우저에서는 backend-idb를 끼운다).
 */

import { newGame } from '../src/core/state.js';
import { applyAction } from '../src/core/reducer.js';
import { createMemoryBackend } from '../src/store/backend-memory.js';
import { Session } from '../src/store/session.js';

export function defineStoreSuite({ test, assert, ctx }) {
  const LIGHT = { actor: 'pc', action_id: 'use_item', target_id: 'torch' };
  const SCRIPT = [
    LIGHT,
    { actor: 'pc', action_id: 'search', target_id: 'f1_mural' },
    { actor: 'pc', action_id: 'listen', target_id: 'area_1' },
    { actor: 'pc', action_id: 'attack_melee', target_id: 'eska', weapon_id: 'bastard_sword' },
    { actor: 'pc', action_id: 'move', target_id: 'e1_to_2' },
    { actor: 'pc', action_id: 'search', target_id: 'f2_bundles' },
    { actor: 'pc', action_id: 'move', target_id: 'e2_to_3' },
    { actor: 'pc', action_id: 'search', target_id: 'f3_webs' },
    { actor: 'pc', action_id: 'listen', target_id: 'area_3' },
    { actor: 'pc', action_id: 'listen', target_id: 'area_3' },
  ];

  /** 저장 없이 순수하게 돌렸을 때의 기준 상태 */
  function pure(seed, n = SCRIPT.length) {
    let s = newGame(ctx, { seed });
    for (let i = 0; i < n; i++) s = applyAction(s, SCRIPT[i % SCRIPT.length], ctx).state;
    return s;
  }

  async function seeded(seed, n = SCRIPT.length, opts = {}) {
    const backend = createMemoryBackend();
    const session = await Session.create(backend, ctx, { seed, ...opts });
    for (let i = 0; i < n; i++) await session.dispatch(SCRIPT[i % SCRIPT.length]);
    return { backend, session };
  }

  // ── 생성 ──────────────────────────────────────────────

  test('store: 새 세션은 seq 0과 0번 스냅샷을 갖는다', async () => {
    const backend = createMemoryBackend();
    const session = await Session.create(backend, ctx, { seed: 'store-a' });
    assert.equal(session.seq, 0);
    assert.equal(session.meta.seed, 'store-a');
    assert.equal(session.meta.rulesetId, ctx.ruleset.id);
    const snap = await backend.latestSnapshot(session.id);
    assert.equal(snap.seq, 0);
    assert.equal(snap.state.party.areaId, 'area_1');
  });

  test('store: 시드를 주지 않으면 자동 생성된다', async () => {
    const backend = createMemoryBackend();
    const a = await Session.create(backend, ctx, {});
    const b = await Session.create(backend, ctx, {});
    assert.ok(a.meta.seed);
    assert.notEqual(a.meta.seed, b.meta.seed);
    assert.notEqual(a.id, b.id);
  });

  // ── 진행과 저장 ───────────────────────────────────────

  test('store: dispatch가 이벤트를 순서대로 쌓는다', async () => {
    const { backend, session } = await seeded('store-b', 5);
    assert.equal(session.seq, 5);
    const rows = await backend.getEvents(session.id);
    assert.equal(rows.length, 5);
    rows.forEach((r, i) => {
      assert.equal(r.seq, i + 1);
      assert.deepEqual(r.resolution, SCRIPT[i]);
      assert.equal(r.event.seq, i + 1);
    });
  });

  test('store: 저장을 거쳐도 순수 실행과 상태가 같다', async () => {
    const { session } = await seeded('store-c');
    assert.deepEqual(session.state, pure('store-c'));
  });

  test('store: 거부된 행동도 기록된다', async () => {
    const backend = createMemoryBackend();
    const session = await Session.create(backend, ctx, { seed: 'store-rej' });
    const ev = await session.dispatch({ actor: 'pc', action_id: 'teleport', target_id: 'area_3' });
    assert.equal(ev.outcome, 'rejected');
    const rows = await backend.getEvents(session.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event.outcome, 'rejected');
  });

  test('store: 같은 seq를 두 번 쓰면 거부된다 (append-only)', async () => {
    const { backend, session } = await seeded('store-append', 2);
    let threw = false;
    try {
      await backend.appendEvent(session.id, 1, { resolution: LIGHT, event: {} });
    } catch {
      threw = true;
    }
    assert.ok(threw, '기존 이벤트를 덮어쓸 수 없어야 한다');
  });

  // ── 스냅샷 주기 ───────────────────────────────────────

  test('store: 스냅샷은 N턴마다만 찍힌다', async () => {
    const { backend, session } = await seeded('store-snap', 25, { snapshotEvery: 10 });
    assert.equal((await backend.latestSnapshot(session.id)).seq, 20);
    assert.equal((await backend.latestSnapshot(session.id, 15)).seq, 10);
    assert.equal((await backend.latestSnapshot(session.id, 5)).seq, 0);
  });

  test('store: 로드는 가장 가까운 스냅샷 이후만 재생한다', async () => {
    const { backend, session } = await seeded('store-load', 25, { snapshotEvery: 10 });
    const { session: loaded, replayed } = await Session.load(backend, ctx, session.id);
    assert.equal(replayed, 5, '20번 스냅샷 이후 5턴만 재생해야 한다');
    assert.deepEqual(loaded.state, session.state);
  });

  test('store: 스냅샷을 끄면 전량 재생한다', async () => {
    const { backend, session } = await seeded('store-nosnap', 12, { snapshotEvery: 0 });
    const { session: loaded, replayed } = await Session.load(backend, ctx, session.id);
    assert.equal(replayed, 12);
    assert.deepEqual(loaded.state, session.state);
  });

  // ── 재개 ──────────────────────────────────────────────

  test('store: 로드 후 이어서 진행해도 순수 실행과 일치한다', async () => {
    const { backend, session } = await seeded('store-resume', 6, { snapshotEvery: 5 });
    const { session: loaded } = await Session.load(backend, ctx, session.id);
    for (let i = 6; i < SCRIPT.length; i++) await loaded.dispatch(SCRIPT[i]);
    assert.deepEqual(loaded.state, pure('store-resume'));
    assert.equal(loaded.seq, SCRIPT.length);
  });

  test('store: toSeq를 주면 그 시점 상태를 만든다', async () => {
    const { backend, session } = await seeded('store-toseq', 10, { snapshotEvery: 10 });
    const { session: mid } = await Session.load(backend, ctx, session.id, { toSeq: 4 });
    assert.equal(mid.seq, 4);
    assert.deepEqual(mid.state, pure('store-toseq', 4));
  });

  // ── 되감기 ────────────────────────────────────────────

  test('store: 되감기는 상태를 되돌리고 이후 이벤트를 버린다', async () => {
    const { backend, session } = await seeded('store-rewind', 10, { snapshotEvery: 5 });
    await session.rewind(4);

    assert.equal(session.seq, 4);
    assert.deepEqual(session.state, pure('store-rewind', 4));

    const rows = await backend.getEvents(session.id);
    assert.equal(rows.length, 4);
    assert.equal((await backend.latestSnapshot(session.id)).seq, 0, '5번 스냅샷도 버려야 한다');
  });

  test('store: 되감기 후 다른 선택을 하면 새 분기가 이어진다', async () => {
    const { backend, session } = await seeded('store-branch', 8, { snapshotEvery: 5 });
    await session.rewind(3);
    const ev = await session.dispatch({ actor: 'pc', action_id: 'listen', target_id: 'area_1' });
    assert.equal(ev.seq, 4);
    const rows = await backend.getEvents(session.id);
    assert.equal(rows.length, 4);
    assert.equal(rows[3].resolution.action_id, 'listen');
  });

  test('store: 도달하지 않은 시점으로는 되감을 수 없다', async () => {
    const { session } = await seeded('store-far', 3);
    let threw = false;
    try {
      await session.rewind(99);
    } catch {
      threw = true;
    }
    assert.ok(threw);
  });

  // ── 이력 ──────────────────────────────────────────────

  test('store: history는 이벤트만 순서대로 돌려준다', async () => {
    const { session } = await seeded('store-hist', 5);
    const h = await session.history();
    assert.equal(h.length, 5);
    h.forEach((e, i) => assert.equal(e.seq, i + 1));
    const partial = await session.history({ fromSeq: 3, toSeq: 4 });
    assert.equal(partial.length, 2);
    assert.equal(partial[0].seq, 3);
  });

  // ── 내보내기 / 가져오기 ───────────────────────────────

  test('store: export는 시드와 resolution만 담는다', async () => {
    const { session } = await seeded('store-export', 10);
    const save = await session.export();
    assert.equal(save.format, 'trpg-sp/save@1');
    assert.equal(save.seed, 'store-export');
    assert.equal(save.resolutions.length, 10);
    assert.deepEqual(save.resolutions, SCRIPT);
    assert.equal(save.state, undefined, '스냅샷은 세이브에 넣지 않는다');
  });

  test('store: import한 세션은 원본과 상태가 같다', async () => {
    const { session } = await seeded('store-io', 10);
    const save = await session.export();

    const other = createMemoryBackend();
    const restored = await Session.import(other, ctx, save);
    assert.deepEqual(restored.state, session.state);
    assert.equal(restored.seq, session.seq);
    assert.notEqual(restored.id, session.id, '가져오기는 새 세션이다');
  });

  test('store: 룰셋이 다른 세이브는 거부된다', async () => {
    const { session } = await seeded('store-mismatch', 2);
    const save = await session.export();
    save.rulesetId = 'some-other-ruleset';
    let threw = false;
    try {
      await Session.import(createMemoryBackend(), ctx, save);
    } catch {
      threw = true;
    }
    assert.ok(threw);
  });

  test('store: 알 수 없는 형식은 거부된다', async () => {
    let threw = false;
    try {
      await Session.import(createMemoryBackend(), ctx, { format: 'nope', resolutions: [] });
    } catch {
      threw = true;
    }
    assert.ok(threw);
  });

  // ── 목록과 삭제 ───────────────────────────────────────

  test('store: 세션 목록과 삭제', async () => {
    const backend = createMemoryBackend();
    const a = await Session.create(backend, ctx, { seed: 'list-a', title: '첫 번째' });
    await a.dispatch(LIGHT);
    const b = await Session.create(backend, ctx, { seed: 'list-b', title: '두 번째' });

    const list = await Session.list(backend);
    assert.equal(list.length, 2);
    assert.ok(list.some((s) => s.title === '첫 번째'));

    await a.delete();
    assert.equal((await Session.list(backend)).length, 1);
    assert.equal((await backend.getEvents(a.id)).length, 0, '이벤트도 함께 지워져야 한다');
    assert.equal(await backend.latestSnapshot(a.id), null);
  });

  test('store: 없는 세션을 로드하면 실패한다', async () => {
    let threw = false;
    try {
      await Session.load(createMemoryBackend(), ctx, 'no-such-id');
    } catch {
      threw = true;
    }
    assert.ok(threw);
  });
}