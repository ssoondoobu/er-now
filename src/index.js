/**
 * 지금 응급실 — Cloudflare Worker 중계 서버 v1
 *
 * 역할:
 *  1. 국립중앙의료원 응급의료 API(XML) 3종을 호출해 병원(hpid) 단위로 병합
 *  2. 프런트엔드가 쓰는 JSON 형태로 변환 (+CORS 허용)
 *  3. 60초 캐시 — 공공데이터포털 트래픽 제한 보호
 *
 * 배포:
 *  1. npm i -g wrangler && wrangler login
 *  2. wrangler init er-now (기존 파일 덮어쓰기: 이 파일을 src/index.js 로)
 *  3. wrangler secret put SERVICE_KEY   ← 공공데이터포털 "일반 인증키" 입력
 *     (Encoding 키 %2B... / Decoding 키 +... 어느 쪽이든 OK — 서버가 자동 처리)
 *  4. wrangler deploy
 *
 * 호출:
 *  GET https://<worker>/api/er?stage1=경기도&stage2=수원시
 */

import { Stats } from "./stats.js";
import { ADMIN_HTML } from "./admin.js";
export { Stats }; // 익명 사용 통계 저장소 (Durable Object)

const BASE = "https://apis.data.go.kr/B552657/ErmctInfoInqireService";
const CACHE_TTL = 60; // seconds

