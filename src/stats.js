/**
 * 지금 응급실 — 익명 사용 통계 저장소 (Durable Object + SQLite)
 *
 * 저장하는 것: "언제(날짜·시) / 어떤 행동 / 분류값 2개 / 횟수" 뿐.
 * 저장하지 않는 것: IP, 기기 ID, 쿠키, 위치 좌표 등 개인을 가려낼 수 있는 값.
 * (로그인 실패 제한용으로 IP의 해시만 최대 15분 보관)
 */
import { DurableObject } from "cloudflare:workers";

const DAY_ROW_CAP = 20000;     // 하루에 새로 만들 수 있는 분류 조합 수 (도배 방지)
const KEEP_DAYS = 400;         // 이보다 오래된 통계는 지움
const MAX_FAILS = 5;           // 로그인 연속 실패 허용 횟수
const LOCK_MS = 15 * 60 * 1000;

export class Stats extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS c (
      day TEXT NOT NULL, hour INTEGER NOT NULL, ev TEXT NOT NULL,
      a TEXT NOT NULL DEFAULT '', b TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, hour, ev, a, b)) WITHOUT ROWID`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS fails (
      ip TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL)`);
    this.rows = { day: "", n: 0 };
  }

  /* 횟수 올리기 — items: [{ev, a, b, n}] */
  bump(items) {
    const { day, hour } = kstNow();
    if (this.rows.day !== day) {
      const r = this.sql.exec("SELECT COUNT(*) AS n FROM c WHERE day = ?", day).toArray()[0];
      this.rows = { day, n: r ? r.n : 0 };
    }
    for (const it of items || []) {
      const ev = String(it.ev || ""), a = String(it.a || ""), b = String(it.b || "");
      const inc = Math.max(1, Math.min(1000, parseInt(it.n, 10) || 1));
      if (!ev) continue;
      if (this.rows.n >= DAY_ROW_CAP) { // 한도 초과: 이미 있는 조합만 올림
        this.sql.exec("UPDATE c SET n = n + ? WHERE day = ? AND hour = ? AND ev = ? AND a = ? AND b = ?",
          inc, day, hour, ev, a, b);
        continue;
      }
      const r = this.sql.exec(
        `INSERT INTO c (day, hour, ev, a, b, n) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (day, hour, ev, a, b) DO UPDATE SET n = n + excluded.n RETURNING n`,
        day, hour, ev, a, b, inc).toArray()[0];
      if (r && r.n === inc) this.rows.n++;
    }
  }

  /* 관리자 화면용 집계 — 최근 days일 (오늘 포함, 한국 시간 기준) */
  report(days) {
    days = Math.max(1, Math.min(KEEP_DAYS, parseInt(days, 10) || 30));
    const today = kstNow().day;
    const dayList = [];
    for (let i = days - 1; i >= 0; i--) dayList.push(shiftDay(today, -i));
    const since = dayList[0];
    this.sql.exec("DELETE FROM c WHERE day < ?", shiftDay(today, -KEEP_DAYS));
    const q = (s, ...p) => this.sql.exec(s, ...p).toArray();
    return {
      today, since, days, dayList,
      daily: q("SELECT day, ev, SUM(n) AS n FROM c WHERE day >= ? GROUP BY day, ev", since),
      dailyNew: q("SELECT day, SUM(n) AS n FROM c WHERE day >= ? AND ev = 'visit' AND a = 'new' GROUP BY day", since),
      hourly: q("SELECT hour, SUM(n) AS n FROM c WHERE day >= ? AND ev = 'open' GROUP BY hour", since),
      dims: q(`SELECT ev, a, b, SUM(n) AS n FROM c WHERE day >= ? AND ev NOT IN ('api', 'upstream')
               GROUP BY ev, a, b ORDER BY n DESC LIMIT 1500`, since),
      api: q("SELECT day, ev, a, SUM(n) AS n FROM c WHERE day >= ? AND ev IN ('api', 'upstream') GROUP BY day, ev, a", since),
    };
  }

  /* 로그인 시도 제한: 잠겨 있으면 남은 분, 아니면 0 */
  loginLocked(ipKey) {
    const now = Date.now();
    this.sql.exec("DELETE FROM fails WHERE until < ?", now);
    const r = this.sql.exec("SELECT n, until FROM fails WHERE ip = ?", ipKey).toArray()[0];
    return r && r.n >= MAX_FAILS ? Math.max(1, Math.ceil((r.until - now) / 60000)) : 0;
  }
  loginFail(ipKey) {
    this.sql.exec(
      `INSERT INTO fails (ip, n, until) VALUES (?, 1, ?)
       ON CONFLICT (ip) DO UPDATE SET n = n + 1, until = excluded.until`,
      ipKey, Date.now() + LOCK_MS);
  }
  loginOk(ipKey) {
    this.sql.exec("DELETE FROM fails WHERE ip = ?", ipKey);
  }
}

function kstNow() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours() };
}
function shiftDay(day, delta) {
  return new Date(Date.parse(day + "T00:00:00Z") + delta * 86400000).toISOString().slice(0, 10);
}
