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
import { REGIONS } from "./regions.js";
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

    // ── 지역별 안내 페이지 (검색·AI 검색이 읽을 수 있는 글 형태) ──
    if (url.pathname === "/er" || url.pathname.startsWith("/er/")) return regionPage(request, url, env, ctx);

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


/* ════════════════════════════════════════════════════════════════
   지역별 안내 페이지  /er  ·  /er/<시도>/<시군구>
   검색엔진·AI 검색은 화면이 뜬 뒤 불러오는 목록을 읽지 못하므로,
   지역별 응급실 목록을 글로 담은 페이지를 서버에서 만들어 준다.
   - 빈 병상 수는 넣지 않는다 (오래된 숫자가 검색에 남으면 위험) → 실시간 화면으로 안내
   - 병원 목록(이름·등급·주소·전화)만 하루 1회 받아 24시간 캐시 → 공공데이터 호출 최소화
   ════════════════════════════════════════════════════════════════ */
const SITE = "https://er-now.119now.workers.dev";
const PAGE_TTL = 86400; // 24시간
const GWANGJU_GU = ["광산구", "남구", "동구", "북구", "서구"];
const SIDO_SHORT = {
  "서울특별시": "서울", "부산광역시": "부산", "대구광역시": "대구", "인천광역시": "인천", "대전광역시": "대전",
  "울산광역시": "울산", "세종특별자치시": "세종", "경기도": "경기", "강원특별자치도": "강원", "충청북도": "충북",
  "충청남도": "충남", "전북특별자치도": "전북", "전남광주통합특별시": "전남·광주", "경상북도": "경북",
  "경상남도": "경남", "제주특별자치도": "제주",
};
const guLabel = (gu, sido) => gu === "세종" ? "세종시"
  : (sido === "전남광주통합특별시" && GWANGJU_GU.includes(gu)) ? "광주 " + gu : gu;
// 검색 제목에 쓰는 지역 이름: 구는 "서울 강남구", 시·군은 "수원시"
const placeName = (s1, s2) => {
  const g = guLabel(s2, s1);
  return (/구$/.test(s2) && !g.startsWith("광주 ")) ? `${SIDO_SHORT[s1] || s1} ${g}` : g;
};
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const regionPath = (s1, s2) => `/er/${encodeURIComponent(s1)}/${encodeURIComponent(s2)}`;
const liveLink = (s1, s2) => `/?s1=${encodeURIComponent(s1)}&s2=${encodeURIComponent(s2)}&utm_source=seo`;

async function regionPage(request, url, env, ctx) {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method Not Allowed", { status: 405 });
  let parts;
  try { parts = url.pathname.split("/").filter(Boolean).slice(1).map(decodeURIComponent); }
  catch (e) { return htmlRes(notFoundHtml(), 404); }

  if (parts.length === 0) return htmlRes(regionIndexHtml(), 200, 3600);
  const [s1, s2] = parts;
  if (parts.length !== 2 || !REGIONS[s1] || !REGIONS[s1].includes(s2)) return htmlRes(notFoundHtml(), 404);

  const cacheKey = new Request(`https://cache.er-now/page/v1/${encodeURIComponent(s1)}/${encodeURIComponent(s2)}`);
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  let list = null;
  try { list = await fetchHospitalList(env, s1, s2); } catch (e) { list = null; }
  if (list) track(env, ctx, [{ ev: "upstream", a: "list", n: 1 }]);

  const res = htmlRes(regionHtml(s1, s2, list), 200, list ? 3600 : 0);
  if (list) { // 목록을 받았을 때만 24시간 보관 (실패한 화면은 보관하지 않음)
    const keep = new Response(res.clone().body, res);
    keep.headers.set("Cache-Control", `public, max-age=${PAGE_TTL}`);
    ctx.waitUntil(cache.put(cacheKey, keep));
  }
  return res;
}

/* 응급의료기관 목록 (이름·등급·주소·전화) — 지역당 호출 1회 */
async function fetchHospitalList(env, s1, s2) {
  if (!env.SERVICE_KEY) return null;
  let serviceKey = env.SERVICE_KEY.trim();
  if (serviceKey.includes("%")) { try { serviceKey = decodeURIComponent(serviceKey); } catch (e) {} }
  const p = new URLSearchParams({ serviceKey, Q0: s1, Q1: s2, pageNo: "1", numOfRows: "99" });
  const xml = await fetch(`${BASE}/getEgytListInfoInqire?${p}`).then((r) => r.text());
  const items = parseItems(xml);
  if (!items.length) return tag(xml, "resultCode") === "00" ? [] : null;
  const order = { "권역응급의료센터": 0, "지역응급의료센터": 1, "지역응급의료기관": 2 };
  return items.map((i) => ({
    name: i.dutyname || "",
    grade: i.dutyemclsname || "",
    addr: i.dutyaddr || "",
    tel: i.dutytel3 || i.dutytel1 || "",
  })).filter((h) => h.name)
    .sort((a, b) => (order[a.grade] ?? 9) - (order[b.grade] ?? 9) || a.name.localeCompare(b.name, "ko"));
}

