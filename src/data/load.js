/**
 * 시드 데이터 로더.
 *
 * 브라우저에서 fetch로 data/*.json을 읽는다.
 * file:// 로 열면 CORS 때문에 실패하므로 반드시 로컬 정적 서버로 열어야 한다.
 * (VSCode의 Live Server 확장이면 충분하다)
 *
 * baseUrl은 이 파일(src/data/load.js) 기준 상대 경로다.
 * 프로젝트 루트의 data/ 로 가려면 두 단계를 올라가야 한다.
 */

const FILES = {
  ruleset: 'ruleset.json',
  module: 'module.json',
  characters: 'characters.json',
  bestiary: 'bestiary.json',
};

export async function loadSeeds(baseUrl = '../../data/') {
  const entries = await Promise.all(
    Object.entries(FILES).map(async ([key, file]) => {
      const url = new URL(baseUrl + file, import.meta.url);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${file} 로드 실패 (${res.status}). 정적 서버로 열었는지 확인할 것`);
      return [key, await res.json()];
    })
  );
  return Object.fromEntries(entries);
}