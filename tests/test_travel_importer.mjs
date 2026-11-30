import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  detectCsvFormat,
  mergeTrips,
  parseCsvRfc4180,
  parseTravelCsv,
} from "../transit/travel-importer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const airportsRef = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "transit/data/reference/airports.json"), "utf8"));
const stationsRef = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "transit/data/reference/stations.json"), "utf8"));

const SAMPLE_FLIGHTY_CSV = `Date,Airline,Flight,From,To,Dep Terminal,Dep Gate,Arr Terminal,Arr Gate,Canceled,Diverted To,Gate Departure (Scheduled),Gate Departure (Actual),Take off (Scheduled),Take off (Actual),Landing (Scheduled),Landing (Actual),Gate Arrival (Scheduled),Gate Arrival (Actual),Aircraft Type Name,Tail Number,PNR,Seat,Seat Type,Cabin Class,Flight Reason,Notes,Flight Flighty ID
2025-10-04,CPA,873,SFO,HKG,I,A5,1,,false,,2025-10-04T00:20,2025-10-04T11:59,2025-10-04T00:30,2025-10-04T12:25,2025-10-05T06:10,2025-10-05T17:03,2025-10-05T06:20,2025-10-05T17:20,Boeing 777-300 ER,BKQT,SECRET1,42G,AISLE,ECONOMY,LEISURE,Massive delay due to typhoon Matmo,fid-1
2026-05-09,AAR,370,CAN,ICN,2,A152,2,263,false,,2026-05-09T12:25,2026-05-09T14:03,,,,2026-05-09T18:16,2026-05-09T17:00,2026-05-09T18:25,Airbus A330-300,HL7747,SECRET2,25D,AISLE,ECONOMY,LEISURE,"Line 1 note
Line 2 returned to gate
Line 3 departed again",fid-2
2017-12-20,AFR,1834,CDG,TXL,2F,F51,E,,false,,2017-12-20T15:25,2017-12-20T15:25,,,,,2017-12-20T17:05,2017-12-20T17:12,Airbus A320,FGKXT,SECRET3,26D,AISLE,ECONOMY,LEISURE,,fid-3
2015-12-15,THY,82,BOS,ISL,E,,I,,false,,2015-12-15T22:55,,,,,,2015-12-16T15:35,2015-12-16T15:08,Airbus A340-300,TCJII,SECRET4,20G,AISLE,ECONOMY,LEISURE,,fid-4
2025-01-01,UAL,999,SFO,JFK,3,,7,,true,,2025-01-01T08:00,,,,,,2025-01-01T16:30,,Boeing 777,,SECRET5,,,ECONOMY,LEISURE,,fid-5`;

const SAMPLE_ETICKET_AIR_CSV = `\uFEFFairlineIata,airlineIcao,flightNo,operatingAirlineIata,operatingFlightNo,departureIata,departureIcao,departureTerminal,arrivalIata,arrivalIcao,arrivalTerminal,stopoverAirports,departureTime,arrivalTime,actualDepartureTime,actualArrivalTime,boardingTime,departureGate,boardingGroup,sequenceNo,bookingClassCode,cabinClass,seatNo,seatPosition,passengerName,pnr,eTicketNo,couponNo,bookingSource,customBookingSource,priceCashCurrency,priceCashAmount,redeemedPoints,redeemedPointsProgram,earnedPoints,earnedPointsProgram,distance,aircraftTypeIcao,aircraftTypeName,aircraftRegistration,barcode,barcodeFormat,serviceStatus,changeFlag,reimburseStatus,remark,id
CX,CPA,CX873,,,SFO,KSFO,I,HKG,VHHH,T1,,2025-10-04T00:20,2025-10-05T06:20,2025-10-04T11:59,2025-10-05T17:20,,,,,,economy,42G,aisle,Test Passenger,SECRET1,9999999999999,,airline,,USD,780.5,0,,0,,0.0,B77W,Boeing 777-300ER,BKQT,BARCODE123,pdf417,normal,,no,,et-1
LX,SWR,LX39,,,SFO,KSFO,I,ZRH,LSZH,,,2026-04-09T19:35,2026-04-10T15:50,2026-04-09T19:39,2026-04-10T15:15,,,,,,economy,41D,aisle,Test Passenger,SECRET9,,,airline,,USD,5.6,44000,United,0,,0.0,B77W,Boeing 777-300ER,HB-JNH,,,normal,,no,,et-2`;

