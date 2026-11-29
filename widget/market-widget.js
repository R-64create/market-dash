// マーケット一覧ウィジェット（iPhone / Scriptable 用）
// 中サイズ：ナスダック100先物・S&P500先物・ダウ先物・ビットコイン・VIX・Fear&Greed
//           （週末は先物の段がサンデー4銘柄に入れ替わる）
// 大サイズ：上に加えてサンデー4銘柄（ナス・ダウ・ゴールド・オイル）とプットコールレシオ
// 小サイズ：ナスダック100先物・VIX・Fear&Greed
// ウィジェットをタップするとダッシュボード（Streamlit）が開く

// ▼ ダッシュボードのURL（〇〇.streamlit.app）に書き換える
const APP_URL = "https://ここを自分のアプリのURLに.streamlit.app";

const C = {
  bg: new Color("#0e1117"), card: new Color("#161b26"), ink: new Color("#eef1f6"),
  muted: new Color("#8a93a6"), up: new Color("#2fb36b"), down: new Color("#e5484d"),
};
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

// ───────── データ取得 ─────────
// URLの末尾に毎回ちがう数字を付けて、古い保存データ（キャッシュ）が返ってこないようにする
const fresh = (url) => url + (url.includes("?") ? "&" : "?") + "_=" + Date.now();

async function getJSON(url, headers = {}) {
  const r = new Request(fresh(url));
  r.headers = Object.assign({ "User-Agent": UA, "Accept": "application/json", "Cache-Control": "no-cache" }, headers);
  r.timeoutInterval = 15;
  return await r.loadJSON();
}

// 前日比は「前の通常取引日の終値」と比べる（感謝祭などの短縮取引日は出来高が少ないので飛ばす）
async function quote(sym) {
  const j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1mo&interval=1d`);
  const res = j.chart.result[0];
  const q = res.indicators.quote[0];
  const rows = res.timestamp.map((t, i) => ({ c: q.close[i], v: q.volume[i] || 0 })).filter(r => r.c != null);
  const last = res.meta.regularMarketPrice ?? rows[rows.length - 1].c;
  let past = rows.slice(0, -1);
  const isCrypto = sym.endsWith("-USD");
  if (!isCrypto) {
    const vols = past.map(r => r.v).filter(v => v > 0).sort((a, b) => a - b);
    const med = vols.length ? vols[Math.floor(vols.length / 2)] : 0;
    if (med > 0) past = past.filter(r => r.v >= med * 0.4);
  }
  const prev = past.length ? past[past.length - 1].c : last;
  return { last, chg: last - prev, pct: (last / prev - 1) * 100 };
}

async function fearGreed() {
  const j = await getJSON("https://production.dataviz.cnn.io/index/fearandgreed/graphdata/",
    { "Referer": "https://edition.cnn.com/", "Origin": "https://edition.cnn.com" });
  const fg = j.fear_and_greed;
  return { score: Math.round(fg.score), rating: fg.rating, prev: Math.round(fg.previous_close) };
}

async function putCall() {
  // CBOEの日次統計：今日から過去へさかのぼって最新の営業日を探す
  const d = new Date();
  for (let i = 0; i < 10; i++) {
    const ny = new Date(d.getTime() - i * 86400000 - 5 * 3600000);
    const wd = ny.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const day = ny.toISOString().slice(0, 10);
    try {
      const j = await getJSON(`https://cdn.cboe.com/data/us/options/market_statistics/daily/${day}_daily_options`);
      const m = {};
      (j.ratios || []).forEach(x => m[x.name] = parseFloat(x.value));
      if (m["TOTAL PUT/CALL RATIO"]) return { day, total: m["TOTAL PUT/CALL RATIO"], equity: m["EQUITY PUT/CALL RATIO"] };
    } catch (e) { /* その日はデータなし */ }
  }
  return null;
}

