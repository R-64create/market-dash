"""
マーケット一覧ダッシュボード
- ナスダック100先物 / S&P500先物 / ダウ先物 / VIX : Yahoo Finance (yfinance)
- Fear & Greed Index : CNN
- プットコールレシオ : CBOE（日次）
60秒ごとに自動更新
"""
import base64
from datetime import datetime, timedelta, timezone
from html import escape
from zoneinfo import ZoneInfo

import requests
import streamlit as st
import streamlit.components.v1 as components
import yfinance as yf

JST = ZoneInfo("Asia/Tokyo")
NY = ZoneInfo("America/New_York")
REFRESH_SEC = 60

UA = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
}

SYMBOLS = [
    # (ティッカー, 表示名, 小見出し, VIXのように「上昇=警戒」か)
    ("NQ=F", "ナスダック100先物", "E-mini NQ", False),
    ("ES=F", "S&P500先物", "E-mini ES", False),
    ("YM=F", "ダウ先物", "E-mini YM", False),
    ("BTC-USD", "ビットコイン", "BTC/USD", False),
]

# 「サンデー」タブに並べる「世界の株価」のページ（土日に取引されるIG証券のCFD）
# 追加したいときは ("表示名", "URL"), を1行足すだけ
SUNDAY_PAGES = [
    ("サンデーナスダック", "https://nikkei225jp.com/_ssi/if/?c=737"),
    ("サンデーダウ", "https://nikkei225jp.com/_ssi/if/?c=731"),
    ("サンデーゴールド", "https://nikkei225jp.com/_ssi/if/?c=738"),
    ("サンデーオイル", "https://nikkei225jp.com/_ssi/if/?c=739"),
    # ("サンデーシルバー", "URL"),
    # ("サンデープラチナ", "URL"),
    # ("サンデー銅", "URL"),
]
# サンデーの切り抜き範囲（「世界の株価」のページを幅 SUNDAY_PAGE_WIDTH px で読み込んだときの位置）
# 銘柄名〜価格〜チャート〜「高値・安値」の行までの四角を切り抜き、タイル幅に合わせて縮小する
# ずれていたらこの4つの数字を調整する
SUNDAY_PAGE_WIDTH = 720
SUNDAY_CROP_LEFT = 0
SUNDAY_CROP_TOP = 360   # ページ上部のメニュー・広告の高さぶん下げる
SUNDAY_CROP_HEIGHT = 500


RATING_JA = {
    "extreme fear": "極度の恐怖",
    "fear": "恐怖",
    "neutral": "中立",
    "greed": "強欲",
    "extreme greed": "極度の強欲",
}


# ───────────────────────── データ取得 ─────────────────────────
def prev_session_close(t, last: float, skip_thin_days: bool = True) -> float:
    """前の正規セッションの終値。
    感謝祭などの短縮・休場日は出来高が極端に少ないので飛ばす（moomoo等の前日比に合わせる）"""
    daily = t.history(period="1mo", interval="1d")
    daily = daily.dropna(subset=["Close"])
    if len(daily) < 2:
        return last
    past = daily.iloc[:-1]  # 最後の行は進行中（または直近）のセッション
    vol = past["Volume"]
    med = float(vol.median()) if len(vol) else 0.0
    if skip_thin_days and med > 0:
        past = past[vol >= med * 0.4]
    return float(past["Close"].iloc[-1]) if len(past) else float(daily["Close"].iloc[-2])


@st.cache_data(ttl=REFRESH_SEC, show_spinner=False)
def fetch_quote(symbol: str) -> dict:
    t = yf.Ticker(symbol)
    hist = t.history(period="5d", interval="5m", prepost=True)
    closes = hist["Close"].dropna()
    if closes.empty:
        raise ValueError("データなし")
    last = float(closes.iloc[-1])
    ts = closes.index[-1].to_pydatetime()

    # 暗号資産は土日も取引されるので、出来高で日を飛ばさない（前日比はUTC0時＝日本時間9時基準）
    prev = prev_session_close(t, last, skip_thin_days=not symbol.endswith("-USD"))

    spark = closes[closes.index >= closes.index[-1] - timedelta(hours=24)]
    return {
        "last": last,
        "prev": prev,
        "chg": last - prev,
        "pct": (last / prev - 1) * 100 if prev else 0.0,
        "ts": ts,
        "spark": [float(v) for v in spark.tolist()],
    }


