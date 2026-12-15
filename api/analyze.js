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

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function buildFallbackAnalysis(match) {
  const homeScore = Number(match?.home?.score ?? 0);
  const awayScore = Number(match?.away?.score ?? 0);
  const totalGoals = homeScore + awayScore;
  const statusDesc = String(match?.statusDesc || "").toLowerCase();
  const isSecondHalf = statusDesc.includes("2nd") || statusDesc.includes("second");

  let homeWin = 40;
  let draw = 28;
  let awayWin = 32;

  if (match?.statusType === "inprogress") {
    const diff = homeScore - awayScore;
    if (diff > 0) {
      homeWin = clamp(62 + diff * 10 + (isSecondHalf ? 8 : 0), 55, 92);
      awayWin = clamp(18 - diff * 5 - (isSecondHalf ? 5 : 0), 4, 28);
      draw = Math.max(4, 100 - homeWin - awayWin);
    } else if (diff < 0) {
      const absDiff = Math.abs(diff);
      awayWin = clamp(62 + absDiff * 10 + (isSecondHalf ? 8 : 0), 55, 92);
      homeWin = clamp(18 - absDiff * 5 - (isSecondHalf ? 5 : 0), 4, 28);
      draw = Math.max(4, 100 - homeWin - awayWin);
    } else {
      draw = isSecondHalf ? 38 : 31;
      homeWin = clamp(33 - (isSecondHalf ? 3 : 0), 22, 42);
      awayWin = Math.max(15, 100 - homeWin - draw);
    }
  } else {
    const hStr = strengthScore(match?.home?.name);
    const aStr = strengthScore(match?.away?.name);
    if (aStr > hStr) {
      homeWin = 21;
      draw = 23;
      awayWin = 56;
    } else if (hStr > aStr) {
      homeWin = 56;
      draw = 24;
      awayWin = 20;
    }
  }

  let over25 = 52;
  if (totalGoals >= 3) {
    over25 = 88;
  } else if (match?.statusType === "inprogress") {
    const base = 36 + totalGoals * 21 + (isSecondHalf ? 6 : -4);
    over25 = clamp(base, 25, 84);
  } else {
    over25 = 51;
  }

  let bttsYes = 50;
  if (homeScore > 0 && awayScore > 0) {
    bttsYes = 86;
  } else if (match?.statusType === "inprogress") {
    if (totalGoals === 0) {
      bttsYes = isSecondHalf ? 36 : 47;
    } else {
      bttsYes = isSecondHalf ? 41 : 53;
    }
  } else {
    bttsYes = 50;
  }

  return {
    disclaimer:
      "قراءة إحصائية تقديرية مبنية على المعطيات والنتيجة الحالية وليست توقعاً مضموناً.",
    probabilities: {
      homeWin,
      draw,
      awayWin,
      over25,
      bttsYes
    },
    summary: `قراءة تقديرية لمواجهة ${match?.home?.name || "الفريق الأول"} ضد ${
      match?.away?.name || "الفريق الثاني"
    } (${homeScore}:${awayScore}) في بطولة ${match?.leagueName || "البطولة"} حسب حالة اللقاء الحالية.`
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

    const cacheKey = `${match.id}_${match.home?.score ?? ""}_${match.away?.score ?? ""}_${match.statusType}_${match.statusDesc || ""}`;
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
أنت محلل رياضي إحصائي. حلل المباراة التالية بناءً على اسم الفريقين ومستواهما والبطولة والنتيجة الحالية وحالة الشوط.
أعطِ نسباً تقريبية منطقية ومجموعها 100 لـ (homeWin, draw, awayWin) ونسبتين تقريبيتين لـ (over25, bttsYes) وشرحاً قصيراً بالعربية (سطران كحد أقصى).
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
    const fallback = buildFallbackAnalysis(match);

    const finalAnalysis = {
      disclaimer:
        "تقدير تقريبي مبني على الذكاء الاصطناعي والبيانات المتاحة لأغراض التحليل فقط وليس ضماناً.",
      probabilities: {
        homeWin: Number(parsed.homeWin ?? fallback.probabilities.homeWin),
        draw: Number(parsed.draw ?? fallback.probabilities.draw),
        awayWin: Number(parsed.awayWin ?? fallback.probabilities.awayWin),
        over25: Number(parsed.over25 ?? fallback.probabilities.over25),
        bttsYes: Number(parsed.bttsYes ?? fallback.probabilities.bttsYes)
      },
      summary: parsed.summary || fallback.summary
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
