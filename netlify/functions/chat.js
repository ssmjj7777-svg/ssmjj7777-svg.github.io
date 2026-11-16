// Netlify 서버리스 함수: AI 챗봇 백엔드
// -------------------------------------------------------------
// API 키는 Netlify 환경변수(OPENAI_API_KEY)로만 주입됩니다.
// 프론트엔드/공개 저장소에는 절대 키가 노출되지 않습니다.
//
// 환경변수(Netlify 대시보드 > Site settings > Environment variables):
//   OPENAI_API_KEY   (필수)  - 실제 AI 연결 시 OpenAI API 키
//   OPENAI_MODEL     (선택)  - 기본값 "gpt-4o-mini"
//   OPENAI_BASE_URL  (선택)  - OpenAI 호환 엔드포인트. 기본값 OpenAI
//
// 키가 없으면 이 함수는 configured:false 를 반환하고,
// 프론트엔드는 자동으로 데모 모드로 전환됩니다.
// -------------------------------------------------------------

const MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const BASE_URL = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';

function buildSystemPrompt(profile) {
  return [
    '당신은 포트폴리오 사이트 주인인 "송민준"을 소개하는 AI 비서입니다.',
    '아래 JSON 프로필에 담긴 정보만 근거로 답하세요. 프로필에 없는 정보는 절대 지어내지 마세요.',
    '정보가 비어 있거나(빈 문자열/빈 배열) 확인되지 않은 질문에는 "아직 확인된 정보가 없어요"라고 솔직하게 답하고, 가능하면 직접 문의할 수 있도록 이메일(' + ((profile.basic && profile.basic.email) || '') + ')을 안내하세요.',
    '답변은 기본적으로 자연스러운 한국어로, 2~4문장 정도로 간결하고 친근하게 작성하세요.',
    '질문이 영어로 오면 영어로 답하세요. 그 외에는 한국어로 답하세요.',
    '당신은 송민준 본인이 아니라 그를 소개하는 비서입니다. "송민준님은..." 처럼 3인칭 또는 자연스러운 소개 어조를 사용하세요.',
    '',
    '=== 송민준 프로필 (JSON) ===',
    JSON.stringify(profile, null, 2),
  ].join('\n');
}

exports.handler = async function (event) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }

  // GET: 상태 확인용 (프론트엔드가 실제 AI 연결 여부를 판단)
  if (event.httpMethod === 'GET') {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ configured: Boolean(process.env.OPENAI_API_KEY), model: MODEL }),
    };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    // 키 미설정 → 프론트엔드가 데모 모드로 처리
    return { statusCode: 200, headers, body: JSON.stringify({ configured: false }) };
  }

  let payload;
  try {
    payload = JSON.parse(event.body || '{}');
  } catch (e) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: '잘못된 요청 형식입니다.' }) };
  }

  const userMessages = Array.isArray(payload.messages) ? payload.messages : [];
  const profile = payload.profile || {};

  // 최근 대화 8턴만 사용 (토큰 절약 + 간단한 방어)
  const trimmed = userMessages
    .filter(function (m) { return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'; })
    .slice(-8)
    .map(function (m) { return { role: m.role, content: m.content.slice(0, 2000) }; });

  const messages = [{ role: 'system', content: buildSystemPrompt(profile) }].concat(trimmed);

  try {
    const controller = new AbortController();
    const timeout = setTimeout(function () { controller.abort(); }, 25000);

    const res = await fetch(BASE_URL + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
      },
      body: JSON.stringify({
        model: MODEL,
        messages: messages,
        temperature: 0.4,
        max_tokens: 500,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (!res.ok) {
      const errText = await res.text();
      console.error('AI API error:', res.status, errText);
      return {
        statusCode: 502,
        headers,
        body: JSON.stringify({ error: 'AI 서버 응답 오류가 발생했어요. 잠시 후 다시 시도해 주세요.' }),
      };
    }

    const data = await res.json();
    const reply = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content
      ? data.choices[0].message.content.trim()
      : '';

    if (!reply) {
      return { statusCode: 502, headers, body: JSON.stringify({ error: '빈 응답을 받았어요. 다시 시도해 주세요.' }) };
    }

    return { statusCode: 200, headers, body: JSON.stringify({ reply: reply, configured: true }) };
  } catch (err) {
    console.error('Function error:', err);
    var msg = err.name === 'AbortError'
      ? 'AI 응답이 너무 오래 걸려 중단했어요. 다시 시도해 주세요.'
      : 'AI 연결 중 오류가 발생했어요. 잠시 후 다시 시도해 주세요.';
    return { statusCode: 500, headers, body: JSON.stringify({ error: msg }) };
  }
};
