/**
 * IndexedDB 백엔드. backend-memory.js와 같은 인터페이스를 구현한다.
 *
 * 오브젝트 스토어 셋:
 *   sessions   keyPath: 'id'                    세션 메타 (시드, 룰셋, 진행도)
 *   events     keyPath: ['sessionId', 'seq']    append-only. 절대 덮어쓰지 않는다
 *   snapshots  keyPath: ['sessionId', 'seq']    N턴마다 찍는 상태 전체
 *
 * 복합 키를 배열로 쓰기 때문에 IDBKeyRange.bound로 구간 조회가 그대로 된다.
 */

const DB_NAME = 'trpg-sp';
const DB_VERSION = 1;

export function createIdbBackend({ dbName = DB_NAME } = {}) {
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('sessions')) {
          db.createObjectStore('sessions', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('events')) {
          db.createObjectStore('events', { keyPath: ['sessionId', 'seq'] });
        }
        if (!db.objectStoreNames.contains('snapshots')) {
          db.createObjectStore('snapshots', { keyPath: ['sessionId', 'seq'] });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function tx(db, names, mode) {
    const t = db.transaction(names, mode);
    const done = new Promise((resolve, reject) => {
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error ?? new Error('트랜잭션 중단'));
    });
    return { t, done };
  }

  const wrap = (req) =>
    new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

  /**
   * 트랜잭션 하나를 열고 fn을 실행한다.
   *
   * 주의: IndexedDB 트랜잭션은 마이크로태스크 큐가 비면 자동으로 커밋된다.
   * 그래서 fn 안에서 요청과 요청 사이에 await를 끼우면 트랜잭션이 죽는다.
   * 여러 요청을 보낼 때는 await 없이 전부 발사한 뒤 트랜잭션 완료만 기다린다.
   */
  async function run(names, mode, fn) {
    const db = await open();
    const { t, done } = tx(db, names, mode);
    const result = fn(t);
    await done;
    return result;
  }

  const range = (id, from, to) =>
    IDBKeyRange.bound([id, from], [id, to === Infinity ? Number.MAX_SAFE_INTEGER : to]);

  return {
    kind: 'idb',

    async putSession(rec) {
      return run(['sessions'], 'readwrite', (t) => wrap(t.objectStore('sessions').put(rec)));
    },

    async getSession(id) {
      return (await run(['sessions'], 'readonly', (t) => wrap(t.objectStore('sessions').get(id)))) ?? null;
    },

    async listSessions() {
      const all = await run(['sessions'], 'readonly', (t) => wrap(t.objectStore('sessions').getAll()));
      return all.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    },

    async deleteSession(id) {
      return run(['sessions', 'events', 'snapshots'], 'readwrite', (t) => {
        t.objectStore('sessions').delete(id);
        t.objectStore('events').delete(range(id, 0, Infinity));
        t.objectStore('snapshots').delete(range(id, 0, Infinity));
      });
    },

    async appendEvent(id, seq, rec) {
      // add()는 키가 이미 있으면 실패한다. append-only 보장을 DB가 해준다.
      return run(['events'], 'readwrite', (t) =>
        wrap(t.objectStore('events').add({ ...rec, sessionId: id, seq }))
      );
    },

    async getEvents(id, fromSeq = 1, toSeq = Infinity) {
      const rows = await run(['events'], 'readonly', (t) =>
        wrap(t.objectStore('events').getAll(range(id, fromSeq, toSeq)))
      );
      return rows.sort((a, b) => a.seq - b.seq);
    },

    async putSnapshot(id, seq, state) {
      return run(['snapshots'], 'readwrite', (t) =>
        wrap(t.objectStore('snapshots').put({ sessionId: id, seq, state }))
      );
    },

    async latestSnapshot(id, maxSeq = Infinity) {
      const cursor = await run(['snapshots'], 'readonly', (t) =>
        new Promise((resolve, reject) => {
          const req = t.objectStore('snapshots').openCursor(range(id, 0, maxSeq), 'prev');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        })
      );
      return cursor ? { seq: cursor.value.seq, state: cursor.value.state } : null;
    },

    async dropEventsAfter(id, seq) {
      return run(['events', 'snapshots'], 'readwrite', (t) => {
        t.objectStore('events').delete(range(id, seq + 1, Infinity));
        t.objectStore('snapshots').delete(range(id, seq + 1, Infinity));
      });
    },
  };
}