const SAMPLE_ETICKET_RAIL_CSV = `\uFEFFrailwayOperator,customRailwayOperator,trainName,trainNo,departureStation,departureRegionCode,departureStationLng,departureStationLat,arrivalStation,arrivalRegionCode,arrivalStationLng,arrivalStationLat,distance,departureTime,departureTimeZone,arrivalTime,arrivalTimeZone,seatType,carNo,seatNo,priceCurrency,priceValue,passengerType,passengerName,waitingRoom,ticketGate,orderNo,ticketNo,remark,propulsionType,trainModel,trainsetNumbers,vehicleModel,vehicleNumber,qrCodeFormat,qrCode,changeFlag,reimburseStatus,id
cr,,复兴号,G6503,广州南,CN,,,香港西九龙,HK,,,119.0,2026-05-06T10:14,Asia/Shanghai,2026-05-06T11:01,Asia/Shanghai,二等座,15,02C,CNY,215.0,成人票,Test Passenger,,,E531002994,,,emu,CR400BF-S,3198,ZE,319807,,,,,tr-1
gdic,,和谐号,S4829,白云机场东,CN,,,顺德北,CN,,,0.0,2026-04-26T19:04,Asia/Shanghai,2026-04-26T20:01,Asia/Shanghai,二等座,02,08D,CNY,41.0,成人票,Test Passenger,,,EA98412593,,,emu,CRH6A-A,,ZE,065802,,,,,tr-2
jr_shinkansen,,NOZOMI,151,東京,JP,,,京都,JP,,,0.0,2019-12-31T06:06,Asia/Tokyo,2019-12-31T08:19,Asia/Tokyo,自由席,6,2-B,JPY,14370.0,成人票,,,,,,,emu,,,,,,,,,tr-3
jr,,NARITA-EXPRESS,54,空港第2ビル（第2旅客ターミナル）,JP,,,新宿,JP,,,0.0,2025-10-13T21:47,Asia/Tokyo,2025-10-13T23:12,Asia/Tokyo,指定席,8,7-B,JPY,3250.0,成人票,,,,,,,emu,E259,,,,,,,,tr-4
tr,,自强3000,434,南港,TW,,,花蓮,TW,,,0.0,2024-11-25T16:19,Asia/Taipei,2024-11-25T18:36,Asia/Taipei,一般座,5,26,TWD,419.0,全票,Test Passenger,,,6534875,,,emu,,,,,,RAWQRCODE,,,tr-5
ch_sbb,,IR,1810,Lausanne,CH,6.6292486,46.5166089,Genève,CH,6.1428818,46.2111266,0.0,2026-04-18T09:16,Europe/Zurich,2026-04-18T09:55,Europe/Zurich,2nd Class,4,205,CHF,15.0,成人票,Test Passenger,,,,,IR90,emu,,,,,,"multi-line
binary-like
qr payload",,,tr-6
custom,Golden Gate Ferry,Sausalito Ferry,,San Francisco Ferry Terminal,US,-122.3924964,37.7956823,Sausalito Ferry Terminal,US,-122.4775491,37.856168,0.0,2026-11-07T16:00,America/Los_Angeles,2026-11-07T16:30,America/Los_Angeles,Non-Reserved,-,-,USD,8.5,Adult,,,,,,,,,,,SONOMA,,,,,tr-7
us_amtrak,,Pacific Surfliner,573,Solana Beach,US,-117.2715515,32.9929153,Irvine,US,-117.7329214,33.6571167,0.0,2026-01-20T10:40,America/Los_Angeles,2026-01-20T11:48,America/Los_Angeles,Coach,-,-,USD,20.0,Adult,Test Passenger,,,5B7F91,,,emu,,,,,,5B7F91,refunded,,tr-8`;

