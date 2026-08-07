/**
 * Google AI Studio (Gemini) 클라이언트.
 *
 * 인터페이스는 하나뿐이다:
 *   generateJson({ system, user, schema }) → 파싱된 객체
 *
 * 이 인터페이스만 맞추면 어떤 제공자로도 갈아끼울 수 있고,
 * 테스트에서는 목(mock)으로 대체한다.
 *
 * API 키는 절대 코드나 저장소에 두지 않는다.
 * 사용자가 UI에서 입력한 값을 IndexedDB에서 꺼내 주입할 것.
 */

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_MODEL = 'gemini-3.5-flash';

export function createGeminiClient({
  apiKey,
  model = DEFAULT_MODEL,
  temperature = 0.2,
  timeoutMs = 30000,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!apiKey) throw new Error('API 키가 없다');

  return {
    kind: 'gemini',
    model,

    async generateJson({ system, user, schema, temperature: t = temperature }) {
      const body = {
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: {
          temperature: t,
          responseMimeType: 'application/json',
          ...(schema ? { responseSchema: schema } : {}),
        },
      };
      if (system) body.systemInstruction = { parts: [{ text: system }] };

      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);

      let res;
      try {
        res = await fetchImpl(`${ENDPOINT}/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify(body),
          signal: ac.signal,
        });
      } catch (e) {
        clearTimeout(timer);
        throw new Error(e.name === 'AbortError' ? `응답 시간 초과 (${timeoutMs}ms)` : `요청 실패: ${e.message}`);
      }
      clearTimeout(timer);

      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`API 오류 ${res.status}: ${detail.slice(0, 300)}`);
      }

      const data = await res.json();
      const cand = data.candidates?.[0];
      if (!cand) {
        const reason = data.promptFeedback?.blockReason;
        throw new Error(reason ? `응답이 차단됨: ${reason}` : '응답이 비어 있다');
      }
      if (cand.finishReason && !['STOP', 'MAX_TOKENS'].includes(cand.finishReason)) {
        throw new Error(`비정상 종료: ${cand.finishReason}`);
      }

      const text = (cand.content?.parts ?? []).map((p) => p.text ?? '').join('');
      if (!text.trim()) throw new Error('본문이 비어 있다');

      return parseJsonLoose(text);
    },
  };
}

/** responseMimeType이 걸려 있어도 가끔 코드펜스가 붙어 온다 */
export function parseJsonLoose(text) {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error(`JSON 파싱 실패: ${cleaned.slice(0, 120)}`);
  }
}