// マーケット一覧ウィジェット（iPhone / Scriptable 用）
// 表示：VIX・Fear&Greed・サンデーナスダック・サンデー金・サンデーオイル
// 小サイズ：VIX・Fear&Greed・サンデーナスダック
// 中・大サイズ：5つすべて
// ウィジェットをタップすると、Scriptableの中で「ライブ表示」が開き、30秒ごとに数字が自動更新される

const LIVE_SEC = 30; // ライブ表示の更新間隔（秒）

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

// サンデー銘柄（IG証券の週末CFD）。IGの公開価格ページから売値・買値・前日比を読む
// ref：前日比の基準（「世界の株価」の「現物終値比」と同じく、金曜の現物の終値と比べる）
const SUNDAY = [
  { name: "サンデーナスダック", url: "https://www.ig.com/en/indices/markets-indices/weekend-us-tech-100-e1", digits: 1, ref: "^NDX" },
  { name: "サンデー金", url: "https://www.ig.com/en/indices/markets-indices/weekend-gold", digits: 1, ref: "GOLD" },
  { name: "サンデーオイル", url: "https://www.ig.com/en/indices/markets-indices/weekend-oil---us-crude", digits: 2, scale: 0.01, ref: "OIL" }, // IGはセント表示→ドルに
];

// 「世界の株価」は先物の「期近（一番近い限月）」を基準にしている。
// YahooのGC=F・CL=Fは早めに次の限月へ切り替わって値がずれるので、期近の限月を自分で決めて取る。
const MCODE = "FGHJKMNQUVXZ";
function frontContract(kind) {
  const now = new Date(Date.now() - 5 * 3600000); // ニューヨーク時間
  let y = now.getUTCFullYear(), mo = now.getUTCMonth() + 1, d = now.getUTCDate();
  if (kind === "GOLD") {
    // 金の主要限月（2・4・6・8・10・12月）。限月の月の下旬（26日ごろ）に最終取引
    for (let i = 0; i < 14; i++) {
      const m = ((mo - 1 + i) % 12) + 1, yy = y + Math.floor((mo - 1 + i) / 12);
      if (m % 2 !== 0) continue;
      if (i === 0 && d >= 26) continue;
      return `GC${MCODE[m - 1]}${String(yy).slice(2)}.CMX`;
    }
  }
  // WTI原油：限月の前の月の19日ごろに最終取引 → 19日より前なら翌月限、以降は翌々月限
  const add = d < 19 ? 1 : 2;
  const m = ((mo - 1 + add) % 12) + 1, yy = y + Math.floor((mo - 1 + add) / 12);
  return `CL${MCODE[m - 1]}${String(yy).slice(2)}.NYM`;
}