// サンデー銘柄（IG証券の週末CFD）。IGの公開価格ページから売値・買値・前日比を読む
const SUNDAY = [
  { name: "サンデーナス", url: "https://www.ig.com/en/indices/markets-indices/weekend-us-tech-100-e1", digits: 0 },
  { name: "サンデーダウ", url: "https://www.ig.com/en/indices/markets-indices/weekend-wall-street", digits: 0 },
  { name: "サンデー金", url: "https://www.ig.com/en/indices/markets-indices/weekend-gold", digits: 1 },
  { name: "サンデー原油", url: "https://www.ig.com/en/indices/markets-indices/weekend-oil---us-crude", digits: 2, scale: 0.01 }, // IGはセント表示→ドルに
];
async function sunday(m) {
  const r = new Request(fresh(m.url));
  r.headers = { "User-Agent": UA, "Accept": "text/html", "Accept-Language": "en", "Cache-Control": "no-cache", "Pragma": "no-cache" };
  r.timeoutInterval = 15;
  const html = await r.loadString();
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
  const mt = text.match(/SELL\s*([\d,.]+)\s*BUY\s*([\d,.]+)\s*([+\-]?[\d,.]+)\s*\(\s*([+\-]?[\d.]+)\s*%\s*\)/i);
  if (!mt) throw new Error("価格が見つからない");
  const num = (x) => parseFloat(x.replace(/,/g, ""));
  const k = m.scale || 1;
  const last = (num(mt[1]) + num(mt[2])) / 2 * k;
  return { last, chg: num(mt[3]) * k, pct: num(mt[4]) };
}
// IGの週末取引時間（日本時間 土曜6:00〜月曜6:40）かどうか
function isWeekend() {
  const jst = new Date(Date.now() + 9 * 3600000);
  const d = jst.getUTCDay(), hm = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  return (d === 6 && hm >= 360) || d === 0 || (d === 1 && hm < 400);
}

async function safe(p) { try { return await p; } catch (e) { return null; } }

// ───────── 表示 ─────────
const RATING_JA = { "extreme fear": "極度の恐怖", "fear": "恐怖", "neutral": "中立", "greed": "強欲", "extreme greed": "極度の強欲" };
function fgColor(s) {
  return new Color(s < 25 ? "#e5484d" : s < 45 ? "#f08c3a" : s < 55 ? "#c9c9c9" : s < 75 ? "#7cc96b" : "#2fb36b");
}
function vixColor(v) {
  return new Color(v < 15 ? "#2fb36b" : v < 20 ? "#7cc96b" : v < 30 ? "#f08c3a" : "#e5484d");
}
const fmt = (n, d = 2) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

function tile(parent, name, q, opts = {}) {
  const s = parent.addStack();
  s.layoutVertically();
  s.backgroundColor = C.card;
  s.cornerRadius = 10;
  s.setPadding(6, 8, 6, 8);
  if (opts.w) s.size = new Size(opts.w, 0); // 幅をそろえる（高さは中身に合わせる）
  const t = s.addText(name);
  t.font = Font.semiboldSystemFont(opts.small ? 9 : 10); t.textColor = C.muted; t.lineLimit = 1; t.minimumScaleFactor = 0.7;
  s.addSpacer(2);
  if (!q) { const e = s.addText("—"); e.font = Font.boldSystemFont(15); e.textColor = C.muted; return s; }
  const v = s.addText(opts.valueText || fmt(q.last, opts.digits ?? 2));
  v.font = Font.boldRoundedSystemFont(opts.big ? 18 : opts.small ? 13 : 15);
  v.textColor = opts.valueColor || C.ink; v.minimumScaleFactor = 0.6; v.lineLimit = 1;
  if (opts.sub) {
    const x = s.addText(opts.sub); x.font = Font.mediumSystemFont(10); x.textColor = opts.subColor || C.muted; x.lineLimit = 1;
  } else {
    const up = q.chg >= 0, good = opts.inverse ? !up : up;
    const x = s.addText(`${up ? "▲" : "▼"} ${q.pct >= 0 ? "+" : ""}${q.pct.toFixed(2)}%`);
    x.font = Font.semiboldSystemFont(10); x.textColor = good ? C.up : C.down; x.lineLimit = 1;
  }
  return s;
}