@st.cache_data(ttl=REFRESH_SEC, show_spinner=False)
def fetch_vix() -> dict:
    """VIXの日足（ローソク足用のOHLC）。最後の行が当日（取引中は途中経過）"""
    daily = yf.Ticker("^VIX").history(period="6mo", interval="1d")
    daily = daily.dropna(subset=["Open", "High", "Low", "Close"])
    if len(daily) < 7:
        raise ValueError("データ不足")
    rows = [
        (idx.date().isoformat(), float(r.Open), float(r.High), float(r.Low), float(r.Close))
        for idx, r in daily.iterrows()
    ]
    return {"rows": rows, "ts": daily.index[-1].to_pydatetime()}


@st.cache_data(ttl=300, show_spinner=False)
def fetch_fear_greed() -> dict:
    url = "https://production.dataviz.cnn.io/index/fearandgreed/graphdata/"
    headers = {**UA, "Referer": "https://edition.cnn.com/", "Origin": "https://edition.cnn.com"}
    r = requests.get(url, headers=headers, timeout=15)
    r.raise_for_status()
    j = r.json()
    fg = j["fear_and_greed"]
    hist = j.get("fear_and_greed_historical", {}).get("data", [])
    return {
        "score": float(fg["score"]),
        "rating": fg.get("rating", ""),
        "ts": datetime.fromisoformat(fg["timestamp"]),
        "prev_close": fg.get("previous_close"),
        "week": fg.get("previous_1_week"),
        "month": fg.get("previous_1_month"),
        "year": fg.get("previous_1_year"),
        "days": daily_values(hist),
        "pc_rating": j.get("put_call_options", {}).get("rating", ""),
    }


def daily_values(hist: list) -> list[tuple[str, float]]:
    """CNNの履歴を「1日1つ（その日の最後の値）」にまとめる。最後の要素が今日（最新）"""
    by_day: dict[str, float] = {}
    for p in sorted(hist, key=lambda p: p["x"]):
        d = datetime.fromtimestamp(p["x"] / 1000, tz=timezone.utc).date().isoformat()
        by_day[d] = float(p["y"])
    return list(by_day.items())


def _cboe_day(day: str) -> dict | None:
    url = f"https://cdn.cboe.com/data/us/options/market_statistics/daily/{day}_daily_options"
    r = requests.get(url, headers=UA, timeout=15)
    if r.status_code != 200:
        return None
    ratios = {x["name"]: float(x["value"]) for x in r.json().get("ratios", [])}
    if "TOTAL PUT/CALL RATIO" not in ratios:
        return None
    return {
        "date": day,
        "total": ratios.get("TOTAL PUT/CALL RATIO"),
        "equity": ratios.get("EQUITY PUT/CALL RATIO"),
        "index": ratios.get("INDEX PUT/CALL RATIO"),
    }


@st.cache_data(ttl=600, show_spinner=False)
def fetch_put_call() -> dict:
    """直近2営業日分を探す（今日→過去へ、最大14日）"""
    found = []
    d = datetime.now(NY).date()
    for _ in range(14):
        if d.weekday() < 5:
            res = _cboe_day(d.isoformat())
            if res:
                found.append(res)
                if len(found) == 2:
                    break
        d -= timedelta(days=1)
    if not found:
        raise ValueError("CBOEのデータが見つかりません")
    latest = found[0]
    latest["prev"] = found[1] if len(found) > 1 else None
    return latest


def safe(fn, *args):
    try:
        return fn(*args), None
    except Exception as e:  # noqa: BLE001
        return None, f"{type(e).__name__}: {e}"


# ───────────────────────── 表示パーツ ─────────────────────────
def sparkline(values: list[float], color: str, w: int = 160, h: int = 36) -> str:
    """st.html は <svg> を取り除くため、SVGを画像(data URI)にして埋め込む"""
    if len(values) < 2:
        return ""
    lo, hi = min(values), max(values)
    rng = (hi - lo) or 1
    step = w / (len(values) - 1)
    pts = " ".join(f"{i*step:.1f},{h - (v - lo) / rng * (h - 4) - 2:.1f}" for i, v in enumerate(values))
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" preserveAspectRatio="none">'
        f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="1.6" '
        f'vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>'
    )
    b64 = base64.b64encode(svg.encode()).decode()
    return f'<img class="spark" alt="" src="data:image/svg+xml;base64,{b64}">'


def jst(ts: datetime) -> str:
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return ts.astimezone(JST).strftime("%m/%d %H:%M")


