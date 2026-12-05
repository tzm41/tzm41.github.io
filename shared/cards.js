/**
 * Unified Editorial Card & Brief Bullet Renderers
 * Shared by Daily Briefing (/briefing/), Weekly Briefing (/weekly/), and Bookmarks (/bookmarks/).
 */

import { escapeHtml, safeUrl, fmtCoords } from "./utils.js";
import { renderSourceChip, renderHashedTag, renderSentimentRing, inferSentimentFromText } from "./ui.js";
import { renderCountryFlagImg } from "./entities.js";

const GENERIC_LOCAL_TAGS = new Set([
  "",
  "world",
  "local",
  "news",
  "brief",
  "bay area",
  "china",
  "san francisco",
  "silicon valley",
]);

const LOCAL_TAG_RULES = [
  {
    tag: "Weather",
    re: /\b(?:weather|storm|flood(?:ing|s)?|king tides?|tides?|rain(?:fall)?|wildfire|fire weather|earthquake|quake|heat\s?wave|drought|tsunami|snow|wind advisory|climate)\b|暴雨|洪水|台风|地震|高温|寒潮|气象|预警|降雪|潮汐/i,
  },
  {
    tag: "Sports",
    re: /\b(?:sharks|ducks|warriors|49ers|giants|athletics|earthquakes|nfl|nba|nhl|mlb|mls|olympics?|championship|playoffs?|tournament|coach|stadium|skid|win streak|roster|quarterback|goalie|soccer|basketball|baseball|hockey|tennis|marathon)\b|联赛|夺冠|决赛|球队|体育|足球|篮球|网球|奥运|马拉松/i,
  },
  {
    tag: "Transit",
    re: /\b(?:bart|caltrain|muni|vta|transit|crosswalk|pedestrian|traffic|subway|metro|high-speed rail|rail(?:way|road)?|airport|flight|airline|highway|freeway|bridge|commut(?:e|er|ing)|bike lane|bus route)\b|交通|过街|地铁|高铁|公交|出行|航线|航班|机场|高速|桥梁|无障碍|行人/i,
  },
  {
    tag: "Housing",
    re: /\b(?:housing|rent(?:al|ers)?|home\s?prices?|real estate|mortgage|eviction|homeless(?:ness)?|zoning|affordab(?:le|ility)|apartment|condo|property market|landlord|developer)\b|房地产|楼市|房价|住房|租房|房贷|保障房|拆迁|物业/i,
  },
  {
    tag: "Public Safety",
    re: /\b(?:police|crime|shooting|homicide|arrest(?:ed)?|indict(?:ed|ment)|crash|fatal(?:ity)?|collision|firefighter|emergency|investigation|lawsuit|prosecut(?:or|ion)|court ruling|safety|scam|fraud)\b|警方|案件|事故|身亡|坠毁|起火|火灾|侦办|起诉|法院|安全|诈骗|执法/i,
  },
  {
    tag: "Trade",
    re: /\b(?:tariffs?|trade war|exports?|imports?|customs|duties|sanctions|supply chain|embargo|trade deal|trade talks)\b|关税|贸易|出口|进口|海关|制裁|供应链|外贸/i,
  },
  {
    tag: "Finance",
    re: /\b(?:banks?|banking|loans?|lending|relending|buyback|ipo|stocks?|equities|bonds?|pboc|people's bank|icbc|ccb|boc|yuan|renminbi|central bank|interest rates?|credit|fintech|venture capital|funding round)\b|银行|贷款|回购|增持|股市|央行|利率|融资|债券|金融|资本市场|上市/i,
  },
  {
    tag: "Tech",
    re: /\b(?:ai|artificial intelligence|startups?|semiconductor|chips?|3d printing|additive manufacturing|robotics?|autonomous|ev\b|electric vehicle|software|cloud|data center|biotech|quantum|drone|tech)\b|科技|人工智能|芯片|半导体|增材制造|3D打印|机器人|自动驾驶|新能源车|算力|大模型|初创/i,
  },
  {
    tag: "Health",
    re: /\b(?:hospital|health(?:care)?|clinic|vaccine|outbreak|virus|flu|medical|fda|drug approval|mental health|doctor|nurse|patient)\b|医院|医疗|健康|医保|疫苗|疫情|医药|临床/i,
  },
  {
    tag: "Education",
    re: /\b(?:school|university|college|stanford|berkeley|students?|teachers?|tuition|campus|district|graduation|curriculum)\b|学校|大学|高校|教育|学生|教师|高考|招生|校园/i,
  },
  {
    tag: "Culture",
    re: /\b(?:museum|concert|festival|exhibition|theater|theatre|film|cinema|restaurant|chef|michelin|art(?:s|ist)?|music|opera|heritage|tourism|travel)\b|文化|博物馆|展览|演出|电影|美食|餐饮|旅游|文旅|非遗|艺术/i,
  },
  {
    tag: "Community",
    re: /\b(?:community|thanksgiving|volunteer|charity|nonprofit|neighborhood|civic|tribute|residents?|local leaders?|shelter|food bank|park)\b|社区|公益|志愿|慈善|居民|感恩|民生|养老|助残/i,
  },
  {
    tag: "Policy",
    re: /\b(?:mayor|city council|governor|ballot|measure|ordinance|legislation|lawmakers?|regulator|regulation|ministry|tax|budget|summit|diplomacy|government)\b|政策|监管|法规|条例|政府|部委|市政|预算|税收|峰会|外交/i,
  },
];

/**
 * Resolve a specific topic tag for a Local News story (never repeating the region name
 * like "Bay Area" or "China", and refining generic "World"/"Economy" tags when a more
 * specific local topic is evident in the headline/summary).
 */
export function resolveLocalStoryTag(story, fallbackBadge = "") {
  const rawCat = String(story?.category || "").trim();
  const normCat = rawCat.toLowerCase();
  const text = `${story?.headline || ""} ${story?.summary || ""}`;

  if (rawCat && !GENERIC_LOCAL_TAGS.has(normCat)) {
    if (normCat === "economy") {
      if (LOCAL_TAG_RULES.find((r) => r.tag === "Trade").re.test(text)) return "Trade";
      if (LOCAL_TAG_RULES.find((r) => r.tag === "Finance").re.test(text)) return "Finance";
    }
    return rawCat;
  }

  for (const rule of LOCAL_TAG_RULES) {
    if (rule.re.test(text)) return rule.tag;
  }

  const fb = String(fallbackBadge || "").trim();
  if (fb && !GENERIC_LOCAL_TAGS.has(fb.toLowerCase())) return fb;
  return rawCat && normCat !== "world" ? rawCat : "Local";
}

const BRIEF_MATCH_STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "from", "this", "have", "has", "had", "were", "was", "are", "its",
  "his", "her", "their", "they", "them", "into", "over", "after", "before", "amid", "under", "while", "about",
  "more", "than", "also", "been", "being", "will", "would", "could", "should", "may", "might", "must", "can",
  "not", "but", "all", "new", "top", "two", "one", "three", "four", "five", "six", "first", "second", "last",
  "next", "year", "years", "month", "months", "week", "weeks", "day", "days", "said", "says", "told", "reported",
  "reports", "according", "including", "between", "through", "against", "during", "where", "when", "what",
  "which", "who", "how", "why", "still", "even", "just", "only", "most", "many", "some", "other", "such",
  "both", "each", "much", "very", "here", "there", "now", "then", "back", "down", "out", "off", "up", "near",
  "around", "across", "within", "world", "news", "story", "stories", "brief", "update", "global", "united",
  "states", "american", "percent", "million", "billion", "president", "former", "federal", "judge", "court",
  "house", "senate", "state", "local", "national", "officials", "leaders",
]);

