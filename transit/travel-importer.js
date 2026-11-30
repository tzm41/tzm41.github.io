/**
 * Pure ES Module: RFC 4180 CSV parser + Flighty / eTicket Air / eTicket Rail normalizer
 * - Handles multi-line quoted cells (Flighty Notes, eTicket binary/text qrCode)
 * - Strips ALL PII (PNR, eTicketNo, qrCode, barcode, orderNo, passengerName)
 * - Geocodes airports & CN/JP/TW/EU/US rail stations offline via public reference tables
 * - Deduplicates & merges cleanly across Flighty + eTicket imports
 */

const ICAO_TO_IATA_AIRLINE = {
  AAL: "AA", AAR: "OZ", ACA: "AC", AFR: "AF", AIC: "AI", AMX: "AM", ANA: "NH",
  ASA: "AS", AWE: "US", BAW: "BA", CBJ: "JD", CCA: "CA", CES: "MU", CHH: "HU",
  CPA: "CX", CSH: "FM", CSN: "CZ", CSZ: "ZH", CUA: "KN", CXA: "MF", DAL: "DL",
  DLH: "LH", EIN: "EI", EVA: "BR", EZY: "U2", FFT: "F9", FIN: "AY", HAL: "HA",
  HDA: "KA", IBE: "IB", JAL: "JL", JBU: "B6", KAL: "KE", KLM: "KL", NKS: "NK",
  QFA: "QF", QTR: "QR", RYR: "FR", SAS: "SK", SCX: "SY", SIA: "SQ", SJO: "IJ",
  SWA: "WN", SWR: "LX", TAP: "TP", TBA: "TV", THY: "TK", TZP: "ZG", UAE: "EK",
  UAL: "UA", VIR: "VS", WJA: "WS",
};

const RAIL_OPERATOR_LABELS = {
  cr: "China Railway",
  gdic: "Guangdong Intercity",
  tr: "Taiwan Railway (TRA)",
  thsr: "Taiwan High Speed Rail",
  jr: "JR",
  jr_shinkansen: "JR Shinkansen",
  jp_keio: "Keio",
  jp_tokyu: "Tokyu",
  jp_keisei: "Keisei",
  jp_kintetsu: "Kintetsu",
  de_db: "Deutsche Bahn",
  fr_sncf: "SNCF",
  ch_sbb: "SBB CFF FFS",
  ch_bls: "BLS",
  us_amtrak: "Amtrak",
  us_caltrain: "Caltrain",
};

/**
 * RFC 4180 compliant CSV parser handling UTF-8 BOM, CRLF/LF, escaped quotes (""),
 * and embedded newlines inside quoted fields.
 */
export function parseCsvRfc4180(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Drop empty trailing rows
  const nonEmpty = rows.filter((r) => r.some((cell) => cell.trim() !== ""));
  if (nonEmpty.length < 2) return { headers: [], records: [] };

  const headers = nonEmpty[0].map((h) => h.trim());
  const records = [];
  for (let i = 1; i < nonEmpty.length; i++) {
    const r = nonEmpty[i];
    const rec = {};
    for (let j = 0; j < headers.length; j++) {
      rec[headers[j]] = r[j] !== undefined ? r[j] : "";
    }
    records.push(rec);
  }
  return { headers, records };
}

export function detectCsvFormat(headers) {
  const set = new Set(headers.map((h) => h.trim()));
  if (set.has("Flight Flighty ID") || (set.has("Airline") && set.has("From") && set.has("To") && set.has("Gate Departure (Scheduled)"))) {
    return "flighty";
  }
  if (set.has("airlineIata") && set.has("departureIata") && set.has("arrivalIata")) {
    return "eticket-air";
  }
  if (set.has("railwayOperator") && set.has("departureStation") && set.has("arrivalStation")) {
    return "eticket-rail";
  }
  return "unknown";
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371.0088;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
}