def quote_card(name, sub, inverse, q, err) -> str:
    if q is None:
        return (
            f'<div class="card"><div class="name">{name}<span>{sub}</span></div>'
            f'<div class="val muted">取得失敗</div><div class="foot">{escape(err or "")[:80]}</div></div>'
        )
    up = q["chg"] >= 0
    good = up != inverse  # VIXは上昇=警戒色
    cls = "up" if good else "down"
    color = "#2fb36b" if good else "#e5484d"
    arrow = "▲" if up else "▼"
    return (
        f'<div class="card"><div class="name">{name}<span>{sub}</span></div>'
        f'<div class="val">{q["last"]:,.2f}</div>'
        f'<div class="chg {cls}">{arrow} {q["chg"]:+,.2f}（{q["pct"]:+.2f}%）</div>'
        f'{sparkline(q["spark"], color)}'
        f'<div class="foot">前日比・{jst(q["ts"])} 時点</div></div>'
    )


def fg_color(score: float) -> str:
    if score < 25:
        return "#e5484d"
    if score < 45:
        return "#f08c3a"
    if score < 55:
        return "#c9c9c9"
    if score < 75:
        return "#7cc96b"
    return "#2fb36b"


def fg_card(fg, err) -> str:
    if fg is None:
        return (
            f'<div class="card wide"><div class="name">Fear &amp; Greed Index<span>CNN</span></div>'
            f'<div class="val muted">取得失敗</div><div class="foot">{escape(err or "")[:80]}</div></div>'
        )
    s = fg["score"]
    rating = RATING_JA.get(fg["rating"], fg["rating"])

    days = fg.get("days") or []

    def past(k):
        if len(days) <= k:
            return ""
        d, v = days[-1 - k]
        return (f'<div class="past"><span>{k}営業日前</span>'
                f'<b style="color:{fg_color(v)}">{v:.0f}</b>'
                f'<small>{d[5:].replace("-", "/")}</small></div>')

    return (
        f'<div class="card wide"><div class="name">Fear &amp; Greed Index<span>CNN</span></div>'
        f'<div class="fgtop"><div class="val" style="color:{fg_color(s)}">{s:.0f}</div>'
        f'<div class="rating" style="color:{fg_color(s)}">{escape(rating)}</div></div>'
        f'<div class="gauge"><i style="left:{s:.1f}%"></i></div>'
        f'<div class="ticks"><span>0</span><span>25</span><span>45</span><span>55</span><span>75</span><span>100</span></div>'
        f'<div class="pasts">{"".join(past(k) for k in range(1, 6))}</div>'
        f'{fg_line(days, 60)}'
        f'<div class="foot">{jst(fg["ts"])} 時点・グラフは直近60営業日</div></div>'
    )


def fg_line(days: list[tuple[str, float]], n: int) -> str:
    """F&Gの直近n営業日の折れ線グラフ（SVG画像）"""
    if len(days) < 2:
        return ""
    seq = days[-n:]
    vals = [v for _, v in seq]
    lo = max(0.0, min(vals) - 5)
    hi = min(100.0, max(vals) + 5)
    if hi - lo < 10:
        hi, lo = min(100.0, hi + 5), max(0.0, lo - 5)
    W, H, R = 600, 170, 26  # 右側R pxは目盛り
    step = (W - R) / (len(seq) - 1)
    y = lambda v: 6 + (hi - v) / (hi - lo) * (H - 22)
    out = []
    for g in (25, 45, 55, 75):
        if lo < g < hi:
            out.append(f'<line x1="0" x2="{W-R}" y1="{y(g):.1f}" y2="{y(g):.1f}" stroke="#3a4254" stroke-dasharray="3 4"/>')
            out.append(f'<text x="{W-R+4}" y="{y(g)+4:.1f}" font-size="12" fill="#8a93a6" font-family="sans-serif">{g}</text>')
    pts = " ".join(f"{i*step:.1f},{y(v):.1f}" for i, v in enumerate(vals))
    col = fg_color(vals[-1])
    out.append(f'<polyline points="{pts}" fill="none" stroke="{col}" stroke-width="2.2" stroke-linejoin="round"/>')
    out.append(f'<circle cx="{(len(vals)-1)*step:.1f}" cy="{y(vals[-1]):.1f}" r="4" fill="{col}"/>')
    for i in (0, len(seq) // 2, len(seq) - 1):
        d = seq[i][0][5:].replace("-", "/")
        anchor = "start" if i == 0 else "end" if i == len(seq) - 1 else "middle"
        out.append(f'<text x="{i*step:.1f}" y="{H-3}" font-size="12" fill="#8a93a6" '
                   f'text-anchor="{anchor}" font-family="sans-serif">{d}</text>')
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}">' + "".join(out) + "</svg>"
    b64 = base64.b64encode(svg.encode()).decode()
    return f'<img class="candle" alt="F&amp;G 推移" src="data:image/svg+xml;base64,{b64}">'


