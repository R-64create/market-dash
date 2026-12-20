// マイリスト ウィジェット（iPhone / Scriptable 用）
// moomooのマイリストと同じ銘柄を、自分好みのデザインで表示する
//   ナスダック100先物・S&P500先物・WTI原油先物：Yahoo（10〜15分ほど遅延）
//   金/米ドル（スポット）：IGの公開ページ（ほぼリアルタイム）
//   ビットコイン：Coinbaseの公開API（リアルタイム）
// 中・大サイズ向け。タップするとアプリ内で一覧が開き、30秒ごとに自動更新される

const LIVE_SEC = 30;
const UP_GREEN = true; // true：上昇＝緑・下落＝赤（今のウィジェットと同じ）／false：上昇＝赤・下落＝緑（moomooと同じ）

const C = {
  bg: new Color("#0e1117"), card: new Color("#161b26"), ink: new Color("#eef1f6"),
  muted: new Color("#8a93a6"), green: new Color("#2fb36b"), red: new Color("#e5484d"),
};
const upColor = UP_GREEN ? C.green : C.red, downColor = UP_GREEN ? C.red : C.green;
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

// 表示する銘柄（上から順に並ぶ）
const LIST = [
  { name: "ナスダック100先物", code: "NQ", src: "yahoo", sym: "NQ=F", digits: 2 },
  { name: "S&P500先物", code: "ES", src: "yahoo", sym: "ES=F", digits: 2 },
  { name: "ビットコイン", code: "BTC", src: "coinbase", sym: "BTC-USD", digits: 0 },
  { name: "WTI原油先物", code: "CL", src: "yahoo", sym: "CL=F", digits: 2 },
  { name: "金/米ドル", code: "XAUUSD", src: "gold", digits: 2 },
];

// ───────── データ取得 ─────────
const fresh = (url) => url + (url.includes("?") ? "&" : "?") + "_=" + Date.now();
async function getJSON(url, headers = {}) {
  const r = new Request(fresh(url));
  r.headers = Object.assign({ "User-Agent": UA, "Accept": "application/json", "Cache-Control": "no-cache" }, headers);
  r.timeoutInterval = 15;
  return await r.loadJSON();
}
async function safe(p) { try { return await p; } catch (e) { return null; } }

// 週末（日本時間 土曜6:00〜月曜7:00）かどうか。週末は先物が止まっている
function isWeekend() {
  const j = new Date(Date.now() + 9 * 3600000), d = j.getUTCDay(), hm = j.getUTCHours() * 60 + j.getUTCMinutes();
  return (d === 6 && hm >= 360) || d === 0 || (d === 1 && hm < 420);
}

// Yahoo（先物）：moomooと同じく「前日の清算値」と比べる。
// Yahooの日足の終値＝清算値。取引中は最後の足が今日の途中経過、週末は最後の足が金曜の清算値。
async function yahoo(sym) {
  const j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=10d&interval=1d`);
  const res = j.chart.result[0], q = res.indicators.quote[0];
  const closes = res.timestamp.map((t, i) => q.close[i]).filter(v => v != null);
  if (closes.length < 2) throw new Error("データ不足");
  const prev = closes[closes.length - 2];
  // 週末は金曜の清算値（moomooの表示と同じ）、平日は最新の値
  const last = isWeekend() ? closes[closes.length - 1] : (res.meta.regularMarketPrice ?? closes[closes.length - 1]);
  return { last, chg: last - prev, pct: (last / prev - 1) * 100 };
}

// 金/米ドル（スポット）：前日比の基準はStooqの日足（金の現物）。価格は平日はIGのほぼリアルタイム、週末は金曜の終値
async function gold() {
  const r = new Request(fresh("https://stooq.com/q/d/l/?s=xauusd&i=d"));
  r.headers = { "User-Agent": UA };
  r.timeoutInterval = 15;
  const csv = await r.loadString();
  const rows = csv.trim().split("\n").slice(1).map(l => l.split(",")).filter(x => x.length >= 5 && !isNaN(parseFloat(x[4])));
  if (rows.length < 2) throw new Error("金のデータ不足");
  const lastRow = rows[rows.length - 1], todayUTC = new Date().toISOString().slice(0, 10);
  if (isWeekend()) {
    const last = parseFloat(lastRow[4]), prev = parseFloat(rows[rows.length - 2][4]);
    return { last, chg: last - prev, pct: (last / prev - 1) * 100 };
  }
  const prev = parseFloat((lastRow[0] === todayUTC ? rows[rows.length - 2] : lastRow)[4]);
  const live = await safe(ig("https://www.ig.com/en/commodities/markets-commodities/gold"));
  const last = live ? live.last : parseFloat(lastRow[4]);
  return { last, chg: last - prev, pct: (last / prev - 1) * 100 };
}

// Coinbase：日本時間9時（世界標準時の0時）の値と比べる（moomooの暗号資産の前日比に近い基準）
async function coinbase(sym) {
  const t = await getJSON(`https://api.exchange.coinbase.com/products/${sym}/ticker`);
  const last = parseFloat(t.price);
  const now = new Date(), start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const c = await safe(getJSON(`https://api.exchange.coinbase.com/products/${sym}/candles?granularity=3600&start=${start.toISOString()}&end=${new Date(start.getTime() + 3600000).toISOString()}`));
  // candles は [時刻, 安値, 高値, 始値, 終値, 出来高]
  let base = c && c.length ? parseFloat(c[c.length - 1][3]) : null;
  if (!base) { const st = await getJSON(`https://api.exchange.coinbase.com/products/${sym}/stats`); base = parseFloat(st.open); }
  return { last, chg: last - base, pct: (last / base - 1) * 100 };
}