// 인근 지역 (출산·중증·소아처럼 수용 병원이 드문 경우 범위를 넓힐 때 사용)
// 키: "시도|시군구" → [[시도, 시군구], ...]  (가까운 순)
const NEIGHBORS = {
  "경기도|수원시": [["경기도","용인시"],["경기도","화성시"],["경기도","오산시"],["경기도","의왕시"],["경기도","성남시"]],
  "경기도|용인시": [["경기도","수원시"],["경기도","성남시"],["경기도","화성시"],["경기도","오산시"],["경기도","광주시"]],
  "경기도|화성시": [["경기도","수원시"],["경기도","오산시"],["경기도","평택시"],["경기도","용인시"],["경기도","안산시"]],
  "경기도|성남시": [["서울특별시","송파구"],["경기도","용인시"],["서울특별시","강남구"],["경기도","수원시"],["경기도","광주시"]],
  "경기도|오산시": [["경기도","화성시"],["경기도","수원시"],["경기도","평택시"],["경기도","용인시"]],
  "경기도|안산시": [["경기도","시흥시"],["경기도","화성시"],["경기도","군포시"],["경기도","수원시"]],
  "강원특별자치도|강릉시": [["강원특별자치도","동해시"],["강원특별자치도","속초시"],["강원특별자치도","원주시"]],
  "제주특별자치도|제주시": [["제주특별자치도","서귀포시"]],
  "전남광주통합특별시|여수시": [["전남광주통합특별시","순천시"],["전남광주통합특별시","광양시"]],
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    // ── 관리자 화면·사용 통계 ──
    if (url.pathname === "/admin" || url.pathname === "/admin/") return adminPage();
    if (url.pathname.startsWith("/api/admin/")) return adminApi(request, url, env);
    if (url.pathname === "/api/t") return collect(request, env, ctx, cors);

    if (url.pathname === "/api/debug") {
      return debug(url, env, cors);
    }
    if (url.pathname !== "/api/er") {
      return json({ error: "not_found", hint: "GET /api/er?stage1=경기도&stage2=수원시" }, 404, cors);
    }

    const stage1 = url.searchParams.get("stage1") || "경기도";
    const stage2 = url.searchParams.has("stage2") ? url.searchParams.get("stage2") : "수원시";
    const wide = url.searchParams.get("wide") === "1";

    // ── 캐시 (지역+범위 단위 60초) ──────────────────────────
    const cacheKey = new Request(`https://cache.er-now/${encodeURIComponent(stage1)}/${encodeURIComponent(stage2)}/${wide ? "wide" : "one"}`);
    const cache = caches.default;
    const hit = await cache.match(cacheKey);
    if (hit) {
      const r = new Response(hit.body, hit);
      Object.entries(cors).forEach(([k, v]) => r.headers.set(k, v));
      r.headers.set("X-Cache", "HIT");
      track(env, ctx, [{ ev: "api", a: "HIT", b: wide ? "wide" : "one" }]);
      return r;
    }

    if (!env.SERVICE_KEY) return json({ error: "missing_service_key" }, 500, cors);

    // 포털의 Encoding 키(%2B, %3D 포함)와 Decoding 키를 모두 허용
    let serviceKey = env.SERVICE_KEY.trim();
    if (serviceKey.includes("%")) {
      try { serviceKey = decodeURIComponent(serviceKey); } catch (e) { /* 그대로 사용 */ }
    }

    const regions = [[stage1, stage2]];
    if (wide) regions.push(...(NEIGHBORS[`${stage1}|${stage2}`] || [[stage1, ""]])); // 표에 없으면 같은 시도 전체

    // 공공데이터포털 호출 수 기록 (일일 트래픽 한도 관리용)
    const up = { msgs: 0 };
    const apiStat = (result) => {
      const items = [
        { ev: "api", a: result, b: wide ? "wide" : "one" },
        { ev: "upstream", a: "beds", n: regions.length }, // 병상·수용가능·기관목록 각각 지역 수만큼
      ];
      if (up.msgs) items.push({ ev: "upstream", a: "msgs", n: up.msgs });
      track(env, ctx, items);
    };

    let results;
    try {
      const allMsgs = await getAllMsgs(serviceKey, ctx, up);
      results = await Promise.all(regions.map(([s1, s2]) => fetchRegion(serviceKey, s1, s2, allMsgs)));
    } catch (e) {
      apiStat("ERR");
      return json({ error: "upstream_fetch_failed", detail: String(e) }, 502, cors);
    }

    // 주 지역이 실패하면 오류 반환 (인근 지역 실패는 무시)
    if (results[0].error) {
      apiStat("ERR");
      return json({ error: "upstream_error", detail: results[0].error }, 502, cors);
    }
    apiStat("MISS");

    const seen = new Set();
    const hospitals = [];
    results.forEach((r, i) => {
      if (r.error) return;
      for (const h of r.hospitals) {
        if (seen.has(h.hpid)) continue;
        seen.add(h.hpid);
        h.region = h.region || regions[i][1];
        h.nearby = i > 0; // 인근 지역 병원
        hospitals.push(h);
      }
    });

    const body = JSON.stringify({
      updatedAt: Date.now(),
      region: { stage1, stage2 },
      wide,
      regions: regions.map((r) => r[1]),
      count: hospitals.length,
      hospitals,
    });

    const res = new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${CACHE_TTL}`,
        "X-Cache": "MISS",
        ...cors,
      },
    });
    ctx.waitUntil(cache.put(cacheKey, res.clone()));
    return res;
  },
};

/* ── 한 지역(시도+시군구)의 3개 API를 병렬 호출해 병원 단위로 병합 ── */
async function fetchRegion(serviceKey, stage1, stage2, allMsgs) {
  const q = (op, params) => {
    const p = new URLSearchParams({
      serviceKey, // URLSearchParams가 안전하게 인코딩
      ...(params || (stage2 ? { STAGE1: stage1, STAGE2: stage2 } : { STAGE1: stage1 })),
      pageNo: "1",
      numOfRows: stage2 ? "99" : "300",
    });
    return fetch(`${BASE}/${op}?${p}`).then((r) => r.text());
  };

  const [bedsXml, acceptXml, listXml] = await Promise.all([
    q("getEmrrmRltmUsefulSckbdInfoInqire"),
    q("getSrsillDissAceptncPosblInfoInqire").catch(() => ""),
    q("getEgytListInfoInqire", stage2 ? { Q0: stage1, Q1: stage2 } : { Q0: stage1 }).catch(() => ""), // 좌표·등급
  ]);

  const bedsItems = parseItems(bedsXml);
  if (!bedsItems.length) {
    const code = tag(bedsXml, "resultCode");
    // 결과 0건(해당 지역 응급실 없음)은 오류가 아님
    if (code === "00") return { hospitals: [] };
    return { error: tag(bedsXml, "returnAuthMsg") || tag(bedsXml, "resultMsg") || "no_items" };
  }

  const acceptBy = indexBy(parseItems(acceptXml), "hpid");
  const msgsBy = allMsgs || {};
  const listBy = indexBy(parseItems(listXml), "hpid");

  const Y = (v) => (v === "Y" ? "Y" : "N");
  const num = (v) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : 0;
  };

  const nicuBlocked = (list) => list.some((m) =>
    /NICU|신생아\s*중환자/i.test(m.symblkmsg || "") && /부재|불가|중단|없/.test(m.symblkmsg || ""));

  const hospitals = bedsItems.map((b) => {
    const a = acceptBy[b.hpid];
    const acc = a || {};
    const li = listBy[b.hpid] || {};
    const lat = parseFloat(li.wgs84lat), lon = parseFloat(li.wgs84lon);
    return {
      hpid: b.hpid,
      name: b.dutyname || acc.dutyname || li.dutyname || "",
      grade: li.dutyemclsname || "",  // 권역응급의료센터 / 지역응급의료센터 / 지역응급의료기관
      addr: li.dutyaddr || "",
      region: regionFromAddr(li.dutyaddr) || stage2 || "",  // 주소의 시군구
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
      tel: b.dutytel3 || "",
      distKm: null, // 사용자 위치 기준 거리는 화면에서 계산
      updatedAt: b.hvidate || null,
      ageMin: ageMinutes(b.hvidate), // 병원이 입력한 지 몇 분
      acceptKnown: !!a,               // 수용가능 정보가 실제로 있는지
      beds: {
        er: num(b.hvec),          // 응급실 (음수 = 초과수용)
        op: num(b.hvoc),          // 수술실
        icuGeneral: num(b.hvicc), // 일반중환자실
        icuNeo: nicuBlocked(msgsBy[b.hpid] || []) ? 0 : num(b.hvncc), // 신생아중환자실 (NICU 부재 공지 시 0)
        erTotal: num(b.hvs01),    // 응급실 기준(총) 병상
      },
      equip: {
        ct: Y(b.hvctayn),
        mri: Y(b.hvmriayn),
        venti: Y(b.hvventiayn),
        ventiChild: Y(b.hv10), // 소아 인공호흡기
        angio: Y(b.hvangioayn), // 조영촬영기 — 뇌졸중·심근경색 재관류 시술에 필요
        incubator: b.hv11 === "Y" || b.hvincuayn === "Y" ? "Y" : "N", // 인큐베이터
        ambulance: Y(b.hvamyn),
      },
      accept: applyBlocks({
        er: a ? Y(acc.mkioskty25) : "?",   // 정보 없으면 "?" (불가로 단정하지 않음)
        birth: Y(acc.mkioskty8),           // 조산산모(분만)
        neonate: Y(acc.mkioskty10),        // 신생아
        stroke: acc.mkioskty1 === "Y" || acc.mkioskty2 === "Y" ? "Y" : "N", // 뇌출혈수술/뇌경색 재관류
        mi: Y(acc.mkioskty3),              // 심근경색 재관류
        trauma: acc.mkioskty4 === "Y" || acc.mkioskty5 === "Y" ? "Y" : "N",
        endoscopy: Y(acc.mkioskty6),
        dialysis: Y(acc.mkioskty7),
        burn: Y(acc.mkioskty11),
      }, msgsBy[b.hpid] || []),
      msgs: (msgsBy[b.hpid] || []).map((m) => {
        // 진료과가 없으면 막힌 질환명(뇌출혈수술 등)을 꼬리표로 — "응급실"은 너무 넓어 제외
        const label = m.trtprtcodmag || (m.symtypcodmag && m.symtypcodmag !== "응급실" ? m.symtypcodmag : "");
        return {
          typ: m.symblkmsgtyp || "",
          dept: label,
          text: (label ? `[${label}] ` : "") + (m.symblkmsg || ""),
        };
      }).filter((m) => m.text),
    };
  });
  return { hospitals };
}

/* ── 전국 응급실·중증질환 메시지 (60초 캐시, 1회 호출로 모든 지역 공유) ──
   이 API는 지역 조건을 무시하고 전국 목록을 주므로, 한 번에 받아 hpid로 묶는다.
   현재 "차단" 상태이고 기간 안에 있는 메시지만 남긴다. */
async function getAllMsgs(serviceKey, ctx, up) {
  const key = new Request("https://cache.er-now/msgs-all");
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) { try { return await hit.json(); } catch (e) {} }

  const items = [];
  try {
    for (let page = 1; page <= 5; page++) {
      const p = new URLSearchParams({ serviceKey, pageNo: String(page), numOfRows: "1000" });
      if (up) up.msgs++;
      const xml = await fetch(`${BASE}/getEmrrmSrsillDissMsgInqire?${p}`).then((r) => r.text());
      const got = parseItems(xml);
      items.push(...got);
      const total = parseInt(tag(xml, "totalCount") || "0", 10);
      if (!got.length || items.length >= total) break;
    }
  } catch (e) { /* 메시지 실패해도 병상 정보는 계속 제공 */ }

  const now = kstNowStamp();
  const by = {};
  for (const m of items) {
    if (m.symoutdspyon && m.symoutdspyon !== "차단" && m.symoutdspyon !== "N") continue; // 해제된 메시지 제외
    if (m.symblkenddtm && m.symblkenddtm < now) continue;  // 기간 지난 메시지 제외
    if (m.symblksttdtm && m.symblksttdtm > now) continue;  // 아직 시작 전
    (by[m.hpid] ||= []).push(m);
  }
  const res = new Response(JSON.stringify(by), { headers: { "Cache-Control": `public, max-age=${CACHE_TTL}` } });
  ctx && ctx.waitUntil(cache.put(key, res));
  return by;
}

function kstNowStamp() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  const z = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${z(d.getUTCMonth() + 1)}${z(d.getUTCDate())}${z(d.getUTCHours())}${z(d.getUTCMinutes())}${z(d.getUTCSeconds())}`;
}