function htmlRes(html, status = 200, maxAge = 0) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": maxAge ? `public, max-age=${maxAge}` : "no-store",
    },
  });
}

const PAGE_CSS = `
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:"IBM Plex Sans KR",system-ui,-apple-system,"Malgun Gothic",sans-serif;background:#F4F7F9;color:#101C2C;line-height:1.6;letter-spacing:-.01em;max-width:560px;margin:0 auto;padding:0 16px 110px}
a{color:#0F62E6}
.top{display:flex;align-items:center;gap:10px;padding:18px 0 6px}
.top img{width:36px;height:36px;border-radius:9px}
.top a{font-weight:700;color:#101C2C;text-decoration:none;font-size:1.05em}
h1{font-size:1.5em;line-height:1.3;margin:14px 0 8px}
h2{font-size:1.08em;margin:28px 0 10px}
p{color:#3D4D61;font-size:.95em}
.cta{display:block;margin:18px 0 6px;padding:16px;border-radius:14px;background:#E22330;color:#fff;font-weight:700;text-align:center;text-decoration:none;font-size:1.05em}
.hint{font-size:.82em;color:#5A6B80;text-align:center}
.h{background:#fff;border:1px solid #E3E9EF;border-radius:14px;padding:14px 16px;margin-bottom:10px}
.h b{display:block;font-size:1.02em}
.h .g{display:inline-block;font-size:.76em;font-weight:600;color:#0B4DB5;background:#EDF4FF;border-radius:6px;padding:1px 8px;margin:4px 0}
.h span{display:block;font-size:.88em;color:#5A6B80}
.h a{display:inline-block;margin-top:6px;font-weight:600;text-decoration:none}
.links{display:flex;flex-wrap:wrap;gap:8px}
.links a{background:#fff;border:1px solid #E3E9EF;border-radius:999px;padding:6px 12px;font-size:.88em;text-decoration:none;color:#101C2C}
details{background:#fff;border:1px solid #E3E9EF;border-radius:12px;padding:12px 14px;margin-bottom:8px;font-size:.92em}
summary{font-weight:600;cursor:pointer}
details p{margin-top:6px}
.src{font-size:.78em;color:#8A99AB;margin-top:26px}
.sos{position:fixed;left:0;right:0;bottom:0;padding:12px 16px 16px;background:linear-gradient(transparent,#F4F7F9 35%)}
.sos a{display:block;max-width:528px;margin:0 auto;padding:14px;border-radius:14px;background:#101C2C;color:#fff;font-weight:700;text-align:center;text-decoration:none}
`;