function tokenizeForCardMatch(text) {
  const clean = String(text || "").replace(/\*\*|\*/g, "").toLowerCase();
  const words = clean.match(/[a-z0-9\u4e00-\u9fff]{3,}/g) || [];
  return [...new Set(words.filter((w) => !BRIEF_MATCH_STOPWORDS.has(w) && !/^\d+$/.test(w)))];
}

function stripMdMarkers(text) {
  return String(text || "").replace(/\*\*|\*/g, "").trim();
}

/**
 * Build a reusable matcher that links Morning/Afternoon Brief or Sunday Digest
 * items to the corresponding story/section card(s) on the same edition page.
 * Prefers explicit `item.card_ids` / `item.card_id` when present, and falls back
 * to IDF-weighted greedy token coverage across card headlines & summaries.
 */
export function createBriefCardMatcher(cards = []) {
  const validCards = (Array.isArray(cards) ? cards : []).filter((c) => c && c.id && (c.headline || c.title));
  const byId = new Map();
  const df = new Map();
  const indexed = validCards.map((c) => {
    const cleanHeadline = stripMdMarkers(c.headline || c.title || "");
    const entry = {
      id: String(c.id),
      headline: cleanHeadline,
      section: String(c.section || "Story"),
      h: new Set(tokenizeForCardMatch(cleanHeadline)),
      s: new Set(tokenizeForCardMatch(c.summary || "")),
    };
    byId.set(entry.id, entry);
    const union = new Set([...entry.h, ...entry.s]);
    for (const t of union) df.set(t, (df.get(t) || 0) + 1);
    return entry;
  });

  const N = indexed.length;
  const effN = Math.max(N, 25);
  const idf = (t) => Math.log(1 + effN / (1 + (df.get(t) || 0)));

  const scoreTokensAgainstCard = (tokens, entry) => {
    let score = 0;
    let headHits = 0;
    let strongHits = 0;
    const matched = [];
    for (const t of tokens) {
      const w = idf(t);
      if (entry.h.has(t)) {
        score += 3 * w;
        headHits += 1;
        if (w >= 1.4) strongHits += 1;
        matched.push(t);
      } else if (entry.s.has(t)) {
        score += 1 * w;
        if (w >= 1.8) strongHits += 0.5;
        matched.push(t);
      }
    }
    return { score, headHits, strongHits, matched };
  };

  return function matchBriefItemToCards(item, { maxLinks = 2 } = {}) {
    if (!indexed.length) return [];
    const explicitIds = [];
    if (item && typeof item === "object") {
      if (Array.isArray(item.card_ids)) explicitIds.push(...item.card_ids);
      if (typeof item.card_id === "string" && item.card_id) explicitIds.push(item.card_id);
    }
    if (explicitIds.length) {
      const resolved = [];
      const seenIds = new Set();
      for (const rawId of explicitIds) {
        const hit = byId.get(String(rawId));
        if (hit && !seenIds.has(hit.id)) {
          seenIds.add(hit.id);
          resolved.push({ id: hit.id, headline: hit.headline, section: hit.section });
        }
      }
      if (resolved.length) return resolved.slice(0, maxLinks);
    }

    const text = typeof item === "string" ? item : item?.text || "";
    let remaining = tokenizeForCardMatch(text);
    if (remaining.length < 2) return [];

    const picked = [];
    const pickedIds = new Set();
    for (let round = 0; round < maxLinks && remaining.length >= 2; round += 1) {
      let best = null;
      for (const entry of indexed) {
        if (pickedIds.has(entry.id)) continue;
        const res = scoreTokensAgainstCard(remaining, entry);
        if (res.score >= 18 && (res.headHits >= 2 || res.strongHits >= 2)) {
          if (!best || res.score > best.score) {
            best = { entry, ...res };
          }
        }
      }
      if (!best) break;
      picked.push({
        id: best.entry.id,
        headline: best.entry.headline,
        section: best.entry.section,
      });
      pickedIds.add(best.entry.id);
      const covered = new Set(best.matched);
      remaining = remaining.filter((t) => !covered.has(t));
    }
    return picked;
  };
}