// IG：公開ページの売値・買値の真ん中と、ページに出ている前日比
async function ig(url) {
  const r = new Request(fresh(url));
  r.headers = { "User-Agent": UA, "Accept": "text/html", "Accept-Language": "en", "Cache-Control": "no-cache" };
  r.timeoutInterval = 15;
  const html = await r.loadString();
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
  const m = text.match(/SELL\s*([\d,.]+)\s*BUY\s*([\d,.]+)\s*([+\-]?[\d,.]+)\s*\(\s*([+\-]?[\d.]+)\s*%\s*\)/i);
  if (!m) throw new Error("価格が見つからない");
  const num = (x) => parseFloat(x.replace(/,/g, ""));
  return { last: (num(m[1]) + num(m[2])) / 2, chg: num(m[3]), pct: num(m[4]), time: Date.now() };
}

async function fetchAll() {
  const items = await Promise.all(LIST.map(it => safe(
    it.src === "yahoo" ? yahoo(it.sym) : it.src === "coinbase" ? coinbase(it.sym) : gold()
  )));
  return { items, at: Date.now() };
}

// ───────── ウィジェット ─────────
const fmt = (n, d) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

async function build() {
  const fam = config.widgetFamily || "large";
  const big = fam === "large";
  const { items } = await fetchAll();

  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.setPadding(big ? 14 : 10, 12, big ? 12 : 8, 12);
  w.url = "scriptable:///run/" + encodeURIComponent(Script.name()) + "?live=1";
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);

  const head = w.addStack();
  const ht = head.addText("マイリスト");
  ht.font = Font.semiboldSystemFont(big ? 13 : 11); ht.textColor = C.muted;
  head.addSpacer();
  const df = new DateFormatter(); df.dateFormat = "HH:mm";
  const tt = head.addText(`${df.string(new Date())} 更新`);
  tt.font = Font.systemFont(big ? 11 : 9); tt.textColor = C.muted;
  w.addSpacer(big ? 8 : 4);

  LIST.forEach((it, i) => {
    const q = items[i];
    const row = w.addStack();
    row.centerAlignContent();
    if (big) { row.backgroundColor = C.card; row.cornerRadius = 10; row.setPadding(8, 10, 8, 10); }

    const left = row.addStack(); left.layoutVertically();
    const n = left.addText(it.name);
    n.font = Font.semiboldSystemFont(big ? 15 : 12); n.textColor = C.ink; n.lineLimit = 1; n.minimumScaleFactor = 0.8;
    if (big) { const c = left.addText(it.code); c.font = Font.systemFont(11); c.textColor = C.muted; }
    row.addSpacer();

    if (!q) {
      const e = row.addText("—"); e.font = Font.boldSystemFont(big ? 17 : 13); e.textColor = C.muted;
    } else {
      const up = q.chg >= 0, col = up ? upColor : downColor;
      const v = row.addText(fmt(q.last, it.digits));
      v.font = Font.boldRoundedSystemFont(big ? 18 : 13); v.textColor = C.ink; v.lineLimit = 1;
      row.addSpacer(big ? 10 : 6);
      const pill = row.addStack();
      pill.backgroundColor = col; pill.cornerRadius = big ? 6 : 5;
      pill.setPadding(big ? 4 : 2, 0, big ? 4 : 2, 0);
      pill.size = new Size(big ? 84 : 64, 0);
      pill.centerAlignContent();
      pill.addSpacer();
      const p = pill.addText(`${q.pct >= 0 ? "+" : ""}${q.pct.toFixed(2)}%`);
      p.font = Font.boldRoundedSystemFont(big ? 15 : 12); p.textColor = Color.white(); p.lineLimit = 1;
      pill.addSpacer();
    }
    if (i < LIST.length - 1) w.addSpacer(big ? 6 : 3);
  });

  w.addSpacer();
  const f = w.addStack(); f.addSpacer();
  const note = f.addText("先物はYahoo（遅延・前日清算値比）・金はIG/Stooq・BTCはCoinbase（9時比）");
  note.font = Font.systemFont(8); note.textColor = C.muted;
  return w;
}

