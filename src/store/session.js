/**
 * 세션 저장 전략 (C안: 혼합).
 *
 *   이벤트는 매 턴 append-only로 쌓고, 스냅샷은 N턴마다만 찍는다.
 *   로드는 가장 가까운 스냅샷에서 시작해 그 이후 이벤트만 재생한다.
 *
 * 왜 이 방식인가
 * - 스냅샷만: 되감기 불가. 쓰기량이 턴에 비례해 커진다.
 * - 재생만  : 저장은 작지만, 엔진 코드나 시드 데이터를 고치는 순간 기존 세이브가
 *             전부 다른 게임으로 재생된다. 개발 중에는 못 쓴다.
 * - 혼합    : 코드를 고쳐도 스냅샷은 살아남아 최대 N-1턴만 어긋난다.
 *
 * 재생에는 event가 아니라 resolution이 필요하다. 그래서 두 개를 함께 저장한다.
 * event는 UI가 과거 이력을 다시 그릴 때 쓰고, resolution은 재생에 쓴다.
 */

import { newGame } from '../core/state.js';
import { applyAction } from '../core/reducer.js';

const DEFAULT_SNAPSHOT_EVERY = 10;

function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `s_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e9).toString(36)}`;
}

export class Session {
  #backend;
  #ctx;
  #state;

  constructor({ backend, ctx, meta, state }) {
    this.#backend = backend;
    this.#ctx = ctx;
    this.#state = state;
    this.meta = meta;
  }

  get id() {
    return this.meta.id;
  }

  /** 현재 상태. 불변이므로 그대로 읽어도 안전하다 */
  get state() {
    return this.#state;
  }

  get seq() {
    return this.#state.seq;
  }

  // ── 생성 ────────────────────────────────────────────────

  static async create(backend, ctx, { seed, title = null, snapshotEvery = DEFAULT_SNAPSHOT_EVERY } = {}) {
    const actualSeed = seed ?? newId();
    const state = newGame(ctx, { seed: actualSeed });
    const now = Date.now();
    const meta = {
      id: newId(),
      seed: actualSeed,
      title,
      rulesetId: ctx.ruleset.id,
      moduleId: ctx.module.id,
      snapshotEvery,
      seq: 0,
      createdAt: now,
      updatedAt: now,
    };
    await backend.putSession(meta);
    await backend.putSnapshot(meta.id, 0, state);
    return new Session({ backend, ctx, meta, state });
  }

  // ── 로드 ────────────────────────────────────────────────

  /**
   * 저장된 세션을 연다.
   * toSeq를 주면 그 시점까지만 재생한다 (되감기 미리보기).
   */
  static async load(backend, ctx, sessionId, { toSeq = Infinity } = {}) {
    const meta = await backend.getSession(sessionId);
    if (!meta) throw new Error(`세션을 찾을 수 없음: ${sessionId}`);

    const snap = await backend.latestSnapshot(sessionId, toSeq);
    let state = snap ? snap.state : newGame(ctx, { seed: meta.seed });
    const from = (snap?.seq ?? 0) + 1;

    const rows = await backend.getEvents(sessionId, from, toSeq);
    for (const row of rows) {
      state = applyAction(state, row.resolution, ctx).state;
    }

    return { session: new Session({ backend, ctx, meta, state }), replayed: rows.length };
  }

  static async list(backend) {
    return backend.listSessions();
  }

  // ── 진행 ────────────────────────────────────────────────

  /**
   * 한 턴 진행하고 저장한다.
   * 거부된 행동도 기록한다 — LLM이 무엇을 시도했는지가 디버깅에 필요하다.
   */
  async dispatch(resolution) {
    const { state, event } = applyAction(this.#state, resolution, this.#ctx);
    this.#state = state;

    await this.#backend.appendEvent(this.id, event.seq, {
      resolution,
      event,
      at: Date.now(),
    });

    const every = this.meta.snapshotEvery ?? DEFAULT_SNAPSHOT_EVERY;
    if (every > 0 && event.seq % every === 0) {
      await this.#backend.putSnapshot(this.id, event.seq, state);
    }

    this.meta = { ...this.meta, seq: event.seq, updatedAt: Date.now() };
    await this.#backend.putSession(this.meta);

    return event;
  }

  // ── 이력과 되감기 ───────────────────────────────────────

  /** 저장된 이벤트 이력 (UI가 과거 로그를 그릴 때) */
  async history({ fromSeq = 1, toSeq = Infinity } = {}) {
    const rows = await this.#backend.getEvents(this.id, fromSeq, toSeq);
    return rows.map((r) => r.event);
  }

  /**
   * toSeq 시점으로 되돌린다.
   * 이후의 이벤트와 스냅샷은 버린다 — 되감기 후 다른 선택을 하면
   * 원래의 미래는 더 이상 이 세션의 것이 아니다.
   */
  async rewind(toSeq) {
    if (toSeq > this.seq) throw new Error(`아직 도달하지 않은 시점: ${toSeq}`);
    const { session } = await Session.load(this.#backend, this.#ctx, this.id, { toSeq });
    await this.#backend.dropEventsAfter(this.id, toSeq);
    this.#state = session.state;
    this.meta = { ...this.meta, seq: toSeq, updatedAt: Date.now() };
    await this.#backend.putSession(this.meta);
    return this.#state;
  }

  // ── 내보내기 / 가져오기 ─────────────────────────────────

  /**
   * 세이브 파일. 시드와 resolution 배열만 담는다 — 200턴에 12 KB 남짓이다.
   * 상태를 넣지 않는 이유는 파일이 커져서가 아니라, 스냅샷은 엔진 버전에
   * 묶여 있어서 다른 버전으로 가져가면 오히려 해가 되기 때문이다.
   */
  async export() {
    const rows = await this.#backend.getEvents(this.id, 1, Infinity);
    return {
      format: 'trpg-sp/save@1',
      seed: this.meta.seed,
      rulesetId: this.meta.rulesetId,
      moduleId: this.meta.moduleId,
      title: this.meta.title,
      seq: this.meta.seq,
      resolutions: rows.map((r) => r.resolution),
      exportedAt: Date.now(),
    };
  }

  static async import(backend, ctx, save, { title = null } = {}) {
    if (save.format !== 'trpg-sp/save@1') throw new Error(`알 수 없는 세이브 형식: ${save.format}`);
    if (save.rulesetId !== ctx.ruleset.id) {
      throw new Error(`룰셋 불일치: 세이브 ${save.rulesetId} / 현재 ${ctx.ruleset.id}`);
    }
    const session = await Session.create(backend, ctx, {
      seed: save.seed,
      title: title ?? save.title,
    });
    for (const r of save.resolutions) await session.dispatch(r);
    return session;
  }

  async delete() {
    await this.#backend.deleteSession(this.id);
  }
}