/* ── 차단 메시지를 수용가능 값에 반영 ──
   수용가능 API는 사실상 Y/정보미제공만 주므로, "불가"는 차단 메시지로 판단한다. */
const CODE_TO_KEY = {
  Y001: "stroke", Y002: "stroke", Y003: "mi", Y004: "trauma", Y005: "trauma",
  Y006: "endoscopy", Y007: "dialysis", Y008: "birth", Y010: "neonate", Y011: "burn",
};
function applyBlocks(accept, msgs) {
  for (const m of msgs) {
    const k = CODE_TO_KEY[m.symtypcod];
    if (k) accept[k] = "N";
    const t = `${m.trtprtcodmag || ""} ${m.symblkmsg || ""}`;
    const blocked = /불가|중단|부재|제한/.test(t);
    if (!blocked) continue;
    if (/산모|분만|산부인과|조산/.test(t)) accept.birth = "N";
    if (/신생아|NICU/i.test(t)) accept.neonate = "N";
    if (/화상/.test(t)) accept.burn = "N";
    if (/투석/.test(t)) accept.dialysis = "N";
    if (/내시경/.test(t)) accept.endoscopy = "N";
  }
  return accept;
}

/* ── 주소 → 시군구 ("경기도 수원시 팔달구 …" → "수원시") ── */
function regionFromAddr(addr) {
  const w = (addr || "").split(/\s+/);
  if (/^세종/.test(w[0] || "")) return "세종";
  return /(시|군|구)$/.test(w[1] || "") ? w[1] : "";
}