def vix_color(v: float) -> str:
    if v < 15:
        return "#2fb36b"
    if v < 20:
        return "#7cc96b"
    if v < 30:
        return "#f08c3a"
    return "#e5484d"


VIX_LABEL = [(15, "安定"), (20, "平常"), (30, "警戒"), (999, "恐怖")]


def vix_card(vx, err) -> str:
    if vx is None:
        return (
            f'<div class="card wide"><div class="name">VIX指数<span>恐怖指数</span></div>'
            f'<div class="val muted">取得失敗</div><div class="foot">{escape(err or "")[:80]}</div></div>'
        )
    rows = vx["rows"]
    last, prev = rows[-1][4], rows[-2][4]
    chg, pct = last - prev, (last / prev - 1) * 100
    label = next(t for lim, t in VIX_LABEL if last < lim)
    cls = "down" if chg >= 0 else "up"  # VIX上昇=警戒色
    arrow = "▲" if chg >= 0 else "▼"
    pos = min(last, 50) / 50 * 100

    def past(k):
        d, _, _, _, c = rows[-1 - k]
        return (f'<div class="past"><span>{k}営業日前</span>'
                f'<b style="color:{vix_color(c)}">{c:.2f}</b>'
                f'<small>{d[5:].replace("-", "/")}</small></div>')

    return (
        f'<div class="card wide"><div class="name">VIX指数<span>恐怖指数</span></div>'
        f'<div class="fgtop"><div class="val" style="color:{vix_color(last)}">{last:.2f}</div>'
        f'<div class="rating" style="color:{vix_color(last)}">{label}</div>'
        f'<div class="chg {cls}">{arrow} {chg:+.2f}（{pct:+.2f}%）</div></div>'
        f'<div class="gauge vix"><i style="left:{pos:.1f}%"></i></div>'
        f'<div class="ticks vix"><span>0</span><span>15</span><span>20</span><span>30</span><span>50+</span></div>'
        f'<div class="pasts">{"".join(past(k) for k in range(1, 6))}</div>'
        f'{ohlc_candles(rows, 60)}'
        f'<div class="foot">日足・直近60営業日のローソク足・{rows[-1][0][5:].replace("-", "/")}（米国時間）分</div></div>'
    )


def ohlc_candles(rows: list, n: int) -> str:
    """日足OHLCのローソク足（SVG画像）。陽線=赤の中空・陰線=緑の塗りつぶし"""
    bars = rows[-n:]
    lo = min(r[3] for r in bars)
    hi = max(r[2] for r in bars)
    pad = (hi - lo) * 0.05 or 1
    lo, hi = lo - pad, hi + pad
    W, H, R = 600, 190, 30
    pw = (W - R) / len(bars)
    y = lambda v: 6 + (hi - v) / (hi - lo) * (H - 22)
    out = []
    for g in (15, 20, 30, 40):
        if lo < g < hi:
            out.append(f'<line x1="0" x2="{W-R}" y1="{y(g):.1f}" y2="{y(g):.1f}" stroke="#3a4254" stroke-dasharray="3 4"/>')
            out.append(f'<text x="{W-R+4}" y="{y(g)+4:.1f}" font-size="12" fill="#8a93a6" font-family="sans-serif">{g}</text>')
    for i, (d, o, h, l, c) in enumerate(bars):
        cx = i * pw + pw / 2
        up = c >= o
        col = "#e5484d" if up else "#2fb36b"  # 陽線=赤の中空 / 陰線=緑の塗りつぶし
        top, bot = y(max(o, c)), y(min(o, c))
        bh = max(bot - top, 1.2)
        # ヒゲは実体の上下だけ描く（中空の実体の中を通らないように）
        out.append(f'<line x1="{cx:.1f}" x2="{cx:.1f}" y1="{y(h):.1f}" y2="{top:.1f}" stroke="{col}" stroke-width="1"/>')
        out.append(f'<line x1="{cx:.1f}" x2="{cx:.1f}" y1="{top + bh:.1f}" y2="{y(l):.1f}" stroke="{col}" stroke-width="1"/>')
        if up:
            out.append(f'<rect x="{cx - pw*0.35 + 0.5:.1f}" y="{top:.1f}" width="{pw*0.7 - 1:.1f}" '
                       f'height="{bh:.1f}" fill="none" stroke="{col}" stroke-width="1"/>')
        else:
            out.append(f'<rect x="{cx - pw*0.35:.1f}" y="{top:.1f}" width="{pw*0.7:.1f}" '
                       f'height="{bh:.1f}" fill="{col}"/>')
    for i in (0, len(bars) // 2, len(bars) - 1):
        d = bars[i][0][5:].replace("-", "/")
        anchor = "start" if i == 0 else "end" if i == len(bars) - 1 else "middle"
        out.append(f'<text x="{i*pw + pw/2:.1f}" y="{H-3}" font-size="12" fill="#8a93a6" '
                   f'text-anchor="{anchor}" font-family="sans-serif">{d}</text>')
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}">' + "".join(out) + "</svg>"
    b64 = base64.b64encode(svg.encode()).decode()
    return f'<img class="candle" alt="VIX ローソク足" src="data:image/svg+xml;base64,{b64}">'


