const analysisCache = new Map();
const ANALYSIS_TTL_MS = 30 * 60 * 1000;

function buildFallbackAnalysis(match) {
  const homeScore = Number(match?.home?.score ?? 0);
  const awayScore = Number(match?.away?.score ?? 0);
  const totalGoals = homeScore + awayScore;

  let homeWin = 42;
  let draw = 28;
  let awayWin = 30;

  if (match?.statusType === "inprogress") {
    if (homeScore > awayScore) {
      homeWin = 62;
      draw = 22;
      awayWin = 16;
    } else if (awayScore > homeScore) {
      homeWin = 18;
      draw = 22;
      awayWin = 60;
    } else {
      homeWin = 36;
      draw = 34;
      awayWin = 30;
    }
  }

  const over25 =
    match?.statusType === "inprogress"
      ? Math.min(88, Math.max(35, totalGoals * 22 + 25))
      : 54;

  const btts =
    homeScore > 0 && awayScore > 0
      ? 78
      : match?.statusType === "inprogress"
      ? 56
      : 52;

  return {
    disclaimer:
      "قراءة إحصائية تقريبية مبنية على المعطيات المتاحة وليست توقعاً مضموناً.",
    probabilities: {
      homeWin,
      draw,
      awayWin,
      over25,
      bttsYes: btts
    },
    summary: `قراءة تقديرية لمواجهة ${match?.home?.name || "الفريق الأول"} ضد ${
      match?.away?.name || "الفريق الثاني"
    } في بطولة ${match?.leagueName || "البطولة"} بناءً على حالة اللقاء والمعطيات الحالية.`
  };
}

exports.handler = async function (event) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*"
  };

  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method Not Allowed" })
    };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const match = body.match;

    if (!match || !match.id) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "بيانات المباراة مطلوبة" })
      };
    }

    const cacheKey = `${match.id}_${match.home?.score ?? ""}_${match.away?.score ?? ""}_${match.statusType}`;
    const cached = analysisCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < ANALYSIS_TTL_MS) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ source: "cache", analysis: cached.data })
      };
    }

    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      const fallback = buildFallbackAnalysis(match);
      analysisCache.set(cacheKey, { timestamp: Date.now(), data: fallback });
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ source: "statistical-baseline", analysis: fallback })
      };
    }

    const prompt = `
أنت محلل رياضي إحصائي. بناءً على بيانات المباراة التالية فقط، أعطِ نسباً تقريبية منطقية ومجموعها 100 لـ (homeWin, draw, awayWin) ونسبتين تقريبيتين لـ (over25, bttsYes) وشرحاً قصيراً بالعربية (سطران كحد أقصى).
أجب بصيغة JSON فقط بدون أي نص إضافي:
{
  "homeWin": number,
  "draw": number,
  "awayWin": number,
  "over25": number,
  "bttsYes": number,
  "summary": "string"
}
بيانات المباراة: ${JSON.stringify(match)}
`;

    const aiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
        geminiKey
      )}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: "application/json"
          }
        })
      }
    );

    if (!aiRes.ok) {
      const fallback = buildFallbackAnalysis(match);
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ source: "fallback-after-error", analysis: fallback })
      };
    }

    const aiJson = await aiRes.json();
    const rawText =
      aiJson?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const parsed = JSON.parse(rawText);

    const finalAnalysis = {
      disclaimer:
        "تقدير تقريبي مبني على الذكاء الاصطناعي والبيانات المتاحة لأغراض التحليل فقط وليس ضماناً.",
      probabilities: {
        homeWin: Number(parsed.homeWin ?? 40),
        draw: Number(parsed.draw ?? 30),
        awayWin: Number(parsed.awayWin ?? 30),
        over25: Number(parsed.over25 ?? 55),
        bttsYes: Number(parsed.bttsYes ?? 52)
      },
      summary:
        parsed.summary ||
        buildFallbackAnalysis(match).summary
    };

    analysisCache.set(cacheKey, { timestamp: Date.now(), data: finalAnalysis });

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ source: "gemini", analysis: finalAnalysis })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: "تعذر توليد التحليل",
        message: err.message
      })
    };
  }
};
