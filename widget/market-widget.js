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
  // 週末は金曜（基準になる終値の日）の限月で判断する
  const base = isWeekend() ? weekendStart() - 12 * 3600000 : Date.now();
  const now = new Date(base - 5 * 3600000); // ニューヨーク時間
  let y = now.getUTCFullYear(), mo = now.getUTCMonth() + 1, d = now.getUTCDate();
  if (kind === "GOLD") {
    // 金の主要限月（2・4・6・8・10・12月）。期近が受渡しに入る前月末に次の限月へ乗り換える
    for (let i = 0; i < 14; i++) {
      const m = ((mo - 1 + i) % 12) + 1, yy = y + Math.floor((mo - 1 + i) / 12);
      if (m % 2 !== 0) continue;
      // 限月の月に入ったら受渡し期間なので次へ。前月末（29日以降）も次へ乗り換え（「世界の株価」の切り替えに合わせる）
      if (i === 0) continue;
      if (i === 1 && d >= 29) continue;
      return `GC${MCODE[m - 1]}${String(yy).slice(2)}.CMX`;
    }
  }
  // WTI原油：限月の前の月の20日ごろに最終取引。取引の中心（moomooの「CLmain」）はその1週間ほど前に次の限月へ移る
  // → 13日より前なら翌月限、13日以降は翌々月限（例：12/18は2月限＝moomooの「WTI原油先物(2702)」）
  const add = d < 13 ? 1 : 2;
  const m = ((mo - 1 + add) % 12) + 1, yy = y + Math.floor((mo - 1 + add) / 12);
  return `CL${MCODE[m - 1]}${String(yy).slice(2)}.NYM`;
}