function row(w) { const r = w.addStack(); r.spacing = 6; return r; }

async function build() {
  const fam = config.widgetFamily || "large";
  const weekend = isWeekend();
  const wantSunday = fam === "large" || (fam === "medium" && weekend);
  const [nq, es, ym, btc, vix, fg, pc, ...sun] = await Promise.all([
    safe(quote("NQ=F")), safe(quote("ES=F")), safe(quote("YM=F")), safe(quote("BTC-USD")),
    safe(quote("^VIX")), safe(fearGreed()), fam === "large" ? safe(putCall()) : Promise.resolve(null),
    ...SUNDAY.map(m => wantSunday ? safe(sunday(m)) : Promise.resolve(null)),
  ]);

  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.setPadding(10, 10, 10, 10);
  w.url = APP_URL;
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000); // 5分後以降に更新を依頼（実際の間隔はiOSが決める）

  const fgQ = fg ? { last: fg.score, chg: 0, pct: 0 } : null;
  const fgOpts = fg ? { valueText: String(fg.score), valueColor: fgColor(fg.score),
    sub: RATING_JA[fg.rating] || fg.rating, subColor: fgColor(fg.score) } : {};
  const vixOpts = vix ? { inverse: true, valueColor: vixColor(vix.last) } : {};

  // ウィジェットの幅（iPhone 13 mini：小155・中/大329pt）から、タイル1枚の幅を決める
  const W = fam === "small" ? 155 : 329, inner = W - 20;
  const w3 = Math.floor((inner - 12) / 3), w2 = Math.floor((inner - 6) / 2), w4 = Math.floor((inner - 18) / 4);
  const sundayRow = () => {
    const r = row(w);
    SUNDAY.forEach((m, i) => tile(r, m.name, sun[i], { w: w4, digits: m.digits, small: true,
      valueColor: weekend ? C.ink : C.muted }));
  };
  const m = (o, width) => Object.assign({}, o, { w: width });

  if (fam === "small") {
    const r1 = row(w); tile(r1, "ナスダック100先物", nq, { w: inner, digits: 0 });
    w.addSpacer(6);
    const r2 = row(w); tile(r2, "VIX", vix, m(vixOpts, w2)); tile(r2, "F&G", fgQ, m(fgOpts, w2));
  } else {
    if (fam === "medium" && weekend) {
      sundayRow(); // 週末は先物が止まっているので、サンデー4銘柄を表示
    } else {
      const r1 = row(w);
      tile(r1, "ナスダック100", nq, { w: w3 }); tile(r1, "S&P500", es, { w: w3 }); tile(r1, "ダウ", ym, { w: w3, digits: 0 });
    }
    w.addSpacer(6);
    const r2 = row(w);
    tile(r2, "ビットコイン", btc, { w: w3, digits: 0 }); tile(r2, "VIX", vix, m(vixOpts, w3)); tile(r2, "Fear & Greed", fgQ, m(fgOpts, w3));
    if (fam === "large") {
      w.addSpacer(6);
      sundayRow(); // 平日は前の週末の最終値（グレー表示）
      w.addSpacer(6);
      const r3 = row(w);
      const pcE = pc ? { last: pc.equity } : null, pcT = pc ? { last: pc.total } : null;
      tile(r3, "プットコール 株式", pcE, { w: w2, big: true, sub: pc ? pc.day.slice(5).replace("-", "/") + " 分（米国）" : "" });
      tile(r3, "プットコール トータル", pcT, { w: w2, big: true, sub: "CBOE 日次" });
    }
  }

  w.addSpacer();
  const f = w.addStack();
  f.addSpacer();
  const df = new DateFormatter(); df.dateFormat = "M/d HH:mm";
  const t = f.addText(`${df.string(new Date())} 更新・先物は遅延あり`);
  t.font = Font.systemFont(9); t.textColor = C.muted;
  return w;
}

const widget = await build();
if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  await widget.presentLarge(); // アプリ内で実行したときはプレビュー表示
}
Script.complete();