def _rate(v: float) -> str:
    return ("extreme fear" if v < 25 else "fear" if v < 45 else
            "neutral" if v < 55 else "greed" if v < 75 else "extreme greed")


def pc_card(pc, err, fg) -> str:
    if pc is None:
        return (
            f'<div class="card wide"><div class="name">プットコールレシオ<span>CBOE</span></div>'
            f'<div class="val muted">取得失敗</div><div class="foot">{escape(err or "")[:80]}</div></div>'
        )
    prev = pc.get("prev") or {}

    def row(label, key, hint):
        v = pc.get(key)
        if v is None:
            return ""
        p = prev.get(key)
        diff = f'<small class="{"down" if v > p else "up"}">{v - p:+.2f}</small>' if p is not None else ""
        return (f'<div class="pcrow"><div><b>{label}</b><small>{hint}</small></div>'
                f'<div class="pcval">{v:.2f}{diff}</div></div>')

    cnn = ""
    if fg and fg.get("pc_rating"):
        cnn = f'<div class="foot">CNNの判定（5日平均）：{escape(RATING_JA.get(fg["pc_rating"], fg["pc_rating"]))}</div>'
    return (
        f'<div class="card wide"><div class="name">プットコールレシオ<span>CBOE 日次</span></div>'
        f'{row("トータル", "total", "全オプション")}'
        f'{row("株式", "equity", "個別株のみ・センチメント向き")}'
        f'{row("指数", "index", "SPXなど・ヘッジ需要")}'
        f'<div class="foot">{pc["date"]}（米国時間）分・右の数字は前営業日比</div>{cnn}'
        f'<div class="foot">高いほどプット（下落への備え）が多い＝弱気寄り</div></div>'
    )


CSS = """
<style>
:root{--up:#2fb36b;--down:#e5484d;--card:#161b26;--line:#262d3d;--muted:#8a93a6}
.block-container{padding-top:1.2rem;padding-bottom:2rem;max-width:960px}
.dash{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
.card{color:#eef1f6;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px 14px;min-width:0}
.card.wide{grid-column:1/-1}
.name{font-size:13px;color:#cfd5e1;font-weight:600;display:flex;justify-content:space-between;gap:6px}
.name span{color:var(--muted);font-weight:400;font-size:11px;white-space:nowrap}
.val{font-size:clamp(22px,6vw,30px);font-weight:700;line-height:1.15;margin-top:4px;font-variant-numeric:tabular-nums}
.val.muted{color:var(--muted);font-size:18px}
.chg{font-size:13px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.up{color:var(--up)}.down{color:var(--down)}
.spark{width:100%;height:36px;display:block;margin-top:6px}
.foot{font-size:11px;color:var(--muted);margin-top:4px}
.fgtop{display:flex;align-items:baseline;gap:10px}
.fgtop .val{font-size:44px}
.rating{font-size:18px;font-weight:700}
.gauge{position:relative;height:10px;border-radius:5px;margin:10px 0 2px;
 background:linear-gradient(90deg,#e5484d 0 25%,#f08c3a 25% 45%,#9aa1ad 45% 55%,#7cc96b 55% 75%,#2fb36b 75%)}
.gauge i{position:absolute;top:-4px;width:4px;height:18px;margin-left:-2px;background:#fff;border-radius:2px;box-shadow:0 0 0 2px #0e1117}
.ticks{position:relative;height:14px;font-size:10px;color:var(--muted)}
.ticks span{position:absolute;transform:translateX(-50%)}
.ticks span:nth-child(1){left:0;transform:none}.ticks span:nth-child(2){left:25%}
.ticks span:nth-child(3){left:45%}.ticks span:nth-child(4){left:55%}
.ticks span:nth-child(5){left:75%}.ticks span:nth-child(6){right:0;transform:none}
 .gauge.vix{background:linear-gradient(90deg,#2fb36b 0 30%,#7cc96b 30% 40%,#f08c3a 40% 60%,#e5484d 60%)}
.ticks.vix span:nth-child(1){left:0;transform:none}.ticks.vix span:nth-child(2){left:30%}
.ticks.vix span:nth-child(3){left:40%}.ticks.vix span:nth-child(4){left:60%}
.ticks.vix span:nth-child(5){right:0;left:auto;transform:none}
.fgtop .chg{margin-left:auto}
.pasts{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:5px;margin-top:10px}
.candle{width:100%;height:auto;display:block;margin-top:10px}
.past{background:#0e1117;border-radius:10px;padding:6px 2px;text-align:center}
.past span{display:block;font-size:10px;color:var(--muted);white-space:nowrap}
.past b{font-size:18px}.past small{display:block;font-size:10px;color:var(--muted)}
.pcrow{display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--line)}
.pcrow b{font-size:15px}.pcrow small{display:block;font-size:11px;color:var(--muted)}
.pcval{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums;text-align:right}
.pcval small{font-size:12px;font-weight:600}
.pcval small.up{color:var(--up)}.pcval small.down{color:var(--down)}
</style>
"""


