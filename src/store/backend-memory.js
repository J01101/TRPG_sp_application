/**
 * 인메모리 백엔드.
 *
 * IndexedDB와 정확히 같은 인터페이스를 구현한다.
 * Node에서 store 로직을 테스트하기 위한 것이고, 브라우저에서도
 * "저장하지 않는 세션"을 원할 때 그대로 쓸 수 있다.
 *
 * 백엔드 인터페이스 (backend-idb.js와 동일):
 *   putSession(rec)              세션 메타 저장/갱신
 *   getSession(id)               → rec | null
 *   listSessions()               → rec[]  (updatedAt 내림차순)
 *   deleteSession(id)            세션과 그에 속한 이벤트·스냅샷 전부 제거
 *   appendEvent(id, seq, rec)    이벤트 추가 (덮어쓰지 않는다)
 *   getEvents(id, fromSeq, toSeq)→ rec[]  (seq 오름차순, 경계 포함)
 *   putSnapshot(id, seq, state)  스냅샷 저장
 *   latestSnapshot(id, maxSeq)   → { seq, state } | null  (seq <= maxSeq 중 최대)
 */

const key = (id, seq) => `${id}:${String(seq).padStart(9, '0')}`;

export function createMemoryBackend() {
  const sessions = new Map();
  const events = new Map();
  const snapshots = new Map();

  return {
    kind: 'memory',

    async putSession(rec) {
      sessions.set(rec.id, structuredClone(rec));
    },

    async getSession(id) {
      const r = sessions.get(id);
      return r ? structuredClone(r) : null;
    },

    async listSessions() {
      return [...sessions.values()]
        .map((r) => structuredClone(r))
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    },

    async deleteSession(id) {
      sessions.delete(id);
      for (const k of [...events.keys()]) if (k.startsWith(`${id}:`)) events.delete(k);
      for (const k of [...snapshots.keys()]) if (k.startsWith(`${id}:`)) snapshots.delete(k);
    },

    async appendEvent(id, seq, rec) {
      const k = key(id, seq);
      if (events.has(k)) throw new Error(`이미 존재하는 이벤트: ${k}`);
      events.set(k, structuredClone(rec));
    },

    async getEvents(id, fromSeq = 1, toSeq = Infinity) {
      const out = [];
      for (const [k, v] of events) {
        if (!k.startsWith(`${id}:`)) continue;
        const seq = Number(k.slice(id.length + 1));
        if (seq >= fromSeq && seq <= toSeq) out.push({ seq, ...structuredClone(v) });
      }
      return out.sort((a, b) => a.seq - b.seq);
    },

    async putSnapshot(id, seq, state) {
      snapshots.set(key(id, seq), structuredClone(state));
    },

    async latestSnapshot(id, maxSeq = Infinity) {
      let best = null;
      for (const [k, v] of snapshots) {
        if (!k.startsWith(`${id}:`)) continue;
        const seq = Number(k.slice(id.length + 1));
        if (seq <= maxSeq && (!best || seq > best.seq)) best = { seq, state: v };
      }
      return best ? { seq: best.seq, state: structuredClone(best.state) } : null;
    },

    async dropEventsAfter(id, seq) {
      for (const k of [...events.keys()]) {
        if (!k.startsWith(`${id}:`)) continue;
        if (Number(k.slice(id.length + 1)) > seq) events.delete(k);
      }
      for (const k of [...snapshots.keys()]) {
        if (!k.startsWith(`${id}:`)) continue;
        if (Number(k.slice(id.length + 1)) > seq) snapshots.delete(k);
      }
    },
  };
}