/* ── hvidate(YYYYMMDDHHmmss, KST) → 몇 분 전 ── */
function ageMinutes(v) {
  if (!v || !/^\d{12,14}$/.test(v)) return null;
  const t = Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8),
                     +v.slice(8, 10) - 9, +v.slice(10, 12), +(v.slice(12, 14) || 0));
  const m = Math.round((Date.now() - t) / 60000);
  return m >= 0 ? m : 0;
}

/* ── 진단: 각 API가 무엇을 돌려주는지 (키는 노출하지 않음) ── */
async function debug(url, env, cors) {
  const stage1 = url.searchParams.get("stage1") || "경기도";
  const stage2 = url.searchParams.get("stage2") || "수원시";
  let serviceKey = (env.SERVICE_KEY || "").trim();
  if (serviceKey.includes("%")) { try { serviceKey = decodeURIComponent(serviceKey); } catch (e) {} }
  const ops = ["getEmrrmRltmUsefulSckbdInfoInqire", "getSrsillDissAceptncPosblInfoInqire"];
  const out = { keyLength: serviceKey.length, stage1, stage2 };
  for (const op of ops) {
    const p = new URLSearchParams({ serviceKey, STAGE1: stage1, STAGE2: stage2, pageNo: "1", numOfRows: "99" });
    const xml = await fetch(`${BASE}/${op}?${p}`).then((r) => r.text()).catch((e) => "FETCH_ERR " + e);
    const items = parseItems(xml);
    out[op] = {
      resultCode: tag(xml, "resultCode"),
      resultMsg: tag(xml, "resultMsg") || tag(xml, "returnAuthMsg"),
      itemCount: items.length,
      firstItem: items[0] || null,
      head: items.length ? undefined : xml.slice(0, 300),
    };
  }
  const msgs = await getAllMsgs(serviceKey, null);
  out.activeMsgHospitals = Object.keys(msgs).length;
  out.activeMsgCount = Object.values(msgs).reduce((n, a) => n + a.length, 0);
  return json(out, 200, cors);
}

/* ── 초경량 XML 파서 (이 API의 평탄한 <item> 구조 전용) ── */
function parseItems(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml))) {
    const obj = {};
    const fieldRe = /<(\w+)>([\s\S]*?)<\/\1>/g;
    let f;
    while ((f = fieldRe.exec(m[1]))) {
      obj[f[1].toLowerCase()] = decodeEntities(f[2].trim());
    }
    items.push(obj);
  }
  return items;
}
function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? m[1].trim() : null;
}
function decodeEntities(s) {
  return s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
function indexBy(arr, key) {
  const o = {};
  for (const it of arr) o[it[key]] = it;
  return o;
}
function groupBy(arr, key) {
  const o = {};
  for (const it of arr) (o[it[key]] ||= []).push(it);
  return o;
}
function json(obj, status, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extra },
  });
}

/* ══════════════════════════════════════════════════════════════
   익명 사용 통계 + 관리자
   ══════════════════════════════════════════════════════════════ */
function statsStub(env) {
  return env.STATS ? env.STATS.get(env.STATS.idFromName("main")) : null;
}
function track(env, ctx, items) {
  const st = statsStub(env);
  if (!st) return;
  try { ctx.waitUntil(st.bump(items).catch(() => {})); } catch (e) { /* 통계 실패는 서비스에 영향 없음 */ }
}

/* ── 화면이 보내는 사용 기록 받기: POST /api/t  {e: [[행동, 값1, 값2], ...]} ──
   허용 목록에 있는 행동·형식만 받고, 나머지는 조용히 버린다. */
const EMPTY = /^$/;
const HPID = /^[A-Za-z0-9\-]{1,12}$/;
const EVENTS = {
  open:    { a: EMPTY, b: EMPTY },                                   // 화면 열림 (기기·OS는 서버가 붙임)
  visit:   { a: /^(new|d1|d2-6|d7-29|d30\+)$/, b: /^[a-z0-9.\-_]{1,40}$/ }, // 하루 첫 방문: 재방문 간격, 유입 경로
  view:    { a: /^[가-힣]{2,12}\|[가-힣0-9]{0,12}$/, b: /^(live|demo)$/ },  // 지역 조회
  mode:    { a: /^(general|child|birth|critical)$/, b: /^[a-z]{0,12}$/ },  // 상황 선택
  call:    { a: HPID, name: true },                                  // 병원 전화
  go:      { a: HPID, name: true },                                  // 가기(가는 길 안내)
  map:     { a: HPID, name: true },                                  // 길찾기
  share:   { a: HPID, name: true },                                  // 공유
  sos:     { a: EMPTY, b: EMPTY },                                   // 119 전화
  locate:  { a: /^(ok|denied)$/, b: EMPTY },                         // 내 위치
  bell:    { a: /^(on|off)$/, b: EMPTY },                            // 자리 알림
  set:     { a: /^(big|dark)$/, b: /^(on|off)$/ },                   // 큰 글씨·어두운 화면
  trip:    { a: /^[가-힣]{1,12}$/, b: EMPTY },                        // 여행지 빠른 이동
  refresh: { a: EMPTY, b: EMPTY },
  invite:  { a: EMPTY, b: EMPTY },                                   // 서비스 공유(가족 단톡)                                   // 새로고침
};
const BOT_RE = /bot|crawl|spider|slurp|preview|monitor|headless|lighthouse|curl|wget|python|scrapy/i;

async function collect(request, env, ctx, cors) {
  const done = new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return done;
  const ua = request.headers.get("User-Agent") || "";
  if (!ua || BOT_RE.test(ua)) return done;
  let list = [];
  try {
    const text = await request.text();
    if (text.length > 4000) return done;
    const body = JSON.parse(text);
    if (Array.isArray(body && body.e)) list = body.e.slice(0, 12);
  } catch (e) { return done; }

  const items = [];
  for (const row of list) {
    if (!Array.isArray(row)) continue;
    const ev = String(row[0] || "");
    const spec = Object.prototype.hasOwnProperty.call(EVENTS, ev) ? EVENTS[ev] : null;
    if (!spec) continue;
    let a = String(row[1] == null ? "" : row[1]).slice(0, 60);
    let b = String(row[2] == null ? "" : row[2]).slice(0, 60);
    if (spec.name) b = b.replace(/[^가-힣A-Za-z0-9 ()·\-]/g, "").trim().slice(0, 30); // 병원 이름
    if (!spec.a.test(a) || (!spec.name && !spec.b.test(b))) continue;
    if (ev === "open") { a = deviceOf(ua); b = osOf(ua); }
    items.push({ ev, a, b, n: 1 });
  }
  if (items.length) track(env, ctx, items);
  return done;
}
function deviceOf(ua) {
  if (/iPad|Tablet|SM-T|SM-X/i.test(ua)) return "tablet";
  return /Mobi|Android|iPhone/i.test(ua) ? "mobile" : "desktop";
}
function osOf(ua) {
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Windows/i.test(ua)) return "windows";
  if (/Mac OS X|Macintosh/i.test(ua)) return "mac";
  return "other";
}

/* ── 관리자: 비밀번호(ADMIN_PASSWORD 시크릿) 로그인 → 서명된 쿠키(7일) ── */
const SESSION_SEC = 7 * 24 * 3600;
const COOKIE = "ernow_admin";
const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };

function adminPage() {
  return new Response(ADMIN_HTML, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      ...NO_STORE,
    },
  });
}

async function adminApi(request, url, env) {
  const out = (obj, status = 200, extra = {}) => json(obj, status, { ...NO_STORE, ...extra });
  const pw = (env.ADMIN_PASSWORD || "").trim();
  const st = statsStub(env);
  if (!pw) return out({ error: "no_password", message: "관리자 비밀번호가 아직 등록되지 않았어요. 「배포하기.bat」을 다시 실행해 등록하세요." }, 503);
  if (!st) return out({ error: "no_stats", message: "통계 저장소가 연결되지 않았어요. 「배포하기.bat」으로 다시 배포하세요." }, 503);

  const path = url.pathname.slice("/api/admin/".length);

  if (path === "login" && request.method === "POST") {
    // 다른 사이트에서 보낸 요청은 거부
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return out({ error: "bad_origin" }, 403);
    const ipKey = await sha256("ip:" + pw + ":" + (request.headers.get("CF-Connecting-IP") || "unknown"));
    const locked = await st.loginLocked(ipKey);
    if (locked) return out({ error: "locked", message: `비밀번호를 여러 번 틀렸어요. ${locked}분 뒤에 다시 시도하세요.` }, 429);
    let given = "";
    try { given = String((await request.json()).password || ""); } catch (e) {}
    if (!(await safeEqual(given, pw))) {
      await st.loginFail(ipKey);
      return out({ error: "wrong", message: "비밀번호가 맞지 않아요." }, 401);
    }
    await st.loginOk(ipKey);
    const exp = Math.floor(Date.now() / 1000) + SESSION_SEC;
    const token = `${exp}.${await sign(pw, exp)}`;
    return out({ ok: true }, 200, {
      "Set-Cookie": `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_SEC}; HttpOnly; Secure; SameSite=Strict`,
    });
  }

  if (path === "logout" && request.method === "POST") {
    return out({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
  }

  if (!(await isAdmin(request, pw))) return out({ error: "unauthorized" }, 401);

  if (path === "stats" && request.method === "GET") {
    return out(await st.report(url.searchParams.get("days") || "30"));
  }
  return out({ error: "not_found" }, 404);
}

async function isAdmin(request, pw) {
  const m = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d{1,12})\\.([0-9a-f]{64})`));
  if (!m) return false;
  if (parseInt(m[1], 10) < Date.now() / 1000) return false;
  return safeEqual(m[2], await sign(pw, m[1]));
}
async function sign(pw, exp) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode("ernow-admin:" + exp)));
}
async function sha256(s) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}
/* 길이·내용이 달라도 걸리는 시간이 같도록 해시끼리 비교 */
async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256("eq:" + a), sha256("eq:" + b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}
function hex(buf) {
  return [...new Uint8Array(buf)].map((v) => v.toString(16).padStart(2, "0")).join("");
}