# ───────────────────────── 画面 ─────────────────────────
st.set_page_config(page_title="マーケット一覧", page_icon="📈", layout="centered")
st.html(CSS)

st.markdown("### マーケット一覧")

# 引っぱって更新：画面の一番上で下に引っぱると、見えないこのボタンが押されて最新データを取り直す
with st.container(key="pull_refresh_box"):
    if st.button("更新", key="pull_refresh"):
        st.cache_data.clear()




@st.fragment(run_every=REFRESH_SEC)
def dashboard():
    cards = []
    for sym, name, sub, inverse in SYMBOLS:
        q, err = safe(fetch_quote, sym)
        cards.append(quote_card(name, sub, inverse, q, err))
    vx, vx_err = safe(fetch_vix)
    fg, fg_err = safe(fetch_fear_greed)
    pc, pc_err = safe(fetch_put_call)
    cards.append(vix_card(vx, vx_err))
    cards.append(fg_card(fg, fg_err))
    cards.append(pc_card(pc, pc_err, fg))
    st.html(CSS + '<div class="dash">' + "".join(cards) + "</div>")
    st.caption(
        f"最終チェック {datetime.now(JST):%H:%M:%S}（{REFRESH_SEC}秒ごとに自動更新）・"
        "先物・VIX・ビットコインはYahoo Finance経由のため10〜15分程度遅れることがあります・"
        f"{APP_VERSION}"
    )


def sunday_grid_html(pages) -> str:
    tiles = "".join(
        f'<div class="t"><div class="h"><b>{escape(n)}</b>'
        f'</div>'
        f'<div class="w"><iframe src="{escape(u)}" loading="lazy" scrolling="no"></iframe></div></div>'
        for n, u in pages
    )
    return f"""
<style>
body{{margin:0;font-family:sans-serif;color:#eef1f6;background:transparent}}
.g{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}}
@media(max-width:520px){{.g{{gap:6px}}.t{{padding:6px;border-radius:10px}}.h{{font-size:12px;margin-bottom:4px}}}}
.t{{background:#161b26;border:1px solid #262d3d;border-radius:14px;padding:10px;min-width:0}}
.h{{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-size:14px}}
.h a{{color:#8ab4ff;font-size:12px;text-decoration:none}}
.w{{position:relative;overflow:hidden;border-radius:8px;background:#fff}}
.w iframe{{position:absolute;left:0;top:0;width:{SUNDAY_PAGE_WIDTH}px;height:{SUNDAY_CROP_TOP + SUNDAY_CROP_HEIGHT + 300}px;
  border:0;transform-origin:0 0;pointer-events:none}}  /* 触ってもチャートが動かないように */
</style>
<div class="g">{tiles}</div>
<script>
const CROP_TOP={SUNDAY_CROP_TOP}, CROP_H={SUNDAY_CROP_HEIGHT}, CROP_L={SUNDAY_CROP_LEFT};
const VIEW_W={SUNDAY_PAGE_WIDTH} - CROP_L;
function fit(){{
  document.querySelectorAll('.w').forEach(w=>{{
    const k=w.clientWidth/VIEW_W;
    w.style.height=(CROP_H*k)+'px';
    const f=w.querySelector('iframe');
    f.style.transform='scale('+k+') translate(-'+CROP_L+'px,-'+CROP_TOP+'px)';
  }});
  const h=document.body.scrollHeight;
  window.parent.postMessage({{isStreamlitMessage:true,type:'streamlit:setFrameHeight',height:h}},'*');
}}
new ResizeObserver(fit).observe(document.body);
fit();
</script>
"""