// ───────── ライブ表示（タップしたとき） ─────────
const LIVE_HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<style>
:root{color-scheme:dark}*{box-sizing:border-box;margin:0}
body{background:#0e1117;color:#eef1f6;font:15px -apple-system,system-ui,sans-serif;
  padding:calc(14px + env(safe-area-inset-top)) 12px calc(20px + env(safe-area-inset-bottom))}
h1{font-size:20px;display:flex;justify-content:space-between;align-items:baseline}
#st{font-size:12px;color:#8a93a6;font-weight:500}
.row{display:flex;align-items:center;gap:10px;background:#161b26;border:1px solid #262d3d;border-radius:12px;padding:12px;margin-top:8px}
.nm{flex:1;min-width:0}.nm b{display:block;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.nm span{font-size:12px;color:#8a93a6}
.v{font-size:19px;font-weight:700;font-variant-numeric:tabular-nums;text-align:right}
.v small{display:block;font-size:12px;font-weight:600}
.p{min-width:84px;text-align:center;padding:6px 4px;border-radius:7px;font-weight:700;font-variant-numeric:tabular-nums;color:#fff}
.flash{animation:f .8s}@keyframes f{from{background:#24304a}to{background:#161b26}}
.note{margin-top:12px;font-size:11px;color:#8a93a6;line-height:1.5}
</style></head><body>
<h1>マイリスト <span id="st">読み込み中…</span></h1>
<div id="root"></div>
<div class="note">先物はYahoo（10〜15分ほど遅延、前日の清算値との比較）。金/米ドルは平日はIGの価格、前日比はStooqの日足。ビットコインはCoinbase（日本時間9時の値との比較）。</div>
<script>
const L=${JSON.stringify(LIST.map(it => ({ name: it.name, code: it.code, digits: it.digits })))};
const UPC="${UP_GREEN ? "#2fb36b" : "#e5484d"}", DNC="${UP_GREEN ? "#e5484d" : "#2fb36b"}";
function render(D){
  const fmt=(n,d)=>n.toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d});
  document.getElementById("root").innerHTML=L.map((it,i)=>{const q=D.items[i];
    if(!q) return '<div class="row"><div class="nm"><b>'+it.name+'</b><span>'+it.code+'</span></div><div class="v" style="color:#8a93a6">—</div></div>';
    const up=q.chg>=0,c=up?UPC:DNC;
    return '<div class="row flash"><div class="nm"><b>'+it.name+'</b><span>'+it.code+'</span></div>'
      +'<div class="v">'+fmt(q.last,it.digits)+'<small style="color:'+c+'">'+(up?"+":"")+fmt(q.chg,it.digits)+'</small></div>'
      +'<div class="p" style="background:'+c+'">'+(q.pct>=0?"+":"")+q.pct.toFixed(2)+'%</div></div>'}).join("");
  const t=new Date(D.at);
  document.getElementById("st").textContent=t.getHours()+":"+String(t.getMinutes()).padStart(2,"0")+":"+String(t.getSeconds()).padStart(2,"0")+" 更新・${LIVE_SEC}秒ごと";
}
</script></body></html>`;

async function live() {
  const wv = new WebView();
  await wv.loadHTML(LIVE_HTML);
  const update = async () => {
    try { const D = await fetchAll(); await wv.evaluateJavaScript(`render(${JSON.stringify(D)})`); } catch (e) {}
  };
  await update();
  const timer = Timer.schedule(LIVE_SEC * 1000, true, update);
  await wv.present(true);
  timer.invalidate();
}

if (config.runsInWidget) {
  Script.setWidget(await build());
} else if ((args.queryParameters || {}).live) {
  await live();
} else {
  const w = await build();
  await w.presentLarge(); // アプリから直接実行したときはプレビュー
}
Script.complete();