function diffLocalMinutes(schedStr, actualStr) {
  if (!schedStr || !actualStr) return null;
  // Parse YYYY-MM-DDTHH:MM as UTC pseudo-clock so local-to-local delay computes accurately
  const parseIso = (s) => {
    const m = String(s).trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!m) return null;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  };
  const a = parseIso(schedStr);
  const b = parseIso(actualStr);
  if (a === null || b === null) return null;
  const diff = Math.round((b - a) / 60000);
  return Math.abs(diff) <= 4320 ? diff : null;
}

function cleanIsoDt(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/);
  return m ? m[1] : "";
}

function lookupAirport(iataRaw, icaoRaw, airportsRef) {
  const byIata = airportsRef?.byIata || {};
  const icaoToIata = airportsRef?.icaoToIata || {};
  const iata = String(iataRaw || "").trim().toUpperCase();
  const icao = String(icaoRaw || "").trim().toUpperCase();

  if (iata && byIata[iata]) {
    const [lat, lon, city, country] = byIata[iata];
    return { code: iata, lat, lon, name: city, country };
  }
  if (icao && icaoToIata[icao] && byIata[icaoToIata[icao]]) {
    const code = icaoToIata[icao];
    const [lat, lon, city, country] = byIata[code];
    return { code, lat, lon, name: city, country };
  }
  return { code: iata || icao, lat: null, lon: null, name: iata || icao, country: "" };
}

function lookupStation(rawName, regionCode, lngRaw, latRaw, stationsRef) {
  const name = String(rawName || "").trim();
  const cc = String(regionCode || "").trim().toUpperCase();
  const lng = Number(lngRaw);
  const lat = Number(latRaw);
  const byName = stationsRef?.byName || {};

  const refHit =
    byName[name] ||
    byName[name.replace(/[（(][^）)]*[）)]/g, "").trim()] ||
    byName[name.replace(/(站|駅|車站| Railway Station| Station)$/i, "").trim()];

  if (Number.isFinite(lng) && Number.isFinite(lat) && (lng !== 0 || lat !== 0)) {
    return {
      code: name,
      name: refHit ? `${refHit[2]}` : name,
      country: cc || (refHit ? refHit[3] : ""),
      lon: Math.round(lng * 10000) / 10000,
      lat: Math.round(lat * 10000) / 10000,
    };
  }

  if (refHit) {
    return {
      code: name,
      name: refHit[2],
      country: cc || refHit[3],
      lat: refHit[0],
      lon: refHit[1],
    };
  }

  return { code: name, name, country: cc, lat: null, lon: null };
}

function normalizeCabin(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/[_\s-]+/g, "");
  if (!s) return "";
  if (s.includes("premium")) return "premium-economy";
  if (s.includes("business") || s === "商务" || s === "公务") return "business";
  if (s.includes("first") || s === "1stclass" || s === "一等座") return "first";
  if (s.includes("economy") || s === "2ndclass" || s === "二等座" || s === "coach") return "economy";
  return String(raw).trim().slice(0, 28);
}

function normalizeSeatPos(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "window" || s === "aisle" || s === "middle") return s;
  return "";
}

function normalizeReg(raw) {
  const s = String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
  return s;
}

function normalizeVehicle(raw) {
  return String(raw || "")
    .trim()
    .replace(/\b300 ER\b/g, "300ER")
    .replace(/\b200 LR\b/g, "200LR");
}

function extractFlightDigits(flightStr) {
  const m = String(flightStr || "").trim().match(/(\d+[A-Z]?)$/i);
  return m ? m[1].replace(/^0+/, "") || "0" : String(flightStr || "").trim().toUpperCase();
}

function classifyRailMode(operator, customOp, trainName, remark) {
  const blob = `${operator} ${customOp} ${trainName} ${remark}`.toLowerCase();
  if (/ferry|客运|客運|\bbat\b|sgv|邮轮|輪渡|渡輪/.test(blob)) {
    return "ferry";
  }
  if (
    ["us_caltrain", "jp_keio", "jp_tokyu", "jp_keisei", "jp_kintetsu", "ch_bls"].includes(operator) ||
    /bart|機場捷運|机场捷运|rer\b|transilien|s-bahn|cogwheel|mgbahn|ggb|普通|快速|区间|區間|narita-express|富士回游|spacia/.test(blob)
  ) {
    return "commuter";
  }
  return "rail";
}