const BRIEF_JUMP_ICON_SVG = `<svg class="brief-jump-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`;

function renderBriefJumpLinks(links = []) {
  if (!Array.isArray(links) || !links.length) return "";
  return links
    .map((l) => {
      const sec = l.section || "Story";
      const title = l.headline ? `Jump to: ${l.headline}` : `Jump to ${sec}`;
      return `<button type="button" class="brief-jump-link" data-jump-card-id="${escapeHtml(l.id)}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${BRIEF_JUMP_ICON_SVG}</button>`;
    })
    .join("");
}

/**
 * Render Morning/Afternoon Brief, Sunday Digest, or Week in Brief items.
 * Supports `bulletStyle: "regular"` (prose `text`) or `"bullets"` (LLM-generated `points[]`, one news item per line).
 */
export function renderBriefBullets(
  bullets = [],
  {
    highlightSummaryHtml,
    resolveCategory = () => "Brief",
    useFallbackSentiment = true,
    bulletStyle = "regular",
    getTtsButtonHtml = null,
    getTtsId = null,
    getCardLinks = null,
  } = {}
) {
  const isBulletMode = bulletStyle === "bullets";
  if (!isBulletMode) {
    return bullets
      .map((item, idx) => {
        const text = typeof item === "string" ? item : item?.text || "";
        const category =
          typeof item === "object" && item?.category ? item.category : resolveCategory(text);
        const sentiment = typeof item === "object" ? item?.sentiment : null;
        const ttsId = typeof getTtsId === "function" ? getTtsId(item, idx) : "";
        const ttsBtnHtml =
          typeof getTtsButtonHtml === "function" ? getTtsButtonHtml(item, idx, ttsId) : "";
        const jumpHtml =
          typeof getCardLinks === "function" ? renderBriefJumpLinks(getCardLinks(item, idx)) : "";
        const ttsAttr = ttsId ? ` data-tts-id="${escapeHtml(ttsId)}"` : "";
        return `
          <li${ttsAttr}>
            <span class="exec-meta">
              ${renderHashedTag(category)}
              ${renderSentimentRing(sentiment, useFallbackSentiment ? text : "")}
              ${ttsBtnHtml}
              ${jumpHtml}
            </span>
            <span class="exec-text">${highlightSummaryHtml(text)}</span>
          </li>
        `;
      })
      .join("");
  }

  // Bullets mode: render each standalone point with its own category tag, sentiment gauge, and TTS trigger
  const rows = [];
  let flatIdx = 0;
  for (const item of bullets) {
    const parentText = typeof item === "string" ? item : item?.text || "";
    const parentCategory =
      typeof item === "object" && item?.category ? item.category : resolveCategory(parentText);
    const parentSentiment = typeof item === "object" ? item?.sentiment : null;
    const rawPoints =
      typeof item === "object" && Array.isArray(item?.points) && item.points.length
        ? item.points
        : [parentText];

    for (const pt of rawPoints) {
      const isObj = pt && typeof pt === "object";
      const ptText = String(isObj ? pt.text || "" : pt || "").trim();
      if (!ptText) continue;
      const ptCategory = (isObj && pt.category) || parentCategory || resolveCategory(ptText);
      let ptSentiment = isObj && pt.sentiment ? pt.sentiment : null;
      if (!ptSentiment) {
        if (rawPoints.length === 1) {
          ptSentiment = parentSentiment;
        } else {
          const inferred = useFallbackSentiment ? inferSentimentFromText(ptText) : null;
          ptSentiment = inferred && inferred !== "neutral" ? inferred : parentSentiment;
        }
      }
      const ptItem = {
        text: ptText,
        category: ptCategory,
        sentiment: ptSentiment,
        ...(isObj && Array.isArray(pt.card_ids) ? { card_ids: pt.card_ids } : {}),
        ...(isObj && typeof pt.card_id === "string" ? { card_id: pt.card_id } : {}),
      };
      const ttsId = typeof getTtsId === "function" ? getTtsId(ptItem, flatIdx) : "";
      const ttsBtnHtml =
        typeof getTtsButtonHtml === "function" ? getTtsButtonHtml(ptItem, flatIdx, ttsId) : "";
      const jumpHtml =
        typeof getCardLinks === "function" ? renderBriefJumpLinks(getCardLinks(ptItem, flatIdx)) : "";
      const ttsAttr = ttsId ? ` data-tts-id="${escapeHtml(ttsId)}"` : "";
      rows.push(`
        <li${ttsAttr}>
          <span class="exec-meta">
            ${renderHashedTag(ptCategory)}
            ${renderSentimentRing(ptSentiment, useFallbackSentiment ? ptText : "")}
            ${ttsBtnHtml}
            ${jumpHtml}
          </span>
          <span class="exec-text">${highlightSummaryHtml(ptText)}</span>
        </li>
      `);
      flatIdx += 1;
    }
  }
  return rows.join("");
}

