const cache = new Map();
const CACHE_TTL_MS = 60 * 1000;

function normalizeAllEvents(events = []) {
  return events.map((ev) => {
    const ut = ev.tournament?.uniqueTournament || {};
    const cat = ev.tournament?.category || {};
    const home = ev.homeTeam || {};
    const away = ev.awayTeam || {};

    return {
      id: ev.id,
      leagueId: ut.id ?? ev.tournament?.id ?? null,
      leagueName:
        ut.fieldTranslations?.nameTranslation?.ar ||
        ut.name ||
        ev.tournament?.name ||
        "بطولة",
      countryName:
        cat.fieldTranslations?.nameTranslation?.ar ||
        cat.name ||
        "",
      roundName:
        ev.roundInfo?.name ||
        (ev.roundInfo?.round ? `الجولة ${ev.roundInfo.round}` : ""),
      statusType: ev.status?.type || "unknown",
      statusDesc: ev.status?.description || "",
      startTimestamp: ev.startTimestamp || null,
      home: {
        id: home.id,
        name:
          home.fieldTranslations?.nameTranslation?.ar ||
          home.name ||
          "الفريق الأول",
        score: ev.homeScore?.current ?? ev.homeScore?.display ?? null
      },
      away: {
        id: away.id,
        name:
          away.fieldTranslations?.nameTranslation?.ar ||
          away.name ||
          "الفريق الثاني",
        score: ev.awayScore?.current ?? ev.awayScore?.display ?? null
      },
      hasXg: Boolean(ev.hasXg)
    };
  });
}

exports.handler = async function (event) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*"
  };

  try {
    const apiKey = process.env.RAPIDAPI_KEY;
    const apiHost = process.env.RAPIDAPI_HOST;

    if (!apiKey || !apiHost) {
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({
          error: "يرجى ضبط RAPIDAPI_KEY و RAPIDAPI_HOST في متغيرات البيئة"
        })
      };
    }

    const params = event.queryStringParameters || {};
    const date = params.date || new Date().toISOString().slice(0, 10);
    const country = (params.country || "").trim();
    const cacheKey = `${date}__${country}`;

    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          source: "cache",
          date,
          events: cached.data
        })
      };
    }

    const endpointPath = country
      ? `/api/v1/sport/football/${encodeURIComponent(country)}/${encodeURIComponent(date)}`
      : `/api/v1/sport/football/scheduled-events/${encodeURIComponent(date)}`;

    const url = `https://${apiHost}${endpointPath}`;

    const response = await fetch(url, {
      method: "GET",
      headers: {
        "X-RapidAPI-Key": apiKey,
        "X-RapidAPI-Host": apiHost
      }
    });

    if (!response.ok) {
      const errorText = await response.text();
      return {
        statusCode: response.status,
        headers,
        body: JSON.stringify({
          error: "فشل جلب البيانات من المزود",
          details: errorText.slice(0, 300)
        })
      };
    }

    const rawData = await response.json();
    const rawEvents = Array.isArray(rawData.events)
      ? rawData.events
      : Array.isArray(rawData.results)
      ? rawData.results
      : [];

    const normalized = normalizeAllEvents(rawEvents);

    cache.set(cacheKey, {
      timestamp: Date.now(),
      data: normalized
    });

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        source: "api",
        date,
        count: normalized.length,
        events: normalized
      })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: "حدث خطأ غير متوقع في الخادم",
        message: err.message
      })
    };
  }
};