// 「世界の株価」の説明：「先物比」は、対応する商品先物の「直近価格」との差。サンデーゴールドはNY金先物と比べる。
// → 基準は、金曜の取引終了時点の先物の最後の値（清算値ではない）。YahooのGC=F・CL=Fの最新値（週末は金曜の最後の値）を使う。
async function autoRef(kind) {
  // 取引の中心の限月（金＝2月限など、原油＝moomooの「CLmain」と同じ）の、金曜の取引終了直前の値
  const syms = [frontContract(kind), kind === "GOLD" ? "GC=F" : "CL=F"];
  for (const sym of syms) {
    try {
      const j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5d&interval=5m&includePrePost=true`);
      const res = j.chart.result[0], cl = res.indicators.quote[0].close, ts = res.timestamp || [];
      const end = (weekendStart() + 3600000) / 1000; // 土曜7:00（日本時間）＝先物の週末クローズ
      let best = null;
      ts.forEach((t, i) => { if (t < end && cl[i] != null) best = cl[i]; });
      if (best != null) return best;
      if (res.meta.regularMarketPrice) return res.meta.regularMarketPrice;
    } catch (e) { /* 次の候補へ */ }
  }
  throw new Error("基準値を取得できない");
}

// 手入力した基準値（「世界の株価」の「0%=〇〇」の数字）。その週末の間だけ使う
const REF_FILE = "market-sunday-ref.json";
function refPath() { const fm = FileManager.local(); return [fm, fm.joinPath(fm.documentsDirectory(), REF_FILE)]; }
function loadManualRef() {
  try {
    const [fm, p] = refPath();
    if (!fm.fileExists(p)) return {};
    const o = JSON.parse(fm.readString(p));
    return o.week === weekendStart() ? o : {};
  } catch (e) { return {}; }
}
function saveManualRef(o) {
  try { const [fm, p] = refPath(); fm.writeString(p, JSON.stringify(Object.assign({ week: weekendStart() }, o))); } catch (e) {}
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
  // 前日比は金曜の現物終値と比べる（取れないときはIGの表示する変化をそのまま使う）
  let ref = null;
  const manual = loadManualRef();
  if ((m.ref === "GOLD" || m.ref === "OIL") && manual[m.ref]) {
    ref = manual[m.ref]; // 手入力した基準値があればそれを使う（「世界の株価」と完全一致）
  } else if (m.ref === "GOLD" || m.ref === "OIL") {
    ref = await safe(autoRef(m.ref));
  } else if (m.ref) {
    ref = await safe(fridayClose(m.ref));
  }
  if (ref && Math.abs(last / ref - 1) > 0.15) ref = null; // 明らかにおかしい基準値は使わない
  if (ref) return { last, chg: last - ref, pct: (last / ref - 1) * 100, ref };
  return { last, chg: num(mt[3]) * k, pct: num(mt[4]) };
}
// IGの週末取引時間（日本時間 土曜6:00〜月曜6:40）かどうか
// 今週末（直近の土曜6:00 日本時間）の始まり
function weekendStart(now = Date.now()) {
  const j = new Date(now + 9 * 3600000), back = (j.getUTCDay() + 1) % 7;
  let sat = Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() - back, 6, 0) - 9 * 3600000;
  if (sat > now) sat -= 7 * 86400000;
  return sat;
}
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
  return new Color(s < 25 ? "#e5484d" : s < 45 ? "#f5c542" : s < 55 ? "#f2f4f7" : s < 75 ? "#2fb36b" : "#3b82f6");
}
function vixColor(v) {
  return new Color(v < 15 ? "#3b82f6" : v < 20 ? "#f2f4f7" : v < 30 ? "#f5c542" : "#e5484d");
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
  if (opts.noChg) {
    // 前日比は出さない（サンデーは基準が「世界の株価」と合わないため、価格だけ）
  } else if (opts.sub) {
    const x = s.addText(opts.sub); x.font = Font.mediumSystemFont(10); x.textColor = opts.subColor || C.muted; x.lineLimit = 1;
  } else {
    const up = q.chg >= 0, good = opts.inverse ? !up : up;
    const x = s.addText(`${up ? "▲" : "▼"} ${q.pct >= 0 ? "+" : ""}${q.pct.toFixed(2)}%`);
    x.font = Font.semiboldSystemFont(10); x.textColor = good ? C.up : C.down; x.lineLimit = 1;
  }
  return s;
}

// Fear & Greed の半円メーター（0〜100を5色に塗り分け、針で現在値を指す）
// グラデーション：色の位置（0〜100）と色を並べ、その間をなめらかにつなぐ
function hex2rgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
function gradAt(stops, t) {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [p0, c0] = stops[i - 1], [p1, c1] = stops[i], f = (t - p0) / (p1 - p0);
      const a = hex2rgb(c0), b = hex2rgb(c1);
      return "#" + a.map((x, k) => Math.round(x + (b[k] - x) * f).toString(16).padStart(2, "0")).join("");
    }
  }
  return stops[stops.length - 1][1];
}
// Fear & Greed：赤→黄→白→緑→青（各ゾーンの真ん中がその色）
const FG_GRAD = [[0, "#e5484d"], [12.5, "#e5484d"], [35, "#f5c542"], [50, "#f2f4f7"], [65, "#2fb36b"], [87.5, "#3b82f6"], [100, "#3b82f6"]];
// VIX（0〜50を0〜100%で）：青→白→黄→赤
const VIX_GRAD = [[0, "#3b82f6"], [15, "#3b82f6"], [35, "#f2f4f7"], [50, "#f5c542"], [80, "#e5484d"], [100, "#e5484d"]];

const FG_SEGS = [[0, 25, "#e5484d"], [25, 45, "#f5c542"], [45, 55, "#f2f4f7"], [55, 75, "#2fb36b"], [75, 100, "#3b82f6"]]; // 赤・黄・白・緑・青
function gaugeImage(score, W = 120, H = 66) {
  const ctx = new DrawContext();
  ctx.size = new Size(W, H); ctx.opaque = false; ctx.respectScreenScale = true;
  const cx = W / 2, cy = H - 5, R = W / 2 - 3, r = R * 0.6;
  const pt = (v, rad) => { const a = Math.PI * (1 - v / 100); return new Point(cx + rad * Math.cos(a), cy - rad * Math.sin(a)); };
  // 細い扇形を100枚並べてグラデーションにする
  const N = 100;
  for (let i = 0; i < N; i++) {
    const a = i * 100 / N, b = (i + 1) * 100 / N + 0.3, pts = [];
    for (let j = 0; j <= 2; j++) pts.push(pt(a + (b - a) * j / 2, R));
    for (let j = 2; j >= 0; j--) pts.push(pt(a + (b - a) * j / 2, r));
    const p = new Path(); p.addLines(pts); p.closeSubpath();
    ctx.addPath(p); ctx.setFillColor(new Color(gradAt(FG_GRAD, (a + b) / 2))); ctx.fillPath();
  }
  const v = Math.max(0, Math.min(100, score));
  const nd = new Path(); nd.move(new Point(cx, cy)); nd.addLine(pt(v, R * 0.92));
  ctx.addPath(nd); ctx.setStrokeColor(Color.white()); ctx.setLineWidth(W / 40); ctx.strokePath();
  ctx.setFillColor(Color.white()); ctx.fillEllipse(new Rect(cx - W / 30, cy - W / 30, W / 15, W / 15));
  return ctx.getImage();
}

// VIX の横バー（0〜50を4色：15未満 安定＝青／20未満 平常＝白／30未満 警戒＝黄／30以上 恐怖＝赤）
const VIX_SEGS = [[0, 15, "#3b82f6"], [15, 20, "#f2f4f7"], [20, 30, "#f5c542"], [30, 50, "#e5484d"]]; // 青・白・黄・赤
const vixLabel = (v) => v < 15 ? "安定" : v < 20 ? "平常" : v < 30 ? "警戒" : "恐怖";
function vixBarImage(v, W = 200, H = 16) {
  const ctx = new DrawContext();
  ctx.size = new Size(W, H); ctx.opaque = false; ctx.respectScreenScale = true;
  const bh = H * 0.45, y = (H - bh) / 2, x = (n) => Math.min(n, 50) / 50 * W;
  // グラデーションの帯（細い縦線を並べる。両端は丸）
  const cap = bh / 2, N = 120;
  for (let i = 0; i < N; i++) {
    const x1 = cap + (W - 2 * cap) * i / N, w = (W - 2 * cap) / N + 0.5;
    ctx.setFillColor(new Color(gradAt(VIX_GRAD, (x1 + w / 2) / W * 100)));
    ctx.fillRect(new Rect(x1, y, w, bh));
  }
  ctx.setFillColor(new Color(gradAt(VIX_GRAD, 0))); ctx.fillEllipse(new Rect(0, y, bh, bh));
  ctx.setFillColor(new Color(gradAt(VIX_GRAD, 100))); ctx.fillEllipse(new Rect(W - bh, y, bh, bh));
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

const RATING_COLOR = { "extreme fear": "#e5484d", "fear": "#f5c542", "neutral": "#f2f4f7", "greed": "#2fb36b", "extreme greed": "#3b82f6" };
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
async function fetchAll(withSunday = true) {
  const [vix, fg, ...sun] = await Promise.all([
    safe(quote("^VIX")), safe(fearGreed()), ...(withSunday ? SUNDAY.map(m => safe(sunday(m))) : []),
  ]);
  return { vix, fg, sun, weekend: isWeekend(), at: Date.now() };
}

async function build() {
  const fam = config.widgetFamily || "medium";
  const D = await fetchAll();
  const { vix, fg, sun, weekend } = D;

  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.setPadding(10, 10, 10, 10);
  // タップしたらこのスクリプトをアプリ内で実行 → ライブ表示
  w.url = "scriptable:///run/" + encodeURIComponent(Script.name()) + "?live=1";
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000); // 5分後以降に更新を依頼（実際の間隔はiOSが決める）

  const big = fam === "large";
  const fgQ = fg ? { last: fg.score, chg: 0, pct: 0 } : null;
  const fgOpts = fg ? { valueText: String(fg.score), valueColor: fgColor(fg.score),
    sub: RATING_JA[fg.rating] || fg.rating, subColor: fgColor(fg.score), big } : { big };
  const vixOpts = vix ? { inverse: true, valueColor: vixColor(vix.last), big } : { big };
  // 平日はサンデーが止まっているので、前の週末の値をグレーで表示
  // ナスダックは基準（ナスダック100指数の終値）が「世界の株価」と一致するので変動率も出す。金・オイルは価格だけ
  const sunOpts = (i) => ({ digits: 2, big: true, valueColor: weekend ? C.ink : C.muted });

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
/* サンデー：「世界の株価」のページを映し、価格とチャートの部分だけ切り抜いて縦に3枚（NAS100・金・オイル） */
#sun{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;margin-top:8px}
#sun .t{min-width:0}  /* 枠と内側の余白をなくして、切り抜きを横幅いっぱいに */
#sun .w{position:relative;overflow:hidden;border-radius:12px;background:#fff}
#sun iframe{position:absolute;left:0;top:0;width:720px;height:1160px;border:0;transform-origin:0 0;pointer-events:none}

.vrow{display:flex;align-items:baseline;gap:6px}.vl{font-size:14px;font-weight:700}
.vbar{position:relative;height:8px;border-radius:4px;margin:10px 0 2px;
  background:linear-gradient(90deg,#3b82f6 0 15%,#f2f4f7 35%,#f5c542 50%,#e5484d 80%)}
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
<div id="sun">
  <div class="t"><div class="w"><iframe src="https://nikkei225jp.com/_ssi/if/?c=737" scrolling="no"></iframe></div></div>
  <div class="t"><div class="w"><iframe src="https://nikkei225jp.com/_ssi/if/?c=738" scrolling="no"></iframe></div></div>
  <div class="t"><div class="w"><iframe src="https://nikkei225jp.com/_ssi/if/?c=739" scrolling="no"></iframe></div></div>
</div>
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
  const fgc=s=>s<25?"#e5484d":s<45?"#f5c542":s<55?"#f2f4f7":s<75?"#2fb36b":"#3b82f6";
  const vxc=v=>v<15?"#3b82f6":v<20?"#f2f4f7":v<30?"#f5c542":"#e5484d";
  const RJ={"extreme fear":"EXTREME FEAR","fear":"FEAR","neutral":"NEUTRAL","greed":"GREED","extreme greed":"EXTREME GREED"};
  const S=${JSON.stringify(SUNDAY.map(m => ({ name: m.name, digits: m.digits })))};
  // Fear & Greed の半円メーター（SVG）
  const gauge=(v)=>{const cx=60,cy=62,R=56,r=34,P=(x,rad)=>{const a=Math.PI*(1-x/100);return [cx+rad*Math.cos(a),cy-rad*Math.sin(a)]};
    const st=[[0,"#e5484d"],[12.5,"#e5484d"],[35,"#f5c542"],[50,"#f2f4f7"],[65,"#2fb36b"],[87.5,"#3b82f6"],[100,"#3b82f6"]];
    const hx=h=>{const n=parseInt(h.slice(1),16);return[n>>16&255,n>>8&255,n&255]};
    const at=t=>{for(let k=1;k<st.length;k++)if(t<=st[k][0]){const f=(t-st[k-1][0])/(st[k][0]-st[k-1][0]),a=hx(st[k-1][1]),b=hx(st[k][1]);
      return 'rgb('+a.map((x,j)=>Math.round(x+(b[j]-x)*f)).join(',')+')'}return st[st.length-1][1]};
    let out='';
    for(let k=0;k<100;k++){const a=k,b=k+1.3,[x1,y1]=P(a,R),[x2,y2]=P(b,R),[x3,y3]=P(b,r),[x4,y4]=P(a,r);
      out+='<path fill="'+at(k+0.5)+'" d="M'+x1+' '+y1+' A'+R+' '+R+' 0 0 1 '+x2+' '+y2+' L'+x3+' '+y3+' A'+r+' '+r+' 0 0 0 '+x4+' '+y4+'Z"/>';}
    const [nx,ny]=P(Math.max(0,Math.min(100,v)),R*0.92);
    out+='<line x1="'+cx+'" y1="'+cy+'" x2="'+nx+'" y2="'+ny+'" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/><circle cx="'+cx+'" cy="'+cy+'" r="5" fill="#fff"/>';
    return '<svg viewBox="0 0 120 68">'+out+'</svg>'};
  const RC={"extreme fear":"#e5484d","fear":"#f5c542","neutral":"#f2f4f7","greed":"#2fb36b","extreme greed":"#3b82f6"};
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
  const t=new Date(D.at);
  document.getElementById("st").textContent=t.getHours()+":"+String(t.getMinutes()).padStart(2,"0")+":"+String(t.getSeconds()).padStart(2,"0")+" 更新・${LIVE_SEC}秒ごと";
}
// サンデーの切り抜き：「世界の株価」のページ（幅720px）のうち、左から6px・上から360pxの位置から
// 幅704px×高さ505pxの部分（左右の余白を除いた、見出し〜チャート〜時刻〜高値安値の行まで）をタイル幅いっぱいに拡大縮小する
const CROP_LEFT=6, CROP_TOP=360, CROP_H=505, VIEW_W=704;
function fit(){document.querySelectorAll('#sun .w').forEach(w=>{const k=w.clientWidth/VIEW_W; if(!k) return;
  w.style.height=(CROP_H*k)+'px';
  w.querySelector('iframe').style.transform='scale('+k+') translate(-'+CROP_LEFT+'px,-'+CROP_TOP+'px)';});}
new ResizeObserver(fit).observe(document.body);
window.addEventListener('resize',fit);window.addEventListener('load',fit);[200,800,2000].forEach(t=>setTimeout(fit,t));fit();
</script></body></html>`;

async function live() {
  const wv = new WebView();
  await wv.loadHTML(LIVE_HTML, "https://nikkei225jp.com/");
  const update = async () => {
    try {
      const D = await fetchAll(false); // サンデーは元ページを映すので取得不要
      await wv.evaluateJavaScript(`render(${JSON.stringify(D)})`);
    } catch (e) { /* 次の回で取り直す */ }
  };
  await update();
  const timer = Timer.schedule(LIVE_SEC * 1000, true, update);
  await wv.present(true); // 全画面。閉じるまで自動更新が続く
  timer.invalidate();
}

// 金・オイルの基準値を手入力する画面
async function inputRefs() {
  const cur = loadManualRef();
  const auto = { GOLD: await safe(autoRef("GOLD")), OIL: await safe(autoRef("OIL")) };
  const a = new Alert();
  a.title = "金・オイルの基準値（今週末）";
  a.message = "「世界の株価」のサンデーゴールド／サンデーオイルの右下にある「0%=〇〇」の数字を入力してください。空欄にすると自動計算に戻ります。";
  a.addTextField("サンデー金の0%の値（例 3675.10）", cur.GOLD ? String(cur.GOLD) : "");
  a.addTextField("サンデーオイルの0%の値（例 81.05）", cur.OIL ? String(cur.OIL) : "");
  a.addAction("保存");
  a.addCancelAction("キャンセル");
  if (await a.presentAlert() === -1) return;
  const g = parseFloat(a.textFieldValue(0).replace(/,/g, "")), o = parseFloat(a.textFieldValue(1).replace(/,/g, ""));
  saveManualRef({ GOLD: g > 0 ? g : null, OIL: o > 0 ? o : null });
  const d = new Alert();
  d.title = "保存しました";
  d.message = `金 ${g > 0 ? g : "自動（" + (auto.GOLD ? auto.GOLD.toFixed(2) : "—") + "）"}／オイル ${o > 0 ? o : "自動（" + (auto.OIL ? auto.OIL.toFixed(2) : "—") + "）"}\n次の週末（土曜6時）になると自動計算に戻ります。`;
  d.addAction("OK");
  await d.presentAlert();
}

if (config.runsInWidget) {
  Script.setWidget(await build());
} else if ((args.queryParameters || {}).live) {
  await live(); // ウィジェットをタップしたときはライブ表示
} else {
  // Scriptableアプリから直接実行したときはメニューを出す
  const menu = new Alert();
  menu.title = "マーケット";
  menu.addAction("ライブ表示を開く");
  menu.addAction("金・オイルの基準値を入力");
  menu.addAction("自動計算の基準値を確認");
  menu.addCancelAction("閉じる");
  const i = await menu.presentSheet();
  if (i === 0) await live();
  else if (i === 1) await inputRefs();
  else if (i === 2) {
    const g = await safe(autoRef("GOLD")), o = await safe(autoRef("OIL"));
    const a = new Alert();
    a.title = "自動計算の基準値";
    a.message = `金（NY金先物 ${frontContract("GOLD")}）：${g ? g.toFixed(2) : "取得できず"}\nオイル（WTI原油先物 ${frontContract("OIL")}）：${o ? o.toFixed(2) : "取得できず"}\n\n「世界の株価」の「0%=〇〇」と同じなら、手入力は不要です。`;
    a.addAction("OK");
    await a.presentAlert();
  }
}
Script.complete();