# ───────────────────────── 左右スワイプ ─────────────────────────
# Streamlitのタブ（マーケット／サンデー）を横に並べ、スワイプでつながって動くようにする。
# 親ページ（Streamlit本体）に小さなCSSとJSを入れて、タブの中身を横スクロールに変えている。
SWIPE_JS = """
<script>
(function(){
const doc = window.parent.document;
function setup(){
  const wrap = doc.querySelector('.st-key-swipe');
  if (!wrap) { setTimeout(setup, 300); return; }
  if (wrap.dataset.swipeReady) return;
  wrap.dataset.swipeReady = '1';
  // 上の「マーケット／サンデー」の見出し（下線はスワイプに合わせて動く）
  let nav = doc.getElementById('swipe-nav');
  if (!nav) {
    nav = doc.createElement('div');
    nav.id = 'swipe-nav';
    nav.innerHTML = '<button>マーケット</button><button>サンデー</button><i></i>';
    wrap.parentElement.insertBefore(nav, wrap);
  }
  const btns = [...nav.querySelectorAll('button')], bar = nav.querySelector('i');
  function paint(){
    const w = wrap.clientWidth || 1, f = Math.min(1, Math.max(0, wrap.scrollLeft / w));
    const a = btns[0], b = btns[1];
    bar.style.left = (a.offsetLeft + (b.offsetLeft - a.offsetLeft) * f) + 'px';
    bar.style.width = (a.offsetWidth + (b.offsetWidth - a.offsetWidth) * f) + 'px';
    btns.forEach((x, i) => x.classList.toggle('on', Math.round(f) === i));
  }
  wrap.addEventListener('scroll', paint, {passive: true});
  window.parent.addEventListener('resize', paint);
  btns.forEach((x, i) => x.addEventListener('click',
    () => wrap.scrollTo({left: i * wrap.clientWidth, behavior: 'smooth'})));
  paint();
}
setup();

// 画面中央下の「一番上に戻る」ボタン（少し下にスクロールすると現れる）
function setupTop(){
  if (doc.getElementById('to-top')) return;
  const btn = doc.createElement('button');
  btn.id = 'to-top';
  btn.setAttribute('aria-label', '一番上に戻る');
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" '
    + 'stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 14l6-6 6 6"/></svg>';
  doc.body.appendChild(btn);
  // Streamlitはページ全体ではなく中の枠（stMain）がスクロールする
  const scroller = () => doc.querySelector('[data-testid="stMain"]') || doc.scrollingElement;
  btn.addEventListener('click', () => {
    scroller().scrollTo({top: 0, behavior: 'smooth'});
    window.parent.scrollTo({top: 0, behavior: 'smooth'});
  });
  const toggle = () => {
    const y = Math.max(scroller().scrollTop || 0, window.parent.scrollY || 0);
    btn.classList.toggle('show', y > 300);
  };
  scroller().addEventListener('scroll', toggle, {passive: true});
  window.parent.addEventListener('scroll', toggle, {passive: true});
  toggle();
}
setupTop();

// 引っぱって更新（一番上で下に引っぱって離すと更新）
function setupPull(){
  if (doc.getElementById('ptr')) return;
  const ind = doc.createElement('div');
  ind.id = 'ptr';
  ind.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" '
    + 'stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M6 13l6 6 6-6"/></svg>';
  doc.body.appendChild(ind);
  const scroller = () => doc.querySelector('[data-testid="stMain"]') || doc.scrollingElement;
  const TH = 80;            // これ以上引っぱって離すと更新
  let y0 = null, x0 = 0, dy = 0, busy = false;
  const show = (d) => {
    const p = Math.min(d, 130);
    ind.style.transition = 'none';
    ind.style.opacity = Math.min(1, p / TH);
    ind.style.transform = 'translateY(' + (p * 0.6 - 20) + 'px)';
    ind.classList.toggle('ready', d >= TH);
  };
  const hide = () => {
    ind.style.transition = 'transform .25s, opacity .25s';
    ind.style.opacity = 0; ind.style.transform = 'translateY(-60px)';
    ind.classList.remove('ready', 'spin');
  };
  doc.addEventListener('touchstart', (e) => {
    if (busy || e.touches.length !== 1) return;
    if ((scroller().scrollTop || 0) > 0 || (window.parent.scrollY || 0) > 0) { y0 = null; return; }
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; dy = 0;
  }, {passive: true});
  doc.addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    const t = e.touches[0], d = t.clientY - y0, dx = Math.abs(t.clientX - x0);
    if (d <= 0 || dx > d) { if (dx > 12) { y0 = null; hide(); } return; }  // 横スワイプは無視
    dy = d; show(d);
  }, {passive: true});
  doc.addEventListener('touchend', () => {
    if (y0 === null) return;
    y0 = null;
    if (dy < TH) { hide(); return; }
    const b = doc.querySelector('.st-key-pull_refresh button');
    if (!b) { hide(); return; }
    busy = true;
    ind.style.transition = 'transform .2s';
    ind.style.opacity = 1; ind.style.transform = 'translateY(24px)';
    ind.classList.remove('ready'); ind.classList.add('spin');
    b.click();
    setTimeout(() => { busy = false; hide(); }, 1800);
  }, {passive: true});
}
setupPull();
})();
</script>
"""