/**
 * Core slot-based editorial card renderer.
 * When `innerOnly: true`, returns only the inner HTML so callers like /bookmarks/
 * can update memoized <article> DOM nodes in place.
 */
export function renderCardShell({
  className = "news-card",
  cardId = "",
  innerOnly = false,
  bookmarkHtml = "",
  headerHtml = "",
  badgeLabel = "",
  sentimentHtml = "",
  metaExtraHtml = "",
  metaRightHtml = "",
  subheaderHtml = "",
  headlineHtml = "",
  summaryHtml = "",
  calloutHtml = "",
  sourcesHtml = "",
  ttsHtml = "",
  footerHtml = "",
} = {}) {
  const badgeHtml = badgeLabel ? renderHashedTag(badgeLabel) : "";
  const hasMeta = Boolean(badgeHtml || sentimentHtml || metaExtraHtml || metaRightHtml);
  const metaHtml = hasMeta
    ? `
      <div class="news-meta">
        <div class="news-card-badges">
          ${badgeHtml}
          ${sentimentHtml}
          ${metaExtraHtml}
        </div>
        ${metaRightHtml}
      </div>
    `
    : "";

  const inner = `
    ${bookmarkHtml}
    ${headerHtml}
    ${metaHtml}
    ${subheaderHtml}
    <h3>${headlineHtml}</h3>
    ${summaryHtml}
    ${calloutHtml}
    ${sourcesHtml || ttsHtml ? `<div class="source-links">${sourcesHtml}${ttsHtml}</div>` : ""}
    ${footerHtml}
  `;

  if (innerOnly) return inner;
  const idAttr = cardId ? ` data-card-id="${escapeHtml(cardId)}"` : "";
  return `<article class="${escapeHtml(className)}"${idAttr}>${inner}</article>`;
}