function makeFlightId(date, fromCode, toCode, numDigits) {
  return `flight:${date}:${fromCode}-${toCode}:${numDigits}`;
}

function makeRailId(date, depSched, fromCode, toCode, numberOrName) {
  const hhmm = depSched ? depSched.slice(11, 16).replace(":", "") : "0000";
  const f = fromCode.replace(/\s+/g, "").slice(0, 14);
  const t = toCode.replace(/\s+/g, "").slice(0, 14);
  const n = (numberOrName || "ride").replace(/\s+/g, "").slice(0, 16);
  return `rail:${date}:${hhmm}:${f}-${t}:${n}`;
}

function normalizeFlightyRow(rec, airportsRef) {
  const canceled = String(rec["Canceled"] || "").trim().toLowerCase() === "true";
  const date = String(rec["Date"] || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;

  const icao = String(rec["Airline"] || "").trim().toUpperCase();
  const iata = ICAO_TO_IATA_AIRLINE[icao] || icao;
  const numDigits = extractFlightDigits(rec["Flight"]);
  const flightNo = iata && numDigits ? `${iata}${numDigits}` : numDigits;

  const from = lookupAirport(rec["From"], "", airportsRef);
  const to = lookupAirport(rec["To"], "", airportsRef);
  const depSched = cleanIsoDt(rec["Gate Departure (Scheduled)"] || rec["Take off (Scheduled)"]);
  const depActual = cleanIsoDt(rec["Gate Departure (Actual)"] || rec["Take off (Actual)"]);
  const arrSched = cleanIsoDt(rec["Gate Arrival (Scheduled)"] || rec["Landing (Scheduled)"]);
  const arrActual = cleanIsoDt(rec["Gate Arrival (Actual)"] || rec["Landing (Actual)"]);

  const trip = {
    id: makeFlightId(date, from.code, to.code, numDigits),
    mode: "flight",
    date,
    carrier: iata,
    carrier_icao: icao,
    number: flightNo,
    from_code: from.code,
    from_name: from.name,
    from_country: from.country,
    to_code: to.code,
    to_name: to.name,
    to_country: to.country,
    sources: ["flighty"],
  };

  if (from.lat !== null && from.lon !== null) {
    trip.from_lat = from.lat;
    trip.from_lon = from.lon;
  }
  if (to.lat !== null && to.lon !== null) {
    trip.to_lat = to.lat;
    trip.to_lon = to.lon;
  }
  if (from.lat !== null && to.lat !== null) {
    trip.distance_km = haversineKm(from.lat, from.lon, to.lat, to.lon);
  }

  if (depSched) trip.dep_sched = depSched;
  if (depActual) trip.dep_actual = depActual;
  if (arrSched) trip.arr_sched = arrSched;
  if (arrActual) trip.arr_actual = arrActual;
  const delay = diffLocalMinutes(depSched, depActual);
  if (delay !== null) trip.dep_delay_min = delay;

  const vehicle = normalizeVehicle(rec["Aircraft Type Name"]);
  if (vehicle) trip.vehicle = vehicle;
  const reg = normalizeReg(rec["Tail Number"]);
  if (reg) trip.reg = reg;
  const cabin = normalizeCabin(rec["Cabin Class"]);
  if (cabin) trip.cabin = cabin;
  const seat = String(rec["Seat"] || "").trim().toUpperCase();
  if (seat) trip.seat = seat;
  const seatPos = normalizeSeatPos(rec["Seat Type"]);
  if (seatPos) trip.seat_pos = seatPos;
  const reason = String(rec["Flight Reason"] || "").trim().toLowerCase();
  if (reason) trip.reason = reason;
  const notes = String(rec["Notes"] || "").trim();
  if (notes) trip.notes = notes;
  if (canceled) trip.status = "canceled";

  return { trip, excluded: canceled, unmatched: collectUnmatched(from, to) };
}

function normalizeEticketAirRow(rec, airportsRef) {
  const statusRaw = String(rec["serviceStatus"] || "").trim().toLowerCase();
  const changeRaw = String(rec["changeFlag"] || "").trim().toLowerCase();
  const excluded = statusRaw === "canceled" || statusRaw === "cancelled" || changeRaw === "refunded";

  const depSched = cleanIsoDt(rec["departureTime"]);
  const depActual = cleanIsoDt(rec["actualDepartureTime"]);
  const arrSched = cleanIsoDt(rec["arrivalTime"]);
  const arrActual = cleanIsoDt(rec["actualArrivalTime"]);
  const date = (depSched || depActual).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;

  const iata = String(rec["airlineIata"] || "").trim().toUpperCase();
  const icao = String(rec["airlineIcao"] || "").trim().toUpperCase();
  const rawFlight = String(rec["flightNo"] || "").trim().toUpperCase();
  const numDigits = extractFlightDigits(rawFlight);
  const carrier = iata || ICAO_TO_IATA_AIRLINE[icao] || icao;
  const flightNo = rawFlight || `${carrier}${numDigits}`;

  const from = lookupAirport(rec["departureIata"], rec["departureIcao"], airportsRef);
  const to = lookupAirport(rec["arrivalIata"], rec["arrivalIcao"], airportsRef);

  const trip = {
    id: makeFlightId(date, from.code, to.code, numDigits),
    mode: "flight",
    date,
    carrier,
    carrier_icao: icao,
    number: flightNo,
    from_code: from.code,
    from_name: from.name,
    from_country: from.country,
    to_code: to.code,
    to_name: to.name,
    to_country: to.country,
    sources: ["eticket-air"],
  };

  if (from.lat !== null && from.lon !== null) {
    trip.from_lat = from.lat;
    trip.from_lon = from.lon;
  }
  if (to.lat !== null && to.lon !== null) {
    trip.to_lat = to.lat;
    trip.to_lon = to.lon;
  }
  const csvDist = Number(rec["distance"]);
  if (Number.isFinite(csvDist) && csvDist > 0) {
    trip.distance_km = Math.round(csvDist * 10) / 10;
  } else if (from.lat !== null && to.lat !== null) {
    trip.distance_km = haversineKm(from.lat, from.lon, to.lat, to.lon);
  }

  if (depSched) trip.dep_sched = depSched;
  if (depActual) trip.dep_actual = depActual;
  if (arrSched) trip.arr_sched = arrSched;
  if (arrActual) trip.arr_actual = arrActual;
  const delay = diffLocalMinutes(depSched, depActual);
  if (delay !== null) trip.dep_delay_min = delay;

  const vehicle = normalizeVehicle(rec["aircraftTypeName"] || rec["aircraftTypeIcao"]);
  if (vehicle) trip.vehicle = vehicle;
  const reg = normalizeReg(rec["aircraftRegistration"]);
  if (reg) trip.reg = reg;
  const cabin = normalizeCabin(rec["cabinClass"]);
  if (cabin) trip.cabin = cabin;
  const seat = String(rec["seatNo"] || "").trim().toUpperCase();
  if (seat) trip.seat = seat;
  const seatPos = normalizeSeatPos(rec["seatPosition"]);
  if (seatPos) trip.seat_pos = seatPos;

  const priceAmt = Number(rec["priceCashAmount"]);
  const priceCur = String(rec["priceCashCurrency"] || "").trim().toUpperCase();
  if (Number.isFinite(priceAmt) && priceAmt > 0 && priceCur) {
    trip.price_currency = priceCur;
    trip.price_amount = Math.round(priceAmt * 100) / 100;
  }
  const pts = Number(rec["redeemedPoints"]);
  if (Number.isFinite(pts) && pts > 0) {
    trip.points = Math.round(pts);
    const prog = String(rec["redeemedPointsProgram"] || "").trim();
    if (prog) trip.points_program = prog;
  }
  const remark = String(rec["remark"] || "").trim();
  if (remark) trip.notes = remark;
  if (excluded) trip.status = changeRaw || statusRaw;

  return { trip, excluded, unmatched: collectUnmatched(from, to) };
}

function normalizeEticketRailRow(rec, stationsRef) {
  const changeRaw = String(rec["changeFlag"] || "").trim().toLowerCase();
  const excluded = changeRaw === "refunded" || changeRaw === "canceled" || changeRaw === "cancelled";

  const depSched = cleanIsoDt(rec["departureTime"]);
  const depActual = cleanIsoDt(rec["actualDepartureTime"]);
  const arrSched = cleanIsoDt(rec["arrivalTime"]);
  const arrActual = cleanIsoDt(rec["actualArrivalTime"]);
  const date = (depSched || depActual).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;

  const opCode = String(rec["railwayOperator"] || "").trim().toLowerCase();
  const customOp = String(rec["customRailwayOperator"] || "").trim();
  const trainName = String(rec["trainName"] || "").trim();
  const trainNo = String(rec["trainNo"] || "").trim();
  const remark = String(rec["remark"] || "").trim();

  const carrier = opCode === "custom" && customOp ? customOp : RAIL_OPERATOR_LABELS[opCode] || customOp || opCode || "Rail";
  const number = trainNo ? (trainName && !/^(和谐号|复兴号|普通|快速|区间)$/i.test(trainName) ? `${trainName} ${trainNo}` : trainNo) : trainName;
  const mode = classifyRailMode(opCode, customOp, trainName, remark);

  const from = lookupStation(
    rec["departureStation"],
    rec["departureRegionCode"],
    rec["departureStationLng"],
    rec["departureStationLat"],
    stationsRef
  );
  const to = lookupStation(
    rec["arrivalStation"],
    rec["arrivalRegionCode"],
    rec["arrivalStationLng"],
    rec["arrivalStationLat"],
    stationsRef
  );

  const trip = {
    id: makeRailId(date, depSched || depActual, from.code, to.code, trainNo || trainName),
    mode,
    date,
    carrier,
    number: number || carrier,
    from_code: from.code,
    from_name: from.name,
    from_country: from.country,
    to_code: to.code,
    to_name: to.name,
    to_country: to.country,
    sources: ["eticket-rail"],
  };

  if (from.lat !== null && from.lon !== null) {
    trip.from_lat = from.lat;
    trip.from_lon = from.lon;
  }
  if (to.lat !== null && to.lon !== null) {
    trip.to_lat = to.lat;
    trip.to_lon = to.lon;
  }
  const csvDist = Number(rec["distance"]);
  if (Number.isFinite(csvDist) && csvDist > 0) {
    trip.distance_km = Math.round(csvDist * 10) / 10;
  } else if (from.lat !== null && to.lat !== null) {
    trip.distance_km = haversineKm(from.lat, from.lon, to.lat, to.lon);
  }

  if (depSched) trip.dep_sched = depSched;
  if (depActual) trip.dep_actual = depActual;
  if (arrSched) trip.arr_sched = arrSched;
  if (arrActual) trip.arr_actual = arrActual;
  const delay = diffLocalMinutes(depSched, depActual);
  if (delay !== null) trip.dep_delay_min = delay;

  const model = [rec["trainModel"], rec["vehicleModel"]].map((s) => String(s || "").trim()).filter(Boolean).join(" / ");
  if (model) trip.vehicle = model;
  const seatType = String(rec["seatType"] || "").trim();
  if (seatType && seatType !== "-") trip.cabin = seatType;
  const carNo = String(rec["carNo"] || "").trim();
  if (carNo && carNo !== "-") trip.car = carNo;
  const seatNo = String(rec["seatNo"] || "").trim();
  if (seatNo && seatNo !== "-") trip.seat = seatNo;

  const priceAmt = Number(rec["priceValue"]);
  const priceCur = String(rec["priceCurrency"] || "").trim().toUpperCase();
  if (Number.isFinite(priceAmt) && priceAmt > 0 && priceCur) {
    trip.price_currency = priceCur;
    trip.price_amount = Math.round(priceAmt * 100) / 100;
  }
  if (remark) trip.notes = remark;
  if (excluded) trip.status = changeRaw;

  return { trip, excluded, unmatched: collectUnmatched(from, to) };
}

function collectUnmatched(from, to) {
  const out = [];
  if (from.code && (from.lat === null || from.lon === null)) out.push(from.code);
  if (to.code && (to.lat === null || to.lon === null)) out.push(to.code);
  return out;
}

/**
 * Parse one CSV text string into normalized trips + summary telemetry.
 */
export function parseTravelCsv(rawText, { airportsRef, stationsRef, includeExcluded = false } = {}) {
  const { headers, records } = parseCsvRfc4180(rawText);
  const format = detectCsvFormat(headers);
  if (format === "unknown") {
    return {
      format,
      trips: [],
      excludedCount: 0,
      unmatchedPlaces: [],
      error: "Unrecognized CSV header. Supported formats: Flighty CSV, eTicket Flights CSV, and eTicket Trains CSV.",
    };
  }

  const trips = [];
  let excludedCount = 0;
  const unmatchedSet = new Set();

  for (const rec of records) {
    let result = null;
    if (format === "flighty") result = normalizeFlightyRow(rec, airportsRef);
    else if (format === "eticket-air") result = normalizeEticketAirRow(rec, airportsRef);
    else if (format === "eticket-rail") result = normalizeEticketRailRow(rec, stationsRef);
    if (!result) continue;

    if (result.excluded && !includeExcluded) {
      excludedCount += 1;
      continue;
    }
    for (const u of result.unmatched) unmatchedSet.add(u);
    trips.push(result.trip);
  }

  return {
    format,
    trips,
    excludedCount,
    unmatchedPlaces: [...unmatchedSet].sort(),
    error: null,
  };
}

/**
 * Merge incoming trips into an existing trip list cleanly by canonical trip `id`.
 * When the same flight arrives from both Flighty and eTicket, merges non-empty fields
 * (preserving Flighty notes/registration and eTicket price/points without duplication).
 */
export function mergeTrips(existingTrips = [], incomingTrips = []) {
  const byId = new Map();
  for (const t of existingTrips) {
    byId.set(t.id, { ...t, sources: [...(t.sources || [])] });
  }

  let added = 0;
  let merged = 0;

  for (const inc of incomingTrips) {
    const prev = byId.get(inc.id);
    if (!prev) {
      byId.set(inc.id, { ...inc, sources: [...(inc.sources || [])] });
      added += 1;
      continue;
    }
    merged += 1;
    const combined = { ...prev };
    for (const [k, v] of Object.entries(inc)) {
      if (k === "sources") continue;
      if (v === undefined || v === null || v === "") continue;
      // Prefer longer notes & non-zero price/points/distance
      if (k === "notes") {
        if (!combined.notes || String(v).length > String(combined.notes).length) {
          combined.notes = v;
        }
      } else if (combined[k] === undefined || combined[k] === null || combined[k] === "") {
        combined[k] = v;
      } else if ((k === "price_amount" || k === "points" || k === "distance_km") && Number(v) > Number(combined[k] || 0)) {
        combined[k] = v;
      }
    }
    combined.sources = [...new Set([...(prev.sources || []), ...(inc.sources || [])])];
    byId.set(inc.id, combined);
  }

  const trips = [...byId.values()].sort((a, b) => {
    const ka = a.dep_sched || a.date;
    const kb = b.dep_sched || b.date;
    return kb.localeCompare(ka) || a.id.localeCompare(b.id);
  });

  return { trips, added, merged };
}
