const analysisCache = new Map();
const ANALYSIS_TTL_MS = 30 * 60 * 1000;

const BIG_CLUBS = [
  "برشلونة", "barcelona", "ريال مدريد", "real madrid", "أتلتيكو مدريد", "atletico",
  "مانشستر سيتي", "manchester city", "ليفربول", "liverpool", "أرسنال", "arsenal",
  "تشيلسي", "chelsea", "مانشستر يونايتد", "manchester united", "توتنهام", "tottenham",
  "بايرن ميونخ", "bayern", "دورتموند", "dortmund", "إنتر", "inter", "ميلان", "milan",
  "يوفنتوس", "juventus", "نابولي", "napoli", "باريس سان جيرمان", "psg", "paris",
  "إشبيلية", "sevilla", "فياريال", "villarreal", "أتلتيك بيلباو", "athletic"
];

function strengthScore(name = "") {
  const lower = String(name).toLowerCase();
  return BIG_CLUBS.some((club) => lower.includes(club.toLowerCase())) ? 1 : 0;
}

function buildFallbackAnalysis(match) {
  const homeScore = Number(match?.home?.score ?? 0);
  const awayScore = Number(match?.away?.score ?? 0);
  const totalGoals = homeScore + awayScore;

  let homeWin = 40;
  let draw = 28;
  let awayWin = 32;

  if (match?.statusType === "inprogress") {
    if (homeScore > awayScore) {
      homeWin = 64;
      draw = 21;
      awayWin = 15;
    } else if (awayScore > homeScore) {
      homeWin = 16;
      draw = 21;
      awayWin = 63;
    } else {
      homeWin = 36;
      draw = 34;
      awayWin = 30;
    }
  } else {
    const hStr = strengthScore(match?.home?.name);
    const aStr = strengthScore(match?.away?.name);
    if (aStr > hStr) {
      homeWin = 22;
      draw = 24;
      awayWin = 54;
    } else if (hStr > aStr) {
      homeWin = 55;
      draw = 25;
      awayWin = 20;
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

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const match = body.match;

    if (!match || !match.id) {
      return res.status(400).json({ error: "بيانات المباراة مطلوبة" });
    }

    const cacheKey = `${match.id}_${match.home?.score ?? ""}_${match.away?.score ?? ""}_${match.statusType}`;
    const cached = analysisCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < ANALYSIS_TTL_MS) {
      return res.status(200).json({ source: "cache", analysis: cached.data });
    }

    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      const fallback = buildFallbackAnalysis(match);
      analysisCache.set(cacheKey, { timestamp: Date.now(), data: fallback });
      return res.status(200).json({ source: "statistical-baseline", analysis: fallback });
    }

    const prompt = `
أنت محلل رياضي إحصائي. بناءً على بيانات المباراة التالية وقوة الفريقين والبطولة والحالة الحالية، أعطِ نسباً تقريبية منطقية ومجموعها 100 لـ (homeWin, draw, awayWin) ونسبتين تقريبيتين لـ (over25, bttsYes) وشرحاً قصيراً بالعربية (سطران كحد أقصى).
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
      return res.status(200).json({ source: "fallback-after-error", analysis: fallback });
    }

    const aiJson = await aiRes.json();
    const rawText = aiJson?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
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
      summary: parsed.summary || buildFallbackAnalysis(match).summary
    };

    analysisCache.set(cacheKey, { timestamp: Date.now(), data: finalAnalysis });

    return res.status(200).json({ source: "gemini", analysis: finalAnalysis });
  } catch (err) {
    return res.status(500).json({
      error: "تعذر توليد التحليل",
      message: err.message
    });
  }
};