/**
 * Render a Daily Briefing story card (top_news, local_news, positive_news).
 */
export function renderDailyStoryCard(
  story,
  {
    section = "top_news",
    badgeLabel = "",
    formatter,
    bookmarkHtml = "",
    continued = false,
    showEditionTag = false,
    headerHtml = "",
    metaRightHtml = "",
    ttsHtml = "",
    footerHtml = "",
    innerOnly = false,
  } = {}
) {
  const isPositive = section === "positive_news";
  const defaultSent = isPositive ? "very_positive" : "neutral";
  const fallbackText = isPositive ? "" : `${story.headline || ""} ${story.summary || ""}`;
  const sentimentHtml = renderSentimentRing(story.sentiment, fallbackText, defaultSent);

  const editionBadge = showEditionTag
    ? story.is_afternoon
      ? `<span class="afternoon-pill" title="Added in Afternoon Update">Afternoon</span>`
      : `<span class="morning-pill" title="Published in Morning Briefing">Morning</span>`
    : "";
  const continuedBadge = continued
    ? `<span class="continued-pill" title="Substantially similar to a story from yesterday">From yesterday</span>`
    : "";
  const toggleBtn = continued
    ? `<button type="button" class="card-toggle-btn" aria-expanded="false">More &#9662;</button>`
    : "";

  const rightSlot =
    metaRightHtml || (toggleBtn ? `<div class="news-meta-actions">${toggleBtn}</div>` : "");
  const sourcesHtml = (story.sources || []).map(renderSourceChip).join("");
  const storyFullText = `${story.headline || ""} ${story.summary || ""} ${story.why_it_matters || ""}`.replace(/\*\*/g, "");
  const entityOpts = story.entities?.length
    ? { entities: story.entities, _fullText: storyFullText }
    : { _fullText: storyFullText };
  const calloutHtml = story.why_it_matters
    ? `<div class="why-box"><strong>Why it matters:</strong> ${formatter.highlightSummaryHtml(story.why_it_matters, entityOpts)}</div>`
    : "";

  return renderCardShell({
    className: isPositive ? "positive-card" : `news-card${continued ? " is-collapsed" : ""}`,
    cardId: story.id || "",
    innerOnly,
    bookmarkHtml,
    headerHtml,
    badgeLabel: badgeLabel || story.category || (isPositive ? "Progress" : "News"),
    sentimentHtml,
    metaExtraHtml: `${editionBadge}${continuedBadge}`,
    metaRightHtml: rightSlot,
    headlineHtml: formatter.formatEntitiesInPlain(story.headline, new Set(), false, entityOpts),
    summaryHtml: `<p class="news-summary">${formatter.highlightSummaryHtml(story.summary, entityOpts)}</p>`,
    calloutHtml,
    sourcesHtml,
    ttsHtml,
    footerHtml,
  });
}

/**
 * Render a Weekly Briefing story card (science, culture, history, long_reads).
 */