describe("Multi-format travel CSV parser & PII sanitizer", () => {
  it("parses RFC 4180 multi-line quoted cells without splitting rows", () => {
    const parsed = parseCsvRfc4180(SAMPLE_FLIGHTY_CSV);
    assert.equal(detectCsvFormat(parsed.headers), "flighty");
    assert.equal(parsed.records.length, 5);
    assert.match(parsed.records[1].Notes, /Line 2 returned to gate/);
  });

  it("geocodes Flighty rows including legacy TXL/ISL, skips canceled, and strips all PII", () => {
    const res = parseTravelCsv(SAMPLE_FLIGHTY_CSV, { airportsRef, stationsRef });
    assert.equal(res.format, "flighty");
    assert.equal(res.excludedCount, 1);
    assert.deepEqual(res.unmatchedPlaces, []);
    assert.equal(res.trips.length, 4);

    const cx873 = res.trips.find((t) => t.number === "CX873");
    assert.ok(cx873);
    assert.equal(cx873.dep_delay_min, 699);
    assert.ok(cx873.distance_km > 11000);

    const serialized = JSON.stringify(res.trips);
    for (const secret of ["SECRET1", "SECRET2", "SECRET3", "SECRET4", "pnr", "PNR"]) {
      assert.ok(!serialized.includes(secret), `Output must not contain PII: ${secret}`);
    }
  });

  it("merges overlapping Flighty + eTicket Flights cleanly with zero duplicates and richer combined fields", () => {
    const fRes = parseTravelCsv(SAMPLE_FLIGHTY_CSV, { airportsRef, stationsRef });
    const eRes = parseTravelCsv(SAMPLE_ETICKET_AIR_CSV, { airportsRef, stationsRef });
    assert.equal(eRes.format, "eticket-air");
    assert.equal(eRes.trips.length, 2);

    const merged = mergeTrips(fRes.trips, eRes.trips);
    assert.equal(merged.added, 1, "Only LX39 should be newly added");
    assert.equal(merged.merged, 1, "CX873 should deduplicate & merge across Flighty + eTicket");
    assert.equal(merged.trips.length, 5);

    const cx873 = merged.trips.find((t) => t.number === "CX873");
    assert.equal(cx873.price_amount, 780.5);
    assert.match(cx873.notes, /typhoon Matmo/i);
    assert.deepEqual(cx873.sources.sort(), ["eticket-air", "flighty"]);

    const serialized = JSON.stringify(merged.trips);
    for (const pii of ["Test Passenger", "9999999999999", "BARCODE123", "SECRET1", "SECRET9"]) {
      assert.ok(!serialized.includes(pii), `Merged output must not contain PII: ${pii}`);
    }
  });

  it("geocodes CN/JP/TW/CH/US rail & ferry rows, classifies modes, skips refunded, and strips QR codes", () => {
    const res = parseTravelCsv(SAMPLE_ETICKET_RAIL_CSV, { airportsRef, stationsRef });
    assert.equal(res.format, "eticket-rail");
    assert.equal(res.excludedCount, 1, "Refunded Pacific Surfliner should be excluded by default");
    assert.deepEqual(res.unmatchedPlaces, [], "All CN/JP/TW/CH/US stations should geocode cleanly");
    assert.equal(res.trips.length, 7);

    const byNum = Object.fromEntries(res.trips.map((t) => [t.number, t]));
    assert.equal(byNum["G6503"].mode, "rail");
    assert.equal(byNum["S4829"].mode, "rail");
    assert.ok(byNum["S4829"].distance_km > 40);
    assert.equal(byNum["NOZOMI 151"].mode, "rail");
    assert.equal(byNum["NARITA-EXPRESS 54"].mode, "commuter");
    assert.equal(byNum["Sausalito Ferry"].mode, "ferry");

    const serialized = JSON.stringify(res.trips);
    for (const pii of ["Test Passenger", "RAWQRCODE", "binary-like", "E531002994", "6534875"]) {
      assert.ok(!serialized.includes(pii), `Rail output must not contain PII: ${pii}`);
    }
  });
});
