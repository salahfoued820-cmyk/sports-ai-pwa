const cache = new Map();
const CACHE_TTL_MS = 60 * 1000;

function computeMatchMinute(ev) {
  if (ev.status?.type !== "inprogress") return null;

  const directMin = ev.time?.played ?? ev.minute ?? null;
  if (typeof directMin === "number" && Number.isFinite(directMin) && directMin >= 0) {
    return Math.min(120, Math.floor(directMin));
  }

  const periodStart = ev.time?.currentPeriodStartTimestamp;
  if (!periodStart || typeof periodStart !== "number") return null;

  const elapsedMinutes = Math.floor((Date.now() / 1000 - periodStart) / 60);
  if (elapsedMinutes < 0) return null;

  const desc = String(ev.status?.description || "").toLowerCase();
  const isSecondHalf = desc.includes("2nd") || desc.includes("second");
  const baseMinute = isSecondHalf ? 45 : 0;

  return Math.min(120, baseMinute + elapsedMinutes);
}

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
      minute: computeMatchMinute(ev),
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

function extractEventsArray(rawData) {
  if (!rawData || typeof rawData !== "object") return [];
  if (Array.isArray(rawData.events)) return rawData.events;
  if (Array.isArray(rawData.results)) return rawData.results;
  if (Array.isArray(rawData.data)) return rawData.data;
  return [];
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");

  try {
    const apiKey = process.env.RAPIDAPI_KEY;
    const apiHost = process.env.RAPIDAPI_HOST || "sportapi7.p.rapidapi.com";

    if (!apiKey) {
      return res.status(500).json({
        error: "يرجى ضبط RAPIDAPI_KEY في متغيرات البيئة"
      });
    }

    const params = req.query || {};
    const date = params.date || new Date().toISOString().slice(0, 10);
    const countryFilter = (params.country || "").trim().toUpperCase();
    const cacheKey = `${date}__${countryFilter || "ALL"}`;

    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return res.status(200).json({
        source: "cache",
        date,
        events: cached.data
      });
    }

    const allRawEvents = [];
    const maxPages = 3;

    for (let page = 1; page <= maxPages; page++) {
      const endpointPath = `/api/v1/sport/football/${encodeURIComponent(
        date
      )}/events/${page}`;
      const url = `https://${apiHost}${endpointPath}`;

      const response = await fetch(url, {
        method: "GET",
        headers: {
          "X-RapidAPI-Key": apiKey,
          "X-RapidAPI-Host": apiHost
        }
      });

      if (!response.ok) {
        if (page === 1) {
          const errorText = await response.text();
          return res.status(response.status).json({
            error: "فشل جلب البيانات من المزود",
            requestedUrl: url,
            providerStatus: response.status,
            details: errorText.slice(0, 400)
          });
        }
        break;
      }

      const rawData = await response.json();
      const pageEvents = extractEventsArray(rawData);

      if (pageEvents.length === 0) {
        break;
      }

      allRawEvents.push(...pageEvents);

      if (rawData.hasNextPage === false) {
        break;
      }
    }

    const filteredRaw = countryFilter
      ? allRawEvents.filter((ev) => {
          const alpha2 = (ev.tournament?.category?.alpha2 || "").toUpperCase();
          const catName = (ev.tournament?.category?.name || "").toUpperCase();
          return alpha2 === countryFilter || catName === countryFilter;
        })
      : allRawEvents;

    const normalized = normalizeAllEvents(filteredRaw);

    cache.set(cacheKey, {
      timestamp: Date.now(),
      data: normalized
    });

    return res.status(200).json({
      source: "api",
      date,
      count: normalized.length,
      events: normalized
    });
  } catch (err) {
    return res.status(500).json({
      error: "حدث خطأ غير متوقع في الخادم",
      message: err.message
    });
  }
};