export function renderWeeklyStoryCard(
  item,
  {
    section = "science",
    badgeLabel = "",
    formatter,
    bookmarkHtml = "",
    showSubtypeTag = true,
    headerHtml = "",
    ttsHtml = "",
    footerHtml = "",
    innerOnly = false,
  } = {}
) {
  const itemFullText = `${item.headline || ""} ${item.summary || ""} ${item.takeaway || ""}`.replace(/\*\*/g, "");
  const entityOpts = item.entities?.length
    ? { entities: item.entities, _fullText: itemFullText }
    : { _fullText: itemFullText };
  const isLongRead = section === "long_reads";
  const headlineUrl = safeUrl(item.sources?.[0]?.url);
  const headlineText = formatter.formatEntitiesInPlain(item.headline, new Set(), false, entityOpts);
  const headlineHtml =
    headlineUrl !== "#"
      ? `<a href="${headlineUrl}" target="_blank" rel="noopener noreferrer">${headlineText}</a>`
      : headlineText;
  const sourcesHtml = (item.sources || []).slice(0, 3).map(renderSourceChip).join("");
  const sentimentHtml = isLongRead
    ? ""
    : renderSentimentRing(item.sentiment, `${item.headline || ""} ${item.summary || ""}`);

  let metaRightHtml = "";
  if (showSubtypeTag) {
    if (isLongRead && item.reading_time) {
      metaRightHtml = `<div class="weekly-card-top-right"><span class="reading-time-tag">${escapeHtml(item.reading_time)}</span></div>`;
    } else if (!isLongRead && item.discipline) {
      metaRightHtml = `<div class="weekly-card-top-right"><span class="discipline-tag">${escapeHtml(item.discipline)}</span></div>`;
    }
  }

  const calloutHtml =
    !isLongRead && item.takeaway
      ? `<p class="weekly-takeaway"><span class="weekly-takeaway-label">Takeaway</span>${formatter.highlightSummaryHtml(item.takeaway, entityOpts)}</p>`
      : "";

  const resolvedBadge =
    badgeLabel || (isLongRead ? item.topic || "Essay" : item.category || "Learning");

  return renderCardShell({
    className: "news-card",
    cardId: item.id || "",
    innerOnly,
    bookmarkHtml,
    headerHtml,
    badgeLabel: resolvedBadge,
    sentimentHtml,
    metaRightHtml,
    headlineHtml,
    summaryHtml: `<p class="news-summary">${formatter.highlightSummaryHtml(item.summary, entityOpts)}</p>`,
    calloutHtml,
    sourcesHtml,
    ttsHtml,
    footerHtml,
  });
}

/**
 * Render Around the World (Geology / Cuisine) discovery card.
 * Supports both Weekly map popover/mobile (`variant: "popover"`) and Bookmarks card (`variant: "card"`).
 */
/**
 * Build a maps URL that opens the coordinate in the OS default maps app when
 * supported (`maps://` on macOS desktop, Universal Link `maps.apple.com` on
 * iOS/iPadOS, `geo:` intent on Android) and falls back to Google Maps elsewhere.
 */