// 基準になる「金曜の終値」（ナスダック100指数・NY金先物・WTI原油先物）をYahooから取る
async function fridayClose(sym) {
  const j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=15d&interval=1d`);
  const res = j.chart.result[0], cl = res.indicators.quote[0].close;
  let best = null;
  res.timestamp.forEach((t, i) => {
    if (cl[i] == null) return;
    const ny = new Date((t + (res.meta.gmtoffset || -18000) + 3600) * 1000); // 取引所の現地時間での日付
    if (ny.getUTCDay() === 5) best = cl[i];      // 一番新しい金曜の終値
  });
  if (best == null) throw new Error("金曜の終値なし");
  // 週末はYahooの最新値＝金曜の確定値なので、そちらを優先
  return isWeekend() && res.meta.regularMarketPrice ? res.meta.regularMarketPrice : best;
}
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
  const hl = text.match(/High:?\s*([\d,.]+)\s*Low:?\s*([\d,.]+)/i);
  const high = hl ? num(hl[1]) * k : null, low = hl ? num(hl[2]) * k : null;
  // 前日比は金曜の現物終値と比べる（取れないときはIGの表示する変化をそのまま使う）
  let ref = null;
  if (m.ref === "GOLD" || m.ref === "OIL") {
    ref = await safe(fridayClose(frontContract(m.ref)));
    if (!ref) ref = await safe(fridayClose(m.ref === "GOLD" ? "GC=F" : "CL=F")); // 取れないときの予備
  } else if (m.ref) {
    ref = await safe(fridayClose(m.ref));
  }
  if (ref) return { last, chg: last - ref, pct: (last / ref - 1) * 100, ref, high, low };
  return { last, chg: num(mt[3]) * k, pct: num(mt[4]), high, low };
}
// IGの週末取引時間（日本時間 土曜6:00〜月曜6:40）かどうか
function isWeekend() {
  const jst = new Date(Date.now() + 9 * 3600000);
  const d = jst.getUTCDay(), hm = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  return (d === 6 && hm >= 360) || d === 0 || (d === 1 && hm < 400);
}

async function safe(p) { try { return await p; } catch (e) { return null; } }

// ───────── 表示 ─────────
// Fear & Greed の判定は英語表記（CNNと同じ）
const RATING_JA = { "extreme fear": "EXTREME FEAR", "fear": "FEAR", "neutral": "NEUTRAL", "greed": "GREED", "extreme greed": "EXTREME GREED" };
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

// Fear & Greed の半円メーター（0〜100を5色に塗り分け、針で現在値を指す）
const FG_SEGS = [[0, 25, "#e5484d"], [25, 45, "#f08c3a"], [45, 55, "#9aa1ad"], [55, 75, "#7cc96b"], [75, 100, "#2fb36b"]];
function gaugeImage(score, W = 120, H = 66) {
  const ctx = new DrawContext();
  ctx.size = new Size(W, H); ctx.opaque = false; ctx.respectScreenScale = true;
  const cx = W / 2, cy = H - 5, R = W / 2 - 3, r = R * 0.6;
  const pt = (v, rad) => { const a = Math.PI * (1 - v / 100); return new Point(cx + rad * Math.cos(a), cy - rad * Math.sin(a)); };
  for (const [a, b, c] of FG_SEGS) {
    const g = 0.9, n = 14, pts = [];
    for (let i = 0; i <= n; i++) pts.push(pt(a + g + (b - a - 2 * g) * i / n, R));
    for (let i = n; i >= 0; i--) pts.push(pt(a + g + (b - a - 2 * g) * i / n, r));
    const p = new Path(); p.addLines(pts); p.closeSubpath();
    ctx.addPath(p); ctx.setFillColor(new Color(c)); ctx.fillPath();
  }
  const v = Math.max(0, Math.min(100, score));
  const nd = new Path(); nd.move(new Point(cx, cy)); nd.addLine(pt(v, R * 0.92));
  ctx.addPath(nd); ctx.setStrokeColor(Color.white()); ctx.setLineWidth(W / 40); ctx.strokePath();
  ctx.setFillColor(Color.white()); ctx.fillEllipse(new Rect(cx - W / 30, cy - W / 30, W / 15, W / 15));
  return ctx.getImage();
}

// VIX の横バー（0〜50を4色：15未満 安定／20未満 平常／30未満 警戒／30以上 恐怖）
const VIX_SEGS = [[0, 15, "#2fb36b"], [15, 20, "#7cc96b"], [20, 30, "#f08c3a"], [30, 50, "#e5484d"]];
const vixLabel = (v) => v < 15 ? "安定" : v < 20 ? "平常" : v < 30 ? "警戒" : "恐怖";
function vixBarImage(v, W = 200, H = 16) {
  const ctx = new DrawContext();
  ctx.size = new Size(W, H); ctx.opaque = false; ctx.respectScreenScale = true;
  const bh = H * 0.45, y = (H - bh) / 2, x = (n) => Math.min(n, 50) / 50 * W;
  // 4色の帯（両端は丸）
  const cap = bh / 2;
  for (const [a, b, c] of VIX_SEGS) {
    ctx.setFillColor(new Color(c));
    const x1 = Math.max(x(a), cap), x2 = Math.min(x(b), W - cap);
    ctx.fillRect(new Rect(x1, y, x2 - x1, bh));
  }
  ctx.setFillColor(new Color(VIX_SEGS[0][2])); ctx.fillEllipse(new Rect(0, y, bh, bh));
  ctx.setFillColor(new Color(VIX_SEGS[VIX_SEGS.length - 1][2])); ctx.fillEllipse(new Rect(W - bh, y, bh, bh));
  // 現在値のつまみ
  const mx = Math.max(2, Math.min(W - 2, x(v))), mw = Math.max(3, W / 50);
  ctx.setFillColor(new Color("#0e1117"));
  const o = new Path(); o.addRoundedRect(new Rect(mx - mw / 2 - 1.5, 0, mw + 3, H), mw, mw); ctx.addPath(o); ctx.fillPath();
  ctx.setFillColor(Color.white());
  const k = new Path(); k.addRoundedRect(new Rect(mx - mw / 2, 1.5, mw, H - 3), mw / 2, mw / 2); ctx.addPath(k); ctx.fillPath();
  return ctx.getImage();
}

function vixTile(parent, q, width, big) {
  const s = parent.addStack();
  s.layoutVertically(); s.backgroundColor = C.card; s.cornerRadius = 10; s.setPadding(6, 8, 6, 8);
  if (width) s.size = new Size(width, 0);
  const t = s.addText("VIX");
  t.font = Font.semiboldSystemFont(10); t.textColor = C.muted;
  s.addSpacer(1);
  if (!q) { const e = s.addText("—"); e.font = Font.boldSystemFont(15); e.textColor = C.muted; return s; }
  const col = vixColor(q.last);
  const h = s.addStack(); h.bottomAlignContent(); h.spacing = 5;
  const v = h.addText(q.last.toFixed(2)); v.font = Font.boldRoundedSystemFont(big ? 20 : 16); v.textColor = col;
  const l = h.addText(vixLabel(q.last)); l.font = Font.boldSystemFont(big ? 12 : 10); l.textColor = col;
  h.addSpacer();
  const up = q.chg >= 0;
  const c = h.addText(`${up ? "▲" : "▼"}${q.pct >= 0 ? "+" : ""}${q.pct.toFixed(1)}%`);
  c.font = Font.semiboldSystemFont(9); c.textColor = up ? C.down : C.up; c.lineLimit = 1;
  s.addSpacer(4);
  const iw = (width || 140) - 16;
  const img = s.addImage(vixBarImage(q.last, 200, 16));
  img.imageSize = new Size(iw, iw * 16 / 200);
  return s;
}

const RATING_COLOR = { "extreme fear": "#e5484d", "fear": "#f08c3a", "neutral": "#c9c9c9", "greed": "#7cc96b", "extreme greed": "#2fb36b" };
// 色はCNNの判定に合わせる（四捨五入で25でも判定が「極度の恐怖」なら赤）
const fgCol = (fg) => RATING_COLOR[fg.rating] ? new Color(RATING_COLOR[fg.rating]) : fgColor(fg.score);

function fgTile(parent, fg, width, big) {
  const s = parent.addStack();
  s.layoutVertically(); s.backgroundColor = C.card; s.cornerRadius = 10; s.setPadding(6, 8, 6, 8);
  if (width) s.size = new Size(width, 0);
  const t = s.addText("Fear & Greed");
  t.font = Font.semiboldSystemFont(10); t.textColor = C.muted; t.lineLimit = 1;
  s.addSpacer(2);
  if (!fg) { const e = s.addText("—"); e.font = Font.boldSystemFont(15); e.textColor = C.muted; return s; }
  const h = s.addStack(); h.centerAlignContent(); h.spacing = 6;
  const gw = big ? 64 : 50, img = h.addImage(gaugeImage(fg.score, 120, 66));
  img.imageSize = new Size(gw, gw * 66 / 120);
  const v = h.addStack(); v.layoutVertically();
  const n = v.addText(String(fg.score));
  n.font = Font.boldRoundedSystemFont(big ? 20 : 16); n.textColor = fgCol(fg);
  const r = v.addText(RATING_JA[fg.rating] || fg.rating);
  r.font = Font.semiboldSystemFont(9); r.textColor = fgCol(fg); r.lineLimit = 1; r.minimumScaleFactor = 0.7;
  return s;
}

function row(w) { const r = w.addStack(); r.spacing = 6; return r; }

// すべてのデータを取る（ライブ表示用）
// ───────── サンデーの値動きの記録 ─────────
// IGは値動きの履歴を公開していないので、取得するたびに価格をiPhoneの中に保存して、自前でグラフを作る。
// （ライブ表示を開いている間は30秒ごと、ウィジェットはiOSが更新するたびに1点ずつ増える）
const HIST_FILE = "market-sunday-history.json";
function weekendStart(now = Date.now()) { // 今週末（直近の土曜6:00 日本時間）の始まり
  const j = new Date(now + 9 * 3600000), back = (j.getUTCDay() + 1) % 7;
  let sat = Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() - back, 6, 0) - 9 * 3600000;
  if (sat > now) sat -= 7 * 86400000;
  return sat;
}
function histPath() { const fm = FileManager.local(); return [fm, fm.joinPath(fm.documentsDirectory(), HIST_FILE)]; }
function loadHist() {
  try { const [fm, p] = histPath(); return fm.fileExists(p) ? JSON.parse(fm.readString(p)) : {}; } catch (e) { return {}; }
}
function recordSunday(sun) {
  const h = loadHist(), ws = weekendStart(), now = Date.now(), wk = isWeekend();
  SUNDAY.forEach((m, i) => {
    let a = (h[m.name] || []).filter(p => p[0] >= ws); // 今週末の分だけ残す（平日は前の週末の分）
    if (wk && sun[i] && (!a.length || now - a[a.length - 1][0] >= 25000)) a.push([now, Number(sun[i].last.toFixed(4))]);
    h[m.name] = a;
  });
  try { const [fm, p] = histPath(); fm.writeString(p, JSON.stringify(h)); } catch (e) { /* 保存できなくても表示は続ける */ }
  return SUNDAY.map(m => h[m.name] || []);
}

async function fetchAll(withSunday = true) {
  const [vix, fg, ...sun] = await Promise.all([
    safe(quote("^VIX")), safe(fearGreed()), ...(withSunday ? SUNDAY.map(m => safe(sunday(m))) : []),
  ]);
  const hist = withSunday ? recordSunday(sun) : [];
  return { vix, fg, sun, hist, weekend: isWeekend(), at: Date.now() };
}

async function build() {
  const fam = config.widgetFamily || "medium";
  const D = await fetchAll();
  const { vix, fg, sun, weekend } = D;

  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.setPadding(10, 10, 10, 10);
  // タップしたらこのスクリプトをアプリ内で実行 → ライブ表示
  w.url = "scriptable:///run/" + encodeURIComponent(Script.name());
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000); // 5分後以降に更新を依頼（実際の間隔はiOSが決める）

  const big = fam === "large";
  const fgQ = fg ? { last: fg.score, chg: 0, pct: 0 } : null;
  const fgOpts = fg ? { valueText: String(fg.score), valueColor: fgColor(fg.score),
    sub: RATING_JA[fg.rating] || fg.rating, subColor: fgColor(fg.score), big } : { big };
  const vixOpts = vix ? { inverse: true, valueColor: vixColor(vix.last), big } : { big };
  // 平日はサンデーが止まっているので、前の週末の値をグレーで表示
  const sunOpts = (i) => ({ digits: SUNDAY[i].digits, big, valueColor: weekend ? C.ink : C.muted });

  // ウィジェットの幅（iPhone 13 mini：小155・中/大329pt）から、タイル1枚の幅を決める
  const W = fam === "small" ? 155 : 329, inner = W - 20;
  const w2 = Math.floor((inner - 6) / 2), w3 = Math.floor((inner - 12) / 3);
  const m = (o, width) => Object.assign({}, o, { w: width });

  const r1 = row(w);
  vixTile(r1, vix, w2, big);
  fgTile(r1, fg, w2, big);
  w.addSpacer(6);
  const r2 = row(w);
  if (fam === "small") {
    tile(r2, "サンデーナスダック", sun[0], m(sunOpts(0), inner));
  } else {
    SUNDAY.forEach((s, i) => tile(r2, s.name, sun[i], m(sunOpts(i), w3)));
  }

  w.addSpacer();
  const f = w.addStack();
  f.addSpacer();
  const df = new DateFormatter(); df.dateFormat = "M/d HH:mm";
  const t = f.addText(`${df.string(new Date())} 更新${weekend ? "" : "・サンデーは週末の値"}`);
  t.font = Font.systemFont(9); t.textColor = C.muted;
  return w;
}

// ───────── ライブ表示（アプリ内） ─────────
const LIVE_HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box;margin:0}
body{background:#0e1117;color:#eef1f6;font:15px -apple-system,system-ui,sans-serif;
  padding:calc(14px + env(safe-area-inset-top)) 12px calc(20px + env(safe-area-inset-bottom))}
h1{font-size:20px;font-weight:700;display:flex;justify-content:space-between;align-items:baseline}
#st{font-size:12px;color:#8a93a6;font-weight:500}
.g+.g{margin-top:8px}#root{margin-top:12px}
/* サンデー：VIX・F&Gと同じカードデザイン。前日比は金曜の現物終値比、バーは今日の安値〜高値 */
#sun{display:grid;gap:8px;margin-top:8px}
.sc .top{display:flex;justify-content:space-between;align-items:baseline}
.sc .tag{font-size:10px;color:#8a93a6;border:1px solid #2f3747;border-radius:4px;padding:0 4px}
.sc .row{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-top:2px}
.sc .v{font-size:26px}
.sc .chg{font-size:14px;font-weight:700;font-variant-numeric:tabular-nums}
.sch{display:block;width:100%;height:110px;margin-top:10px;border-radius:6px;background:linear-gradient(#1b2130,#161b26)}
.nochart{margin-top:10px;padding:14px 10px;border:1px dashed #2f3747;border-radius:8px;font-size:12px;color:#8a93a6;line-height:1.5}
.rbar{position:relative;height:8px;border-radius:4px;background:#2a3142;margin:14px 0 4px}
.rbar .fill{position:absolute;top:0;bottom:0;border-radius:4px}
.rbar .ref{position:absolute;top:-5px;width:2px;height:18px;margin-left:-1px;background:#8a93a6;border-radius:1px}
.rbar .th{position:absolute;top:-4px;width:6px;height:16px;margin-left:-3px;background:#fff;border-radius:3px;box-shadow:0 0 0 2px #161b26}
.rl{display:flex;justify-content:space-between;font-size:10px;color:#8a93a6;font-variant-numeric:tabular-nums}

.vrow{display:flex;align-items:baseline;gap:6px}.vl{font-size:14px;font-weight:700}
.vbar{position:relative;height:8px;border-radius:4px;margin:10px 0 2px;
  background:linear-gradient(90deg,#2fb36b 0 30%,#7cc96b 30% 40%,#f08c3a 40% 60%,#e5484d 60%)}
.vbar i{position:absolute;top:-4px;width:5px;height:16px;margin-left:-2.5px;background:#fff;border-radius:3px;box-shadow:0 0 0 2px #161b26}
.vt{position:relative;height:13px;font-size:10px;color:#8a93a6}.vt span{position:absolute;transform:translateX(-50%)}
.vt span:first-child,.vt span:last-child{transform:none}
.fgw{display:flex;align-items:center;gap:8px;margin-top:2px}.fgw svg{width:52%;max-width:130px;height:auto;flex:none}.fgw>div{min-width:0}.fgw .d{white-space:normal;line-height:1.2;font-size:11px}
.g{display:grid;gap:8px}.g3{grid-template-columns:repeat(3,minmax(0,1fr))}.g2{grid-template-columns:repeat(2,minmax(0,1fr))}
.c{background:#161b26;border:1px solid #262d3d;border-radius:12px;padding:9px 10px;min-width:0}
.n{font-size:11px;color:#8a93a6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v{font-size:19px;font-weight:700;font-variant-numeric:tabular-nums;margin-top:2px;white-space:nowrap}
.d{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.up{color:#2fb36b}.dn{color:#e5484d}.mu{color:#8a93a6}
.flash{animation:f .8s}@keyframes f{from{background:#24304a}to{background:#161b26}}
</style></head><body>
<h1>マーケット <span id="st">読み込み中…</span></h1>
<div id="root"></div>
<div id="sun"></div>
<script>
function render(D){
  const fmt=(n,d)=>n.toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d});
  const card=(name,q,o={})=>{
    if(!q) return '<div class="c"><div class="n">'+name+'</div><div class="v mu">—</div><div class="d">&nbsp;</div></div>';
    let v=o.text||fmt(q.last,o.digits??2), sub, cls;
    if(o.sub!==undefined){sub=o.sub;cls=o.subCls||"mu";}
    else{const up=q.chg>=0, good=o.inv?!up:up; cls=good?"up":"dn";
      sub=(up?"▲ ":"▼ ")+(o.short?"":(q.chg>=0?"+":"")+fmt(q.chg,o.digits??2)+" ")+(q.pct>=0?"+":"")+q.pct.toFixed(2)+"%";}
    return '<div class="c flash"><div class="n">'+name+'</div><div class="v" style="'+(o.color?"color:"+o.color:"")+'">'+v+'</div><div class="d '+cls+'">'+sub+'</div></div>';
  };
  const fgc=s=>s<25?"#e5484d":s<45?"#f08c3a":s<55?"#c9c9c9":s<75?"#7cc96b":"#2fb36b";
  const vxc=v=>v<15?"#2fb36b":v<20?"#7cc96b":v<30?"#f08c3a":"#e5484d";
  const RJ={"extreme fear":"EXTREME FEAR","fear":"FEAR","neutral":"NEUTRAL","greed":"GREED","extreme greed":"EXTREME GREED"};
  const S=${JSON.stringify(SUNDAY.map(m => ({ name: m.name, digits: m.digits })))};
  // Fear & Greed の半円メーター（SVG）
  const gauge=(v)=>{const cx=60,cy=62,R=56,r=34,P=(x,rad)=>{const a=Math.PI*(1-x/100);return [cx+rad*Math.cos(a),cy-rad*Math.sin(a)]};
    const segs=[[0,25,"#e5484d"],[25,45,"#f08c3a"],[45,55,"#9aa1ad"],[55,75,"#7cc96b"],[75,100,"#2fb36b"]];
    let out=segs.map(([a,b,c])=>{const g=0.9,[x1,y1]=P(a+g,R),[x2,y2]=P(b-g,R),[x3,y3]=P(b-g,r),[x4,y4]=P(a+g,r);
      return '<path fill="'+c+'" d="M'+x1+' '+y1+' A'+R+' '+R+' 0 0 1 '+x2+' '+y2+' L'+x3+' '+y3+' A'+r+' '+r+' 0 0 0 '+x4+' '+y4+'Z"/>'}).join("");
    const [nx,ny]=P(Math.max(0,Math.min(100,v)),R*0.92);
    out+='<line x1="'+cx+'" y1="'+cy+'" x2="'+nx+'" y2="'+ny+'" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/><circle cx="'+cx+'" cy="'+cy+'" r="5" fill="#fff"/>';
    return '<svg viewBox="0 0 120 68">'+out+'</svg>'};
  const RC={"extreme fear":"#e5484d","fear":"#f08c3a","neutral":"#c9c9c9","greed":"#7cc96b","extreme greed":"#2fb36b"};
  const fcol=D.fg?(RC[D.fg.rating]||fgc(D.fg.score)):"";
  const fgCard=D.fg?'<div class="c flash"><div class="n">Fear &amp; Greed</div><div class="fgw">'+gauge(D.fg.score)
      +'<div><div class="v" style="color:'+fcol+'">'+D.fg.score+'</div><div class="d" style="color:'+fcol+'">'
      +(RJ[D.fg.rating]||D.fg.rating)+'</div><div class="d mu">前日 '+D.fg.prev+'</div></div></div></div>'
    :card("Fear & Greed",null);
  // VIX：数値＋判定＋横バー（0〜50を4色）
  const vlab=v=>v<15?"安定":v<20?"平常":v<30?"警戒":"恐怖";
  const vixCard=D.vix?(()=>{const q=D.vix,c=vxc(q.last),up=q.chg>=0,pos=Math.min(q.last,50)/50*100;
    return '<div class="c flash"><div class="n">VIX</div>'
      +'<div class="vrow"><span class="v" style="color:'+c+'">'+q.last.toFixed(2)+'</span><span class="vl" style="color:'+c+'">'+vlab(q.last)+'</span></div>'
      +'<div class="d '+(up?"dn":"up")+'">'+(up?"▲ +":"▼ ")+q.chg.toFixed(2)+" "+(q.pct>=0?"+":"")+q.pct.toFixed(2)+'%</div>'
      +'<div class="vbar"><i style="left:'+pos.toFixed(1)+'%"></i></div>'
      +'<div class="vt"><span style="left:0">0</span><span style="left:30%">15</span><span style="left:40%">20</span><span style="left:60%">30</span><span style="right:0">50+</span></div></div>'})()
    :card("VIX",null);
  const sent='<div class="g g2">'+vixCard+fgCard+'</div>';
  document.getElementById("root").innerHTML = sent;
  // サンデー3銘柄：大きな価格＋金曜の現物終値比＋今日の値幅バー（グレーの縦線＝金曜終値）
  const sunCard=(m,q,i)=>{
    if(!q) return '<div class="c sc"><div class="n">'+m.name+'</div><div class="v mu">—</div></div>';
    const d=2, up=q.chg>=0, col=up?"#2fb36b":"#e5484d", dim=D.weekend?"":"color:#8a93a6";
    // 値動きグラフ（今週末に記録した価格の推移。点線＝金曜終値）
    const pts=(D.hist&&D.hist[i])||[];
    let chart='<div class="nochart">値動きを記録中です。ライブ表示を開いている間（30秒ごと）や、ウィジェットが更新されるたびに点が増えていきます</div>';
    if(pts.length>=2){
      const step=Math.max(1,Math.ceil(pts.length/300)), P=pts.filter((p,k)=>k%step===0||k===pts.length-1);
      const t0=P[0][0], t1=P[P.length-1][0], ts=(t1-t0)||1;
      const vals=P.map(p=>p[1]).concat(q.ref!=null?[q.ref]:[]);
      let lo=Math.min(...vals), hi=Math.max(...vals); const pad=(hi-lo)*0.12||Math.abs(hi)*0.001||1; lo-=pad; hi+=pad;
      const W=320,H=110,X=t=>((t-t0)/ts*W).toFixed(1),Y=v=>(H-(v-lo)/(hi-lo)*H).toFixed(1);
      const line=P.map(p=>X(p[0])+','+Y(p[1])).join(' ');
      const gid='g'+i;
      chart='<svg class="sch" viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none">'
        +'<defs><linearGradient id="'+gid+'" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="'+col+'" stop-opacity=".35"/><stop offset="1" stop-color="'+col+'" stop-opacity="0"/></linearGradient></defs>'
        +'<polygon points="0,'+H+' '+line+' '+W+','+H+'" fill="url(#'+gid+')"/>'
        +(q.ref!=null?'<line x1="0" x2="'+W+'" y1="'+Y(q.ref)+'" y2="'+Y(q.ref)+'" stroke="#8a93a6" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>':'')
        +'<polyline points="'+line+'" fill="none" stroke="'+col+'" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>'
        +'</svg>';
      const tt=x=>{const z=new Date(x);return (z.getMonth()+1)+'/'+z.getDate()+' '+z.getHours()+':'+String(z.getMinutes()).padStart(2,'0')};
      chart+='<div class="rl"><span>'+tt(t0)+'</span><span>'+tt(t1)+'</span></div>';
    }
    const bar=chart+(q.high!=null&&q.low!=null?'<div class="rl" style="margin-top:2px"><span>安値 '+fmt(q.low,d)+'</span>'
      +(q.ref!=null?'<span>┄ 金曜終値 '+fmt(q.ref,d)+'</span>':'')+'<span>高値 '+fmt(q.high,d)+'</span></div>':'');
    return '<div class="c sc flash"><div class="top"><span class="n">'+m.name+'</span><span class="tag">IG</span></div>'
      +'<div class="row"><span class="v" style="'+dim+'">'+fmt(q.last,d)+'</span>'
      +'<span class="chg" style="color:'+col+'">'+(up?"▲ +":"▼ ")+fmt(q.chg,d)+'（'+(q.pct>=0?"+":"")+q.pct.toFixed(2)+'%）</span></div>'
      +bar+'</div>';
  };
  document.getElementById("sun").innerHTML=S.map((m,i)=>sunCard(m,D.sun[i],i)).join("");
  const t=new Date(D.at);
  document.getElementById("st").textContent=t.getHours()+":"+String(t.getMinutes()).padStart(2,"0")+":"+String(t.getSeconds()).padStart(2,"0")+" 更新・${LIVE_SEC}秒ごと";
}
</script></body></html>`;

async function live() {
  const wv = new WebView();
  await wv.loadHTML(LIVE_HTML);
  const update = async () => {
    try {
      const D = await fetchAll();
      await wv.evaluateJavaScript(`render(${JSON.stringify(D)})`);
    } catch (e) { /* 次の回で取り直す */ }
  };
  await update();
  const timer = Timer.schedule(LIVE_SEC * 1000, true, update);
  await wv.present(true); // 全画面。閉じるまで自動更新が続く
  timer.invalidate();
}

if (config.runsInWidget) {
  Script.setWidget(await build());
} else {
  await live(); // アプリ内で実行（ウィジェットをタップ）したときはライブ表示
}
Script.complete();