function pageShell({ title, desc, path, body, jsonld }) {
  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${SITE}${path}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="지금 응급실">
<meta property="og:locale" content="ko_KR">
<meta property="og:url" content="${SITE}${path}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${SITE}/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#101C2C">
<link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
${jsonld ? `<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, "\\u003c")}</script>` : ""}
<style>${PAGE_CSS}</style>
</head>
<body>
<div class="top"><img src="/icons/icon-192.png" alt="" width="36" height="36"><a href="/">지금 응급실</a></div>
${body}
<p class="src">데이터: 국립중앙의료원 전국 응급의료기관 정보 조회 서비스(공공데이터포털). 개인이 공공데이터로 만든 비공식 서비스이며 참고용입니다. 병원 정보는 하루 한 번 갱신되어 실제와 다를 수 있으니 방문 전 전화로 확인하세요.</p>
<div class="sos"><a href="tel:119">📞 생명이 위급하면 즉시 119</a></div>
</body>
</html>`;
}

function regionHtml(s1, s2, list) {
  const place = placeName(s1, s2);
  const full = `${s1} ${guLabel(s2, s1)}`;
  const n = list ? list.length : 0;
  const title = `${place} 응급실 — 지금 갈 수 있는 곳, 실시간 빈 병상 확인 | 지금 응급실`;
  const desc = list && n
    ? `${full} 응급실 ${n}곳의 이름·주소·전화번호와 실시간 빈 병상 확인 방법. 소아 진료, 출산·조산(신생아 중환자실) 가능한 병원도 무료로 바로 확인하세요.`
    : `${full} 응급실의 실시간 빈 병상을 무료로 확인하세요. 소아 진료, 출산·조산(신생아 중환자실) 가능한 병원까지 안내합니다.`;

  const hospitals = !list
    ? `<p>병원 목록을 잠시 불러오지 못했어요. 아래 실시간 화면에서 바로 확인할 수 있습니다.</p>`
    : !n
      ? `<p>${esc(full)}에는 등록된 응급의료기관이 없어요. 실시간 화면에서 가까운 인근 지역 응급실을 함께 찾아 드립니다.</p>`
      : list.map((h) => `<div class="h"><b>${esc(h.name)}</b>${h.grade ? `<span class="g">${esc(h.grade)}</span>` : ""}${h.addr ? `<span>${esc(h.addr)}</span>` : ""}${h.tel ? `<a href="tel:${esc(h.tel.replace(/[^0-9+]/g, ""))}">응급실 전화 ${esc(h.tel)}</a>` : ""}</div>`).join("\n");

  const siblings = REGIONS[s1].filter((g) => g !== s2)
    .map((g) => `<a href="${regionPath(s1, g)}">${esc(guLabel(g, s1))} 응급실</a>`).join("");

  const body = `
<h1>${esc(place)} 응급실, 지금 갈 수 있는 곳</h1>
<p>${esc(full)}의 응급실${n ? ` ${n}곳` : ""}을 정리했습니다. 응급실은 병상이 차면 환자를 받지 못할 수 있어서, 출발 전에 <strong>지금 빈 병상이 있는지</strong> 확인하는 것이 중요합니다.</p>
<a class="cta" href="${liveLink(s1, s2)}">${esc(place)} 응급실 실시간 빈 병상 보기</a>
<p class="hint">설치·가입 없이 무료 · 소아 / 출산·조산 / 중증 상황별로 골라 볼 수 있어요</p>

<h2>${esc(full)} 응급실 목록</h2>
${hospitals}

<h2>자주 묻는 질문</h2>
<details open><summary>${esc(place)}에서 지금 갈 수 있는 응급실은 어떻게 확인하나요?</summary><p>위의 '실시간 빈 병상 보기'를 누르면 ${esc(full)} 응급실의 현재 빈 병상 수를 바로 볼 수 있습니다. 병상이 없으면 인근 지역 응급실까지 넓혀서 찾아 드립니다.</p></details>
<details><summary>아이가 아플 때 갈 수 있는 소아 응급실도 알 수 있나요?</summary><p>실시간 화면에서 '소아'를 선택하면 소아 진료가 가능한 응급실을 먼저 보여 줍니다. 병원이 소아 응급진료 불가를 공지한 경우에도 표시됩니다.</p></details>
<details><summary>출산·조산이나 신생아 중환자실(NICU)도 확인되나요?</summary><p>'출산' 상황을 선택하면 분만 가능 여부와 신생아 중환자실 빈자리, 인큐베이터 보유 여부를 함께 볼 수 있습니다.</p></details>
<details><summary>빈 병상 정보는 정확한가요?</summary><p>국립중앙의료원 공공데이터를 그대로 보여 줍니다. 각 병원이 입력한 시점 기준이라 실제와 다를 수 있으니, 출발 전에 꼭 병원에 전화로 확인하세요. 생명이 위급하면 먼저 119에 연락하세요.</p></details>

<h2>${esc(SIDO_SHORT[s1] || s1)} 다른 지역 응급실</h2>
<div class="links">${siblings}<a href="/er">전국 지역 보기</a></div>`;

  const jsonld = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebPage", name: title, url: SITE + regionPath(s1, s2), inLanguage: "ko", description: desc, isPartOf: { "@type": "WebSite", name: "지금 응급실", url: SITE + "/" } },
      ...(list && n ? [{
        "@type": "ItemList", name: `${full} 응급실 목록`,
        itemListElement: list.map((h, i) => ({ "@type": "ListItem", position: i + 1, item: { "@type": "Hospital", name: h.name, address: h.addr || undefined, telephone: h.tel || undefined } })),
      }] : []),
    ],
  };
  return pageShell({ title, desc, path: regionPath(s1, s2), body, jsonld });
}

function regionIndexHtml() {
  const title = "전국 지역별 응급실 — 실시간 빈 병상 확인 | 지금 응급실";
  const desc = "전국 시·군·구별 응급실 목록과 실시간 빈 병상 확인. 우리 동네를 골라 지금 갈 수 있는 응급실을 무료로 확인하세요.";
  const body = `
<h1>전국 지역별 응급실</h1>
<p>우리 동네를 고르면 그 지역 응급실 목록과 실시간 빈 병상 확인 화면으로 이동합니다.</p>
<a class="cta" href="/?utm_source=seo">내 주변 응급실 실시간으로 보기</a>
${Object.keys(REGIONS).map((s1) => `<h2>${esc(s1)}</h2><div class="links">${REGIONS[s1].map((g) => `<a href="${regionPath(s1, g)}">${esc(guLabel(g, s1))}</a>`).join("")}</div>`).join("\n")}`;
  return pageShell({ title, desc, path: "/er", body, jsonld: null });
}

function notFoundHtml() {
  return pageShell({
    title: "페이지를 찾을 수 없어요 | 지금 응급실", desc: "요청한 지역을 찾을 수 없습니다.", path: "/er",
    body: `<h1>지역을 찾을 수 없어요</h1><p>주소가 바뀌었거나 잘못 입력된 것 같아요.</p><a class="cta" href="/er">전국 지역에서 고르기</a>`, jsonld: null,
  });
}