export function buildMapsUrl(
  lat,
  lon,
  label = "",
  ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "",
  zoom = 11,
  maxTouchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0
) {
  const latNum = Number(lat);
  const lonNum = Number(lon);
  if (!Number.isFinite(latNum) || !Number.isFinite(lonNum)) {
    return "https://www.google.com/maps";
  }
  const latStr = latNum.toFixed(5).replace(/\.?0+$/, "");
  const lonStr = lonNum.toFixed(5).replace(/\.?0+$/, "");
  const cleanLabel = String(label || "").trim();
  const z = Number.isFinite(Number(zoom)) ? Math.max(2, Math.min(22, Math.round(Number(zoom)))) : 11;

  if (/Android/i.test(ua)) {
    const q = cleanLabel
      ? `${latStr},${lonStr}(${encodeURIComponent(cleanLabel)})`
      : `${latStr},${lonStr}`;
    return `geo:${latStr},${lonStr}?z=${z}&q=${q}`;
  }
  const isIos = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  if (isIos) {
    return `https://maps.apple.com/?ll=${latStr},${lonStr}&z=${z}`;
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    const q = encodeURIComponent(cleanLabel || `${latStr},${lonStr}`);
    return `maps://?ll=${latStr},${lonStr}&q=${q}&z=${z}`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${latStr},${lonStr}`;
}

export function renderAroundTheWorldCard(
  item,
  {
    variant = "card",
    formatter,
    bookmarkHtml = "",
    showClose = true,
    headerHtml = "",
    ttsHtml = "",
    footerHtml = "",
    innerOnly = true,
    imageAspect = null,
  } = {}
) {
  const kind = item.kind === "cuisine" ? "cuisine" : item.kind === "art" ? "art" : "geology";
  const kindLabel = kind === "cuisine" ? "Cuisine" : kind === "art" ? "Art" : "Geology";
  const flagHtml = item.country_code ? renderCountryFlagImg(item.country_code.toLowerCase()) : "";
  const coords = fmtCoords(Number(item.lat ?? 0), Number(item.lon ?? 0));
  const wikiTitle = item.wiki_title || item.place || "";
  const wikiUrl = wikiTitle
    ? `https://en.wikipedia.org/wiki/${encodeURIComponent(String(wikiTitle).replace(/ /g, "_"))}`
    : "";
  const rawImg = String(item.image_url || "").trim();
  const safeImg = /^https:\/\//i.test(rawImg) ? safeUrl(rawImg) : "#";
  const aspectStyle =
    Number.isFinite(imageAspect) && imageAspect >= 1
      ? ` style="aspect-ratio: ${Math.min(2.4, imageAspect).toFixed(3)}"`
      : "";
  const imgAttrs =
    variant === "popover"
      ? `decoding="sync" referrerpolicy="no-referrer"`
      : `loading="lazy" decoding="async" referrerpolicy="no-referrer"`;
  const mediaHtml =
    safeImg !== "#"
      ? `<div class="geo-fact-media"${aspectStyle}><img src="${safeImg}" alt="${escapeHtml(item.title || item.place || "")}" ${imgAttrs} /></div>`
      : "";

  const locRowHtml = `
    <div class="geo-fact-loc-row">
      ${flagHtml}
      <span class="geo-fact-place">${escapeHtml(item.place)}</span>
      ${item.region ? `<span>&middot; ${escapeHtml(item.region)}</span>` : ""}
    </div>
  `;
  const mapsUrl = buildMapsUrl(Number(item.lat ?? 0), Number(item.lon ?? 0), item.place || item.title || "");
  const mapsExternalAttrs = mapsUrl.startsWith("https://") ? ` target="_blank" rel="noopener noreferrer"` : "";
  const coordsPillHtml = `<a class="geo-fact-coords" href="${escapeHtml(mapsUrl)}"${mapsExternalAttrs} title="Open ${escapeHtml(coords)} in Maps" aria-label="Open ${escapeHtml(item.place || coords)} (${escapeHtml(coords)}) in Maps"><svg class="geo-pin-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6-5.33-6-10a6 6 0 1 1 12 0c0 4.67-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg>${escapeHtml(coords)}</a>`;

  if (variant === "popover") {
    const wikiHtml = wikiUrl
      ? `<a class="geo-fact-wiki" href="${escapeHtml(wikiUrl)}" target="_blank" rel="noopener noreferrer">Wikipedia &nearr;</a>`
      : "";
    return `
      ${bookmarkHtml}
      <div class="geo-fact-head">
        ${locRowHtml}
        ${showClose ? `<div class="geo-fact-head-actions"><button type="button" class="geo-fact-close" aria-label="Close card">&times;</button></div>` : ""}
      </div>
      ${mediaHtml}
      <h4 class="geo-fact-title">${formatter.formatEntitiesInPlain(item.title)}</h4>
      <p class="geo-fact-body">${formatter.highlightSummaryHtml(item.fact)}</p>
      <div class="geo-fact-foot">
        <div class="geo-fact-tags">
          <span class="geo-kind-badge is-${kind}">${kindLabel}</span>
        </div>
        ${coordsPillHtml}
        ${ttsHtml || wikiHtml ? `<div class="geo-fact-foot-actions">${ttsHtml}${wikiHtml}</div>` : ""}
      </div>
    `;
  }

  return renderCardShell({
    className: `news-card bm-geo-card is-${kind}`,
    innerOnly,
    bookmarkHtml,
    headerHtml,
    badgeLabel: kindLabel,
    subheaderHtml: `${locRowHtml}${mediaHtml}`,
    headlineHtml: formatter.formatEntitiesInPlain(item.title),
    summaryHtml: `<p class="news-summary">${formatter.highlightSummaryHtml(item.fact)}</p>`,
    sourcesHtml: `${coordsPillHtml}${wikiUrl ? `<a class="geo-fact-wiki" href="${escapeHtml(wikiUrl)}" target="_blank" rel="noopener noreferrer">Wikipedia &nearr;</a>` : ""}`,
    ttsHtml,
    footerHtml,
  });
}