# 2つの画面を横に並べ、左右スワイプで切り替える（つながって動く）
# 横スクロールのCSSはページ本体に直接入れる（JSが動かない環境でもスワイプはできる）
SWIPE_CSS = """<style>
  .st-key-swipe{flex-wrap:nowrap!important;gap:0!important;overflow-x:auto!important;overflow-y:hidden;
    scroll-snap-type:x mandatory;scrollbar-width:none;overscroll-behavior-x:contain;
    -webkit-overflow-scrolling:touch;align-items:flex-start!important}
  .st-key-swipe::-webkit-scrollbar{display:none}
  .st-key-swipe>*{flex:0 0 100%!important;width:100%!important;min-width:100%!important;max-width:100%!important;
    scroll-snap-align:start;scroll-snap-stop:always;box-sizing:border-box}
  /* サンデー側の埋め込みは指の操作を受け取らない（スワイプを邪魔しない・チャート固定） */
  .st-key-pg_sunday iframe{pointer-events:none}
  #swipe-nav{position:relative;display:flex;border-bottom:1px solid #2a3142;margin:4px 0 12px}
  #swipe-nav button{flex:0 0 auto;background:none;border:0;color:#9aa3b5;font-size:16px;
    padding:10px 16px;cursor:pointer;font-family:inherit}
  #swipe-nav button.on{color:#ff4b4b}
  #swipe-nav i{position:absolute;bottom:-1px;left:0;height:3px;background:#ff4b4b;border-radius:2px;transition:none}
  .st-key-pull_refresh_box{display:none!important}
  #ptr{position:fixed;left:50%;top:0;z-index:999991;width:40px;height:40px;margin-left:-20px;border-radius:50%;
    background:#161b26;border:1px solid #2f3747;color:#eef1f6;display:flex;align-items:center;justify-content:center;
    box-shadow:0 4px 14px rgba(0,0,0,.45);transform:translateY(-60px);opacity:0;pointer-events:none}
  #ptr svg{transition:transform .15s}
  #ptr.ready svg{transform:rotate(180deg)}
  #ptr.spin svg{animation:ptrspin .8s linear infinite}
  @keyframes ptrspin{to{transform:rotate(360deg)}}
  #to-top{position:fixed;left:50%;bottom:calc(18px + env(safe-area-inset-bottom));z-index:999990;
    width:48px;height:48px;margin-left:-24px;border-radius:50%;border:1px solid #2f3747;
    background:rgba(22,27,38,.92);color:#eef1f6;display:flex;align-items:center;justify-content:center;
    box-shadow:0 4px 14px rgba(0,0,0,.45);cursor:pointer;opacity:0;pointer-events:none;
    transform:translateY(8px);transition:opacity .2s,transform .2s;-webkit-tap-highlight-color:transparent}
  #to-top.show{opacity:1;pointer-events:auto;transform:none}
  @media (prefers-reduced-motion: reduce){#to-top{transition:none}}
  </style>"""
st.html(SWIPE_CSS)
APP_VERSION = "v9"
# 見出し（マーケット／サンデー）を作るJSは、ページの上のほうで読み込む
components.html(SWIPE_JS, height=0)

with st.container(horizontal=True, wrap=False, gap=None, key="swipe"):
    with st.container(key="pg_market"):
        dashboard()
    with st.container(key="pg_sunday"):
        st.caption("土日に取引されるIG証券のCFD（表示は「世界の株価」）。月曜の寄り付きの目安に")
        # スマホ（1列）でも全部入る高さ。中身に合わせて自動で縮む
        components.html(sunday_grid_html(SUNDAY_PAGES), height=(len(SUNDAY_PAGES) + 1) // 2 * 400)


