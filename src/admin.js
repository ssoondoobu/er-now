/* 지금 응급실 — 관리자 화면 (/admin)
   주의: 이 파일의 HTML 안에서는 백틱과 달러-중괄호를 쓰지 않는다 (바깥 템플릿 문자열과 충돌). */
export const ADMIN_HTML = String.raw`<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>지금 응급실 · 관리자</title>
<style>
  :root{
    color-scheme: light;
    --bg:#f4f5f7; --card:#fcfcfb; --ink:#0b0b0b; --sub:#52514e; --muted:#8a8985; --line:#e3e3df;
    --bar:#2a78d6; --bar-soft:#d6e6f8; --bad:#c0392b; --ok:#1c7c3c;
  }
  @media (prefers-color-scheme: dark){
    :root{
      color-scheme: dark;
      --bg:#111110; --card:#1a1a19; --ink:#f0efec; --sub:#c3c2b7; --muted:#8a8985; --line:#30302d;
      --bar:#3987e5; --bar-soft:#1f3552; --bad:#ff8d7e; --ok:#6fd08c;
    }
  }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Apple SD Gothic Neo","Malgun Gothic",sans-serif}
  button,select,input{font:inherit;color:inherit}
  .wrap{max-width:1080px;margin:0 auto;padding:16px}
  header{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:14px}
  header h1{font-size:1.15em;margin:0;flex:1;min-width:180px}
  select,.btn{background:var(--card);border:1px solid var(--line);border-radius:9px;padding:7px 11px;cursor:pointer}
  .btn.pri{background:var(--bar);border-color:var(--bar);color:#fff;font-weight:700}
  .note{font-size:.84em;color:var(--sub)}
  .grid{display:grid;gap:12px}
  .kpis{grid-template-columns:repeat(auto-fill,minmax(150px,1fr));margin-bottom:12px}
  .two{grid-template-columns:repeat(auto-fit,minmax(300px,1fr));margin-bottom:12px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:13px;padding:14px;min-width:0}
  .card h2{font-size:.95em;margin:0 0 2px}
  .card .cap{font-size:.8em;color:var(--sub);margin:0 0 10px}
  .kpi .k{font-size:.8em;color:var(--sub)}
  .kpi .v{font-size:1.7em;font-weight:700;line-height:1.25;font-variant-numeric:tabular-nums}
  .kpi .s{font-size:.78em;color:var(--muted)}
  /* 세로 막대 */
  .vbars{display:flex;align-items:flex-end;gap:2px;height:150px;border-bottom:1px solid var(--line)}
  .vbars .col{flex:1;min-width:0;height:100%;display:flex;align-items:flex-end;cursor:default}
  .vbars .bar{width:100%;background:var(--bar);border-radius:4px 4px 0 0;min-height:0}
  .vbars .col:hover .bar{filter:brightness(1.15)}
  .vbars .col.zero .bar{height:2px !important;background:var(--line);border-radius:0}
  .xax{display:flex;gap:2px;margin-top:4px}
  .xax span{flex:1;min-width:0;font-size:.68em;color:var(--muted);text-align:center;white-space:nowrap;overflow:visible}
  .peak{font-size:.8em;color:var(--sub);margin-top:8px}
  /* 가로 막대 목록 */
  .hrow{display:grid;grid-template-columns:minmax(90px,38%) 1fr auto;gap:8px;align-items:center;padding:4px 0;font-size:.9em}
  .hrow .l{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .hrow .t{height:10px;background:transparent}
  .hrow .f{height:10px;background:var(--bar);border-radius:0 4px 4px 0;min-width:2px}
  .hrow .n{font-variant-numeric:tabular-nums;color:var(--sub);font-size:.92em;white-space:nowrap}
  .empty{color:var(--muted);font-size:.88em;padding:8px 0}
  table{width:100%;border-collapse:collapse;font-size:.86em}
  th,td{padding:6px 8px;border-bottom:1px solid var(--line);text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  th:first-child,td:first-child{text-align:left}
  th{color:var(--sub);font-weight:600}
  .scroll{overflow-x:auto}
  details summary{cursor:pointer;color:var(--sub);font-size:.86em;margin-top:10px}
  #tip{position:fixed;z-index:9;pointer-events:none;background:var(--ink);color:var(--card);font-size:.8em;padding:5px 8px;border-radius:7px;display:none;white-space:nowrap}
  /* 로그인 */
  #login{max-width:340px;margin:12vh auto 0}
  #login input{width:100%;padding:11px;border:1px solid var(--line);border-radius:9px;background:var(--card);margin:10px 0}
  #login .btn{width:100%;padding:11px}
  #msg{color:var(--bad);font-size:.88em;min-height:1.4em;margin-top:8px}
  label.chk{display:flex;gap:6px;align-items:center;font-size:.84em;color:var(--sub);cursor:pointer}
  [hidden]{display:none !important}
</style>
</head>
<body>
<div id="tip"></div>

<div class="wrap" id="login" hidden>
  <div class="card">
    <h2>지금 응급실 · 관리자</h2>
    <p class="cap">관리자 비밀번호를 입력하세요.</p>
    <form id="f">
      <input id="pw" type="password" autocomplete="current-password" placeholder="비밀번호" aria-label="비밀번호" required>
      <button class="btn pri" type="submit">들어가기</button>
    </form>
    <div id="msg" role="alert"></div>
  </div>
</div>

<div class="wrap" id="app" hidden>
  <header>
    <h1>지금 응급실 · 사용 현황</h1>
    <label class="chk"><input type="checkbox" id="notrack"> 이 브라우저의 내 방문은 통계에서 빼기</label>
    <select id="days" aria-label="기간">
      <option value="7">최근 7일</option>
      <option value="30" selected>최근 30일</option>
      <option value="90">최근 90일</option>
    </select>
    <button class="btn" id="reload">새로고침</button>
    <button class="btn" id="logout">로그아웃</button>
  </header>

  <section class="grid kpis" id="kpis"></section>

  <section class="grid two">
    <div class="card">
      <h2>일별 방문자</h2>
      <p class="cap">하루에 한 번이라도 연 브라우저 수 (한국 시간 기준)</p>
      <div id="c-daily"></div>
      <details><summary>표로 보기</summary><div class="scroll" id="t-daily"></div></details>
    </div>
    <div class="card">
      <h2>시간대별 이용</h2>
      <p class="cap">몇 시에 화면이 열렸나 (기간 합계)</p>
      <div id="c-hour"></div>
      <h2 style="margin-top:16px">요일별 방문자</h2>
      <p class="cap">요일별 하루 평균</p>
      <div id="c-week"></div>
    </div>
  </section>

  <section class="grid two">
    <div class="card"><h2>어떤 상황으로 찾았나</h2><p class="cap">상황 버튼을 누른 횟수 (처음 화면인 "일반 응급"은 다시 누를 때만 집계)</p><div id="l-mode"></div></div>
    <div class="card"><h2>조회한 지역</h2><p class="cap">응급실 목록을 불러온 횟수</p><div id="l-region"></div></div>
  </section>

  <section class="grid two">
    <div class="card"><h2>병원별 행동</h2><p class="cap">전화 · 가기 · 길찾기 · 공유를 누른 횟수</p><div class="scroll" id="t-hosp"></div></div>
    <div class="card"><h2>기능 사용</h2><p class="cap">기간 합계</p><div id="l-feat"></div></div>
  </section>

  <section class="grid two">
    <div class="card"><h2>어디서 들어왔나</h2><p class="cap">하루 첫 방문 기준 유입 경로</p><div id="l-ref"></div></div>
    <div class="card"><h2>다시 오는가</h2><p class="cap">방문한 날이 첫 방문에서 얼마나 지났나</p><div id="l-ret"></div>
      <h2 style="margin-top:16px">기기</h2><p class="cap">화면 열림 기준</p><div id="l-dev"></div></div>
  </section>

  <section class="grid two">
    <div class="card">
      <h2>서버 · 공공데이터 호출</h2>
      <p class="cap">공공데이터포털 일일 한도 관리용. 캐시가 맞으면 포털을 다시 부르지 않아요.</p>
      <div class="scroll" id="t-api"></div>
    </div>
    <div class="card">
      <h2>이 통계가 세는 방식</h2>
      <p class="note">개인을 가려낼 수 있는 값(IP, 기기 ID, 위치 좌표)은 저장하지 않고 횟수만 셉니다. 그래서 "방문자"는 브라우저 기준이고, 한 사람이 어떤 순서로 눌렀는지 같은 개인별 경로는 볼 수 없어요. 브라우저 저장소를 지우거나 시크릿 창으로 열면 새 방문으로 잡힙니다.</p>
    </div>
  </section>
  <p class="note" id="stamp"></p>
</div>

<script>
(function(){
  "use strict";
  var $ = function(id){ return document.getElementById(id); };
  var esc = function(s){ return String(s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); };
  var fmt = function(n){ return (Math.round(n * 10) / 10).toLocaleString("ko-KR"); };
  var pct = function(a, b){ return b ? Math.round(a / b * 100) + "%" : "–"; };
  var sum = function(arr){ return arr.reduce(function(x, y){ return x + y; }, 0); };

  var MODE = { general:"일반 응급", child:"아이가 아파요", birth:"출산 임박", critical:"중증 의심" };
  var SUB = { term:"만삭", preterm:"조산(37주 전)", all:"전체", stroke:"뇌졸중", mi:"심근경색", trauma:"중증외상", burn:"화상", dialysis:"투석", endoscopy:"내시경" };
  var GAP = { "new":"첫 방문", "d1":"하루 만에", "d2-6":"2~6일 만에", "d7-29":"1~4주 만에", "d30+":"한 달 넘어서" };
  var DEV = { mobile:"휴대폰", tablet:"태블릿", desktop:"PC" };
  var OS = { android:"안드로이드", ios:"아이폰·아이패드", windows:"윈도우", mac:"맥", other:"기타" };
  var REF = { direct:"직접 입력·북마크", homescreen:"홈 화면 아이콘", kakaotalk:"카카오톡", instagram:"인스타그램", "naver-app":"네이버 앱", facebook:"페이스북" };
  var WEEK = ["일","월","화","수","목","금","토"];

  /* ── 툴팁 ── */
  var tip = $("tip");
  document.addEventListener("mousemove", function(e){
    var t = e.target.closest ? e.target.closest("[data-tip]") : null;
    if (!t){ tip.style.display = "none"; return; }
    tip.textContent = t.getAttribute("data-tip");
    tip.style.display = "block";
    var x = Math.min(e.clientX + 12, window.innerWidth - tip.offsetWidth - 8);
    tip.style.left = Math.max(8, x) + "px";
    tip.style.top = Math.max(8, e.clientY - 34) + "px";
  });

  /* ── 그리기 도우미 ── */
  function vbars(el, items, every){
    var max = Math.max.apply(null, items.map(function(i){ return i.v; }).concat([1]));
    if (!sum(items.map(function(i){ return i.v; }))){ el.innerHTML = '<div class="empty">아직 쌓인 기록이 없어요.</div>'; return; }
    var cols = items.map(function(i){
      var h = Math.max(i.v ? 2 : 0, Math.round(i.v / max * 100));
      return '<div class="col' + (i.v ? "" : " zero") + '" data-tip="' + esc(i.tip) + '" tabindex="0" aria-label="' + esc(i.tip) + '"><div class="bar" style="height:' + h + '%"></div></div>';
    }).join("");
    var xs = items.map(function(i, n){ return "<span>" + ((n % every === 0) ? esc(i.x) : "") + "</span>"; }).join("");
    var top = items.reduce(function(a, b){ return b.v > a.v ? b : a; });
    el.innerHTML = '<div class="vbars" role="img" aria-label="막대 그래프">' + cols + '</div><div class="xax">' + xs + '</div><div class="peak">가장 많은 때: ' + esc(top.tip) + '</div>';
  }
  function hlist(el, rows, limit){
    rows = rows.filter(function(r){ return r.n > 0; }).sort(function(a, b){ return b.n - a.n; });
    if (!rows.length){ el.innerHTML = '<div class="empty">아직 쌓인 기록이 없어요.</div>'; return; }
    var total = sum(rows.map(function(r){ return r.n; })), max = rows[0].n;
    var shown = rows.slice(0, limit || 12), rest = rows.slice(limit || 12);
    if (rest.length) shown.push({ label: "그 외 " + rest.length + "개", n: sum(rest.map(function(r){ return r.n; })), other: true });
    el.innerHTML = shown.map(function(r){
      var w = Math.max(1, Math.round(Math.min(r.n, max) / max * 100));
      return '<div class="hrow" data-tip="' + esc(r.label + " · " + fmt(r.n) + "회 (" + pct(r.n, total) + ")") + '"><span class="l">' + esc(r.label) + '</span><span class="t"><div class="f" style="width:' + w + '%' + (r.other ? ";opacity:.45" : "") + '"></div></span><span class="n">' + fmt(r.n) + " · " + pct(r.n, total) + '</span></div>';
    }).join("");
  }
  function table(el, head, rows){
    if (!rows.length){ el.innerHTML = '<div class="empty">아직 쌓인 기록이 없어요.</div>'; return; }
    el.innerHTML = "<table><thead><tr>" + head.map(function(h){ return "<th>" + esc(h) + "</th>"; }).join("") + "</tr></thead><tbody>" +
      rows.map(function(r){ return "<tr>" + r.map(function(c){ return "<td>" + esc(c) + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody></table>";
  }
  function group(dims, ev, keyFn){
    var m = {};
    dims.forEach(function(d){
      if (d.ev !== ev) return;
      var k = keyFn(d); if (k == null) return;
      m[k] = (m[k] || 0) + d.n;
    });
    return Object.keys(m).map(function(k){ return { label: k, n: m[k] }; });
  }

  /* ── 화면 채우기 ── */
  function render(r){
    var by = {}; // day → ev → n
    r.daily.forEach(function(d){ (by[d.day] = by[d.day] || {})[d.ev] = d.n; });
    var newBy = {}; r.dailyNew.forEach(function(d){ newBy[d.day] = d.n; });
    var g = function(day, ev){ return (by[day] && by[day][ev]) || 0; };
    var tot = function(ev){ return sum(r.dayList.map(function(d){ return g(d, ev); })); };
    var md = function(day){ return Number(day.slice(5, 7)) + "/" + Number(day.slice(8, 10)); };
    var wd = function(day){ return new Date(day + "T00:00:00Z").getUTCDay(); };

    var visits = tot("visit"), news = sum(r.dayList.map(function(d){ return newBy[d] || 0; }));
    var opens = tot("open"), calls = tot("call"), gos = tot("go") + tot("map"), shares = tot("share"), sos = tot("sos");
    var yday = r.dayList.length > 1 ? r.dayList[r.dayList.length - 2] : null;
    var kpi = function(k, v, s){ return '<div class="card kpi"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div><div class="s">' + esc(s) + "</div></div>"; };
    $("kpis").innerHTML = [
      kpi("오늘 방문자", fmt(g(r.today, "visit")), yday ? "어제 " + fmt(g(yday, "visit")) : ""),
      kpi("일별 방문자 합계", fmt(visits), "하루 평균 " + fmt(visits / r.days)),
      kpi("첫 방문 비율", pct(news, visits), "첫 방문 " + fmt(news) + " · 재방문 " + fmt(visits - news)),
      kpi("화면 열림", fmt(opens), visits ? "방문 한 번에 " + fmt(opens / visits) + "번" : ""),
      kpi("병원 전화", fmt(calls), visits ? "방문 100번에 " + fmt(calls / visits * 100) + "번" : ""),
      kpi("가기 · 길찾기", fmt(gos), visits ? "방문 100번에 " + fmt(gos / visits * 100) + "번" : ""),
      kpi("공유", fmt(shares), visits ? "방문 100번에 " + fmt(shares / visits * 100) + "번" : ""),
      kpi("119 누름", fmt(sos), "")
    ].join("");

    var n = r.dayList.length;
    vbars($("c-daily"), r.dayList.map(function(d){
      var v = g(d, "visit");
      return { x: md(d), v: v, tip: md(d) + "(" + WEEK[wd(d)] + ") 방문자 " + fmt(v) + " · 첫 방문 " + fmt(newBy[d] || 0) };
    }), n <= 10 ? 1 : n <= 31 ? 5 : 14);

    table($("t-daily"), ["날짜","방문자","첫 방문","화면 열림","지역 조회","전화","가기","공유","119"],
      r.dayList.slice().reverse().map(function(d){
        return [d + " " + WEEK[wd(d)], fmt(g(d,"visit")), fmt(newBy[d] || 0), fmt(g(d,"open")), fmt(g(d,"view")), fmt(g(d,"call")), fmt(g(d,"go")), fmt(g(d,"share")), fmt(g(d,"sos"))];
      }));

    var hours = []; for (var h = 0; h < 24; h++) hours.push(0);
    r.hourly.forEach(function(x){ hours[x.hour] = x.n; });
    vbars($("c-hour"), hours.map(function(v, i){ return { x: i + "시", v: v, tip: i + "시대 화면 열림 " + fmt(v) }; }), 3);

    var ws = [0,0,0,0,0,0,0], wn = [0,0,0,0,0,0,0];
    r.dayList.forEach(function(d){ ws[wd(d)] += g(d, "visit"); wn[wd(d)]++; });
    vbars($("c-week"), [1,2,3,4,5,6,0].map(function(i){
      var avg = wn[i] ? ws[i] / wn[i] : 0;
      return { x: WEEK[i], v: avg, tip: WEEK[i] + "요일 하루 평균 " + fmt(avg) + "명" };
    }), 1);

    hlist($("l-mode"), group(r.dims, "mode", function(d){
      return (MODE[d.a] || d.a) + (d.b ? " › " + (SUB[d.b] || d.b) : "");
    }));
    hlist($("l-region"), group(r.dims, "view", function(d){ return d.a.replace("|", " ") + (d.b === "demo" ? " (데모)" : ""); }), 15);
    hlist($("l-ref"), group(r.dims, "visit", function(d){ return REF[d.b] || d.b; }));
    hlist($("l-ret"), group(r.dims, "visit", function(d){ return GAP[d.a] || d.a; }));
    hlist($("l-dev"), group(r.dims, "open", function(d){ return (DEV[d.a] || d.a) + " · " + (OS[d.b] || d.b); }));

    var feat = [];
    var one = function(label, ev, test){
      var v = 0; r.dims.forEach(function(d){ if (d.ev === ev && (!test || test(d))) v += d.n; });
      feat.push({ label: label, n: v });
    };
    one("병원 전화", "call"); one("가기(안내 열기)", "go"); one("길찾기 열기", "map"); one("공유", "share"); one("119 누름", "sos");
    one("내 위치 사용", "locate", function(d){ return d.a === "ok"; });
    one("내 위치 거부·실패", "locate", function(d){ return d.a === "denied"; });
    one("자리 알림 켬", "bell", function(d){ return d.a === "on"; });
    one("큰 글씨 켬", "set", function(d){ return d.a === "big" && d.b === "on"; });
    one("어두운 화면 켬", "set", function(d){ return d.a === "dark" && d.b === "on"; });
    one("여행지 빠른 이동", "trip"); one("새로고침", "refresh");
    hlist($("l-feat"), feat, 20);

    var hosp = {};
    r.dims.forEach(function(d){
      if (["call","go","map","share"].indexOf(d.ev) < 0) return;
      var o = hosp[d.a] = hosp[d.a] || { name: "", call: 0, go: 0, map: 0, share: 0 };
      if (d.b && !o.name) o.name = d.b;
      o[d.ev] += d.n;
    });
    var hrows = Object.keys(hosp).map(function(k){ var o = hosp[k]; o.id = k; o.t = o.call + o.go + o.map + o.share; return o; })
      .sort(function(a, b){ return b.t - a.t; }).slice(0, 15);
    table($("t-hosp"), ["병원","전화","가기","길찾기","공유"], hrows.map(function(o){
      return [o.name || o.id, fmt(o.call), fmt(o.go), fmt(o.map), fmt(o.share)];
    }));

    var api = {};
    r.api.forEach(function(x){ (api[x.day] = api[x.day] || {})[x.ev + ":" + x.a] = x.n; });
    var arows = r.dayList.slice().reverse().slice(0, 14).filter(function(d){ return api[d]; }).map(function(d){
      var a = api[d], hit = a["api:HIT"] || 0, miss = a["api:MISS"] || 0, err = a["api:ERR"] || 0;
      return [md(d), fmt(hit + miss + err), pct(hit, hit + miss + err), fmt(err), fmt(a["upstream:beds"] || 0), fmt(a["upstream:msgs"] || 0)];
    });
    table($("t-api"), ["날짜","목록 요청","캐시 적중","오류","병상 API 호출","공지 API 호출"], arows);

    $("stamp").textContent = r.since + " ~ " + r.today + " · " + new Date().toLocaleTimeString("ko-KR") + " 기준";
  }

  /* ── 로그인·불러오기 ── */
  function show(app){ $("app").hidden = !app; $("login").hidden = app; if (!app) $("pw").focus(); }
  function call(path, opt){
    opt = opt || {}; opt.credentials = "same-origin";
    return fetch("/api/admin/" + path, opt).then(function(res){
      return res.json().catch(function(){ return {}; }).then(function(j){ return { status: res.status, body: j }; });
    });
  }
  function load(){
    return call("stats?days=" + encodeURIComponent($("days").value)).then(function(r){
      if (r.status === 401){ show(false); return; }
      if (r.status !== 200){ show(false); $("msg").textContent = r.body.message || "불러오지 못했어요 (" + r.status + ")"; return; }
      show(true); render(r.body);
    }).catch(function(){ show(false); $("msg").textContent = "서버에 연결하지 못했어요."; });
  }
  $("f").addEventListener("submit", function(e){
    e.preventDefault();
    $("msg").textContent = "";
    call("login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: $("pw").value }) })
      .then(function(r){
        $("pw").value = "";
        if (r.status !== 200){ $("msg").textContent = r.body.message || "로그인하지 못했어요."; return; }
        try { if (localStorage.getItem("ernow:notrack") === null) localStorage.setItem("ernow:notrack", "1"); } catch(e2) {}
        syncNoTrack();
        load();
      }).catch(function(){ $("msg").textContent = "서버에 연결하지 못했어요."; });
  });
  function syncNoTrack(){ try { $("notrack").checked = localStorage.getItem("ernow:notrack") === "1"; } catch(e) {} }
  $("notrack").addEventListener("change", function(){
    try { localStorage.setItem("ernow:notrack", $("notrack").checked ? "1" : "0"); } catch(e) {}
  });
  $("days").addEventListener("change", load);
  $("reload").addEventListener("click", load);
  $("logout").addEventListener("click", function(){ call("logout", { method: "POST" }).then(function(){ show(false); }); });
  syncNoTrack();
  load();
})();
</script>
</body>
</html>`;
