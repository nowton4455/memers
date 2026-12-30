"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Copy,
  ExternalLink,
  Globe,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
  Zap,
} from "lucide-react";

// Pump.fun-style coin page. Every number is real DexScreener/GeckoTerminal
// data from /api/coin; trading itself happens on Raydium/Jupiter (external
// links) — this page never simulates a trade. Comments come from
// /api/comments (Vercel Blob) and are wallet-less, so names are not verified.

type Coin = {
  mint: string;
  name: string;
  symbol: string;
  image: string;
  header: string;
  description: string;
  socials: { type: string; url: string }[];
  pool: {
    address: string;
    dexId: string;
    dexScreenerUrl: string | null;
    quoteSymbol: string;
    quoteAddress: string;
    pairCreatedAt: number | null;
    pairCount: number;
  };
  priceUsd: number | null;
  priceNative: number | null;
  marketCap: number | null;
  fdv: number | null;
  liquidityUsd: number | null;
  volume: { h24: number | null; h6: number | null; h1: number | null; m5: number | null };
  txns: {
    h24: { buys: number | null; sells: number | null };
    h1: { buys: number | null; sells: number | null };
  };
  priceChange: { m5: number | null; h1: number | null; h6: number | null; h24: number | null };
  pools: {
    dexId: string;
    dex: string;
    poolAddress: string;
    quoteSymbol: string;
    quoteAddress: string;
    priceUsd: number | null;
    priceNative: number | null;
    liquidityUsd: number | null;
    volume24h: number | null;
    volume1h: number | null;
    buys24h: number | null;
    sells24h: number | null;
    pairCreatedAt: number | null;
    dexScreenerUrl: string | null;
    tradeUrl: string | null;
  }[];
  sources: { dexId: string; label: string; live: boolean; poolCount: number }[];
  links: {
    jupiter: string;
    raydium: string | null;
    raydiumPool: string | null;
    pumpFun: string | null;
  };
  bonding: {
    status: "bonding" | "migrated";
    progressPct: number | null;
    completedAt: string | null;
    migratedPool: string | null;
    source: string;
  } | null;
  creator: {
    address: string | null;
    holdingPct: number | null;
    holders: number | null;
    mintAuthority: string | null;
    freezeAuthority: string | null;
    fees: number | null;
    feesNote: string;
    source: string | null;
  };
};

type Trade = {
  kind: "buy" | "sell";
  tokenAmount: number | null;
  counterAmount: number | null;
  volumeUsd: number | null;
  priceUsd: number | null;
  trader: string | null;
  txHash: string | null;
  timestamp: string | null;
};

type Comment = { id: string; name: string; comment: string; createdAt: string };

const money = (n: number | null) =>
  n === null
    ? "—"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        notation: "compact",
        maximumFractionDigits: 2,
      }).format(n);

const price = (n: number | null) => {
  if (n === null) return "—";
  if (n >= 1) return `$${n.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  // Memecoin prices need significant digits, not fixed decimals.
  return `$${n.toPrecision(3)}`;
};

const amount = (n: number | null) =>
  n === null
    ? "—"
    : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(n);

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

function age(createdAt: number | null, now: number) {
  if (!createdAt) return "—";
  const mins = Math.max(0, Math.floor((now - createdAt) / 60000));
  if (mins < 60) return `${mins}m`;
  if (mins < 60 * 24) return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
}

function ago(iso: string | null, now: number) {
  if (!iso) return "";
  const secs = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (secs < 60) return `${secs}s ago`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return `${Math.floor(secs / 86400)}d ago`;
}

const card: React.CSSProperties = {
  border: "1px solid #22242d",
  background: "#101114",
  borderRadius: 8,
  padding: 20,
};
const label: React.CSSProperties = { fontSize: 12, color: "#6b7280", textTransform: "uppercase", letterSpacing: 0.5 };
const muted: React.CSSProperties = { color: "#a1a1aa", fontSize: 14 };
const badge: React.CSSProperties = {
  display: "inline-flex", gap: 6, alignItems: "center", fontSize: 12, fontWeight: 600,
  color: "#d4d4d8", border: "1px solid #2e2d3e", background: "#17181d",
  borderRadius: 999, padding: "3px 10px",
};

export default function CoinPage() {
  const params = useParams<{ address: string }>();
  const address = typeof params?.address === "string" ? params.address : "";
  const router = useRouter();
  const [coin, setCoin] = useState<Coin | null>(null);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState("");
  const [trades, setTrades] = useState<Trade[]>([]);
  const [tradesError, setTradesError] = useState("");
  const [tradesUpdatedAt, setTradesUpdatedAt] = useState("");
  const [comments, setComments] = useState<Comment[]>([]);
  const [commentsError, setCommentsError] = useState("");
  const [name, setName] = useState("");
  const [commentText, setCommentText] = useState("");
  const [posting, setPosting] = useState(false);
  const [copied, setCopied] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const poolRef = useRef<string>("");

  const loadCoin = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`/api/coin?address=${encodeURIComponent(address)}`, { signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Unable to load this coin");
        setCoin(data.coin);
        poolRef.current = data.coin.pool.address;
        setUpdatedAt(data.updatedAt);
        setError("");
      } catch (e) {
        if (signal?.aborted) return;
        setError(e instanceof Error ? e.message : "Unable to load this coin");
      }
    },
    [address],
  );

  const loadTrades = useCallback(
    async (signal?: AbortSignal) => {
      if (!poolRef.current) return;
      try {
        const res = await fetch(
          `/api/coin?address=${encodeURIComponent(address)}&pool=${encodeURIComponent(poolRef.current)}`,
          { signal },
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Trades unavailable");
        setTrades(data.trades);
        setTradesUpdatedAt(data.updatedAt || new Date().toISOString());
        setTradesError("");
      } catch (e) {
        if (signal?.aborted) return;
        setTradesError(e instanceof Error ? e.message : "Trades unavailable");
      }
    },
    [address],
  );

  const loadComments = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`/api/comments?address=${encodeURIComponent(address)}`, { signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Comments unavailable");
        setComments(data.comments);
        setCommentsError("");
      } catch (e) {
        if (signal?.aborted) return;
        setCommentsError(e instanceof Error ? e.message : "Comments unavailable");
      }
    },
    [address],
  );

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await loadCoin(controller.signal);
      await loadTrades(controller.signal);
    })();
    void loadComments(controller.signal);
    const tradesTimer = setInterval(() => {
      if (document.visibilityState === "visible") void loadTrades();
    }, 15000);
    const coinTimer = setInterval(() => {
      if (document.visibilityState === "visible") void loadCoin();
    }, 30000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      controller.abort();
      clearInterval(tradesTimer);
      clearInterval(coinTimer);
      clearInterval(clock);
    };
  }, [loadCoin, loadTrades, loadComments]);

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(""), 2000);
    } catch {
      setCopied("");
    }
  };

  const copyCoin = () => {
    if (!coin) return;
    // Same prefill contract the trending page uses for the home create form.
    sessionStorage.setItem(
      "memers-copy-v1",
      JSON.stringify({
        mint: coin.mint,
        name: coin.name,
        symbol: coin.symbol,
        image: coin.image,
        description: coin.description,
        marketCap: coin.marketCap ?? 0,
        buys: coin.txns.h1.buys ?? 0,
        url: coin.pool.dexScreenerUrl ?? "",
      }),
    );
    router.push("/");
  };

  const postComment = async () => {
    setPosting(true);
    try {
      const res = await fetch("/api/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, name, comment: commentText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Comment could not be saved");
      setComments((prev) => [data.comment, ...prev]);
      setCommentText("");
      setCommentsError("");
    } catch (e) {
      setCommentsError(e instanceof Error ? e.message : "Comment could not be saved");
    } finally {
      setPosting(false);
    }
  };

  if (!coin) {
    return (
      <section className="trending-page">
        {error ? (
          <>
            <p role="alert" className="pools-error">{error}</p>
            <Link href="/trending" className="primary-action">Browse trending coins</Link>
          </>
        ) : (
          <div className="pools-empty">Loading coin…</div>
        )}
      </section>
    );
  }

  const change = (v: number | null) =>
    v === null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
  const changeColor = (v: number | null) =>
    v === null ? "#a1a1aa" : v >= 0 ? "#4ade80" : "#f87171";
  const stats: [string, string][] = [
    ["Price", price(coin.priceUsd)],
    ["Market cap", money(coin.marketCap)],
    ["FDV", money(coin.fdv)],
    ["Liquidity", money(coin.liquidityUsd)],
    ["Volume 24h", money(coin.volume.h24)],
    ["Volume 1h", money(coin.volume.h1)],
    ["Buys 24h", coin.txns.h24.buys?.toLocaleString() ?? "—"],
    ["Sells 24h", coin.txns.h24.sells?.toLocaleString() ?? "—"],
    ["Pair age", age(coin.pool.pairCreatedAt, now)],
    ["DEX", `${coin.pool.dexId} · ${coin.pool.quoteSymbol} pair`],
  ];

  return (
    <section className="trending-page" style={{ maxWidth: 1200 }}>
      {coin.header && (
        <img
          src={coin.header}
          alt=""
          style={{ width: "100%", maxHeight: 180, objectFit: "cover", borderRadius: 8, marginBottom: 16 }}
          onError={(e) => { e.currentTarget.style.display = "none"; }}
        />
      )}

      {/* Token header */}
      <div style={{ ...card, display: "flex", flexWrap: "wrap", gap: 16, alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", gap: 16, alignItems: "center", minWidth: 0 }}>
          {coin.image ? (
            <img className="coin-logo" style={{ width: 64, height: 64 }} src={coin.image} alt={coin.name}
              onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />
          ) : (
            <div className="coin-logo" style={{ width: 64, height: 64, fontSize: 24 }}>{coin.name.charAt(0)}</div>
          )}
          <div style={{ minWidth: 0 }}>
            <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.2 }}>
              {coin.name} <span style={{ color: "#a1a1aa", fontSize: 18 }}>${coin.symbol}</span>
            </h1>
            <button
              onClick={() => copyText(coin.mint, "mint")}
              title="Copy contract address"
              style={{ display: "inline-flex", gap: 6, alignItems: "center", color: "#a1a1aa", fontSize: 13, wordBreak: "break-all", textAlign: "left" }}
            >
              {coin.mint} <Copy size={14} /> {copied === "mint" ? "Copied!" : ""}
            </button>
            <div style={{ display: "flex", gap: 12, marginTop: 6, flexWrap: "wrap" }}>
              {coin.socials.map((s) => (
                <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer"
                  style={{ ...muted, display: "inline-flex", gap: 4, alignItems: "center", textTransform: "capitalize" }}>
                  <Globe size={14} /> {s.type}
                </a>
              ))}
              {coin.pool.dexScreenerUrl && (
                <a href={coin.pool.dexScreenerUrl} target="_blank" rel="noopener noreferrer"
                  style={{ ...muted, display: "inline-flex", gap: 4, alignItems: "center" }}>
                  <Activity size={14} /> DexScreener
                </a>
              )}
              <a href={`https://solscan.io/token/${coin.mint}`} target="_blank" rel="noopener noreferrer"
                style={{ ...muted, display: "inline-flex", gap: 4, alignItems: "center" }}>
                <Search size={14} /> Solscan
              </a>
            </div>
            {(coin.sources ?? []).length > 0 && (
              <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }} aria-label="Live trading venues">
                {coin.sources.map((s) => (
                  <span key={s.dexId} style={badge}>
                    <span style={{ width: 7, height: 7, borderRadius: "50%", background: "#4ade80", display: "inline-block" }} />
                    {s.label} live{s.poolCount > 1 ? ` · ${s.poolCount} pools` : ""}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <div style={label}>Price</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>{price(coin.priceUsd)}</div>
          <div style={{ fontSize: 14 }}>
            <span style={{ color: changeColor(coin.priceChange.h1) }}>1h {change(coin.priceChange.h1)}</span>{" "}
            <span style={{ color: changeColor(coin.priceChange.h24) }}>24h {change(coin.priceChange.h24)}</span>
          </div>
        </div>
      </div>

      {coin.description && <p style={{ ...muted, margin: "16px 4px 0", lineHeight: 1.6 }}>{coin.description}</p>}
      {error && <p role="alert" className="pools-error">Refresh failed: {error} Showing last loaded data.</p>}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,2fr) minmax(0,1fr)", gap: 16, marginTop: 16 }} className="coin-layout">
        <div style={{ display: "grid", gap: 16, alignContent: "start" }}>
          {/* Live chart */}
          <div style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
              <h2 style={{ fontSize: 18, fontWeight: 700 }}>Chart</h2>
              <span style={{ fontSize: 12, color: "#6b7280" }}>
                Live chart embedded from GeckoTerminal · pool {short(coin.pool.address)} on {coin.pool.dexId}
              </span>
            </div>
            <iframe
              title={`${coin.name} live chart by GeckoTerminal`}
              src={`https://www.geckoterminal.com/solana/pools/${coin.pool.address}?embed=1&info=0&swaps=0&grayscale=0&light_chart=0`}
              style={{ width: "100%", height: 480, border: 0, borderRadius: 6, background: "#0b0c0f" }}
              loading="lazy"
              allow="clipboard-write"
            />
          </div>

          {/* Bonding / migration */}
          {coin.bonding && (
            <div style={card}>
              <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>
                {coin.bonding.status === "migrated" ? "Bonding curve complete — migrated" : "Bonding curve progress"}
              </h2>
              {coin.bonding.progressPct !== null ? (
                <>
                  <div style={{ height: 14, background: "#262626", borderRadius: 7, overflow: "hidden" }}>
                    <div style={{
                      width: `${coin.bonding.progressPct}%`, height: "100%",
                      background: coin.bonding.status === "migrated" ? "#4ade80" : "#4f46e5",
                      transition: "width .5s",
                    }} />
                  </div>
                  <p style={{ ...muted, marginTop: 8 }}>
                    {coin.bonding.progressPct.toFixed(1)}% to graduation
                    {coin.bonding.completedAt ? ` · completed ${new Date(coin.bonding.completedAt).toLocaleString()}` : ""}
                  </p>
                </>
              ) : (
                <p style={muted}>This coin is still on the bonding curve. A graduation percentage was not returned by the data source, so none is shown.</p>
              )}
              {coin.bonding.migratedPool && (
                <p style={{ ...muted, marginTop: 4 }}>
                  Migrated pool:{" "}
                  <a href={`https://solscan.io/account/${coin.bonding.migratedPool}`} target="_blank" rel="noopener noreferrer" style={{ color: "#a5b4fc" }}>
                    {short(coin.bonding.migratedPool)}
                  </a>
                </p>
              )}
              <p style={{ fontSize: 12, color: "#6b7280", marginTop: 8 }}>Source: {coin.bonding.source}</p>
            </div>
          )}

          {/* All pools across every venue DexScreener returns */}
          <div style={card}>
            <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 4 }}>
              All pools ({(coin.pools ?? []).length})
            </h2>
            <p style={{ fontSize: 12, color: "#6b7280", marginBottom: 12 }}>
              Every Pump.fun, PumpSwap, Raydium and other pool for this mint, most liquid first. Trade opens the venue in your own wallet.
            </p>
            {!(coin.pools ?? []).length && <p style={muted}>No pools returned for this mint.</p>}
            <div style={{ display: "grid", gap: 2 }}>
              {(coin.pools ?? []).map((p, i) => (
                <div key={p.poolAddress}
                  style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px", alignItems: "center", padding: "10px 0", borderTop: i ? "1px solid #1b1c22" : undefined, fontSize: 13 }}>
                  <span style={badge}>
                    <span style={{ width: 7, height: 7, borderRadius: "50%", background: "#4ade80", display: "inline-block" }} />
                    {p.dex}
                  </span>
                  <span style={{ minWidth: 120 }}>
                    {coin.symbol}/{p.quoteSymbol || "—"}
                    <span style={{ color: "#6b7280" }}> · {short(p.poolAddress)} · {age(p.pairCreatedAt, now)} old</span>
                  </span>
                  <span>Price <strong>{price(p.priceUsd)}</strong></span>
                  <span>Liquidity <strong>{money(p.liquidityUsd)}</strong></span>
                  <span>Volume 24h <strong>{money(p.volume24h)}</strong></span>
                  {(p.buys24h !== null || p.sells24h !== null) && (
                    <span style={{ color: "#a1a1aa" }}>
                      {p.buys24h?.toLocaleString() ?? "—"} buys / {p.sells24h?.toLocaleString() ?? "—"} sells 24h
                    </span>
                  )}
                  <span style={{ marginLeft: "auto", display: "inline-flex", gap: 12 }}>
                    {p.tradeUrl && (
                      <a href={p.tradeUrl} target="_blank" rel="noopener noreferrer"
                        style={{ color: "#a5b4fc", fontWeight: 600, display: "inline-flex", gap: 4, alignItems: "center" }}>
                        Trade on {p.dex} <ExternalLink size={13} />
                      </a>
                    )}
                    {p.dexScreenerUrl && p.dexScreenerUrl !== p.tradeUrl && (
                      <a href={p.dexScreenerUrl} target="_blank" rel="noopener noreferrer" style={{ color: "#a1a1aa" }}>
                        DexScreener
                      </a>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Comments */}
          <div style={card}>
            <h2 style={{ fontSize: 18, fontWeight: 700, display: "flex", gap: 8, alignItems: "center" }}>
              <MessageCircle size={20} /> Comments ({comments.length})
            </h2>
            <p style={{ fontSize: 12, color: "#6b7280", margin: "6px 0 14px" }}>
              No wallet needed. Names are not verified — anyone can use any name, so never trust a commenter claiming to be the dev or support.
            </p>
            <div style={{ display: "grid", gap: 10 }}>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name (2–32 characters)"
                maxLength={32}
                aria-label="Display name"
                style={{ background: "#262626", border: "1px solid #2e2d3e", borderRadius: 6, padding: "10px 12px", color: "white" }}
              />
              <textarea
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="Say something about this coin… (max 500 characters)"
                maxLength={500}
                rows={3}
                aria-label="Comment"
                style={{ background: "#262626", border: "1px solid #2e2d3e", borderRadius: 6, padding: "10px 12px", color: "white", resize: "vertical" }}
              />
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 12, color: "#6b7280" }}>{commentText.length}/500</span>
                <button className="copy-button" onClick={postComment} disabled={posting || !name.trim() || !commentText.trim()}>
                  <Send size={16} /> {posting ? "Posting…" : "Post comment"}
                </button>
              </div>
            </div>
            {commentsError && <p role="alert" className="pools-error">{commentsError}</p>}
            <div style={{ display: "grid", gap: 14, marginTop: 18 }}>
              {!comments.length && !commentsError && (
                <p style={muted}>No comments yet. Be the first.</p>
              )}
              {comments.map((c) => (
                <article key={c.id} style={{ borderTop: "1px solid #22242d", paddingTop: 12 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 14 }}>{c.name}</strong>
                    <span style={{ fontSize: 12, color: "#6b7280" }}>{ago(c.createdAt, now)}</span>
                  </div>
                  <p style={{ ...muted, marginTop: 4, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{c.comment}</p>
                </article>
              ))}
            </div>
          </div>
        </div>

        <div style={{ display: "grid", gap: 16, alignContent: "start" }}>
          {/* Trade + copy actions */}
          <div style={card}>
            <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 4 }}>Trade ${coin.symbol}</h2>
            <p style={{ fontSize: 12, color: "#6b7280", marginBottom: 14 }}>
              Trading happens on the external DEX in your own wallet — Launch Meme never holds your funds.
            </p>
            <div style={{ display: "grid", gap: 10 }}>
              <a className="primary-action" style={{ height: 44, fontWeight: 600 }}
                href={coin.links?.jupiter ?? `https://jup.ag/swap/SOL-${coin.mint}`} target="_blank" rel="noopener noreferrer">
                Buy / Sell on Jupiter <ExternalLink size={16} />
              </a>
              {coin.links?.raydium && (
                <a className="secondary-action" style={{ height: 44, fontWeight: 600 }}
                  href={coin.links.raydium} target="_blank" rel="noopener noreferrer">
                  Buy / Sell on Raydium <ExternalLink size={16} />
                </a>
              )}
              {coin.links?.pumpFun && (
                <a className="secondary-action" style={{ height: 44, fontWeight: 600 }}
                  href={coin.links.pumpFun} target="_blank" rel="noopener noreferrer">
                  View / Trade on Pump.fun <ExternalLink size={16} />
                </a>
              )}
              <button className="copy-button" style={{ justifyContent: "center", height: 44 }} onClick={copyCoin}>
                <Zap size={16} /> Copy Coin — launch your own
              </button>
              <p style={{ fontSize: 12, color: "#6b7280" }}>
                Copy Coin prefills the create form with this coin&apos;s public name, symbol, image and description. You launch a brand-new token — it is not this coin.
              </p>
            </div>
          </div>

          {/* Stats */}
          <div style={card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h2 style={{ fontSize: 18, fontWeight: 700 }}>Stats</h2>
              <button className="refresh-button" aria-label="Refresh coin data" onClick={() => { void loadCoin(); void loadTrades(); }}>
                <RefreshCw size={16} />
              </button>
            </div>
            <dl style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px 12px" }}>
              {stats.map(([k, v]) => (
                <div key={k}>
                  <dt style={label}>{k}</dt>
                  <dd style={{ fontSize: 16, fontWeight: 600, marginTop: 2 }}>{v}</dd>
                </div>
              ))}
            </dl>
            <p style={{ fontSize: 12, color: "#6b7280", marginTop: 14 }}>
              Most liquid of {coin.pool.pairCount} pair{coin.pool.pairCount === 1 ? "" : "s"} · DexScreener / GeckoTerminal
              {updatedAt ? ` · updated ${ago(updatedAt, now)}` : ""}
            </p>
          </div>

          {/* Creator / dev */}
          <div style={card}>
            <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 12 }}>Creator / dev</h2>
            {coin.creator.address ? (
              <div style={{ display: "grid", gap: 10 }}>
                <div>
                  <div style={label}>Developer address</div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 2, flexWrap: "wrap" }}>
                    <a href={`https://solscan.io/account/${coin.creator.address}`} target="_blank" rel="noopener noreferrer"
                      style={{ color: "#a5b4fc", fontSize: 14, wordBreak: "break-all" }}>
                      {short(coin.creator.address)}
                    </a>
                    <button onClick={() => copyText(coin.creator.address!, "creator")} aria-label="Copy developer address" style={{ color: "#a1a1aa" }}>
                      <Copy size={14} />
                    </button>
                    {copied === "creator" && <span style={{ fontSize: 12, color: "#4ade80" }}>Copied!</span>}
                  </div>
                </div>
                {coin.creator.holdingPct !== null && (
                  <p style={muted}>Dev holding: <strong style={{ color: "white" }}>{coin.creator.holdingPct.toFixed(2)}%</strong> of supply</p>
                )}
              </div>
            ) : (
              <p style={muted}>Creator address not available from DexScreener/GeckoTerminal for this token.</p>
            )}
            <dl style={{ display: "grid", gap: 8, marginTop: 12 }}>
              {coin.creator.holders !== null && (
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <dt style={muted}>Holders</dt><dd style={{ fontWeight: 600 }}>{coin.creator.holders.toLocaleString()}</dd>
                </div>
              )}
              {coin.creator.mintAuthority && (
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <dt style={muted}>Mint authority</dt><dd style={{ fontWeight: 600, textTransform: "capitalize" }}>{coin.creator.mintAuthority}</dd>
                </div>
              )}
              {coin.creator.freezeAuthority && (
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <dt style={muted}>Freeze authority</dt><dd style={{ fontWeight: 600, textTransform: "capitalize" }}>{coin.creator.freezeAuthority}</dd>
                </div>
              )}
            </dl>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginTop: 12 }}>
              <span style={muted}>Creator fees earned</span>
              <strong>{coin.creator.fees !== null && coin.creator.fees !== undefined ? money(coin.creator.fees) : "Not available"}</strong>
            </div>
            {(coin.creator.fees === null || coin.creator.fees === undefined) && (
              <p style={{ fontSize: 12, color: "#6b7280", marginTop: 4 }}>
                {coin.creator.feesNote || "Creator fee data is not available from the data source, so none is shown."}
              </p>
            )}
            {coin.creator.source && (
              <p style={{ fontSize: 12, color: "#6b7280", marginTop: 10 }}>Source: {coin.creator.source}. Always verify on-chain before trusting.</p>
            )}
          </div>

          {/* Live trades */}
          <div style={card}>
            <h2 style={{ fontSize: 18, fontWeight: 700 }}>Live trades</h2>
            <p style={{ fontSize: 12, color: "#6b7280", margin: "4px 0 12px" }}>
              Real swaps on this pool via GeckoTerminal · auto-refreshes every 15s
              {tradesUpdatedAt ? ` · updated ${ago(tradesUpdatedAt, now)}` : ""}
            </p>
            {tradesError && <p role="alert" className="pools-error">{tradesError}</p>}
            {!trades.length && !tradesError && <p style={muted}>No recent trades returned for this pool yet.</p>}
            <div style={{ display: "grid", gap: 2, maxHeight: 560, overflowY: "auto" }}>
              {trades.map((t, i) => (
                <div key={`${t.txHash ?? i}-${i}`}
                  style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "8px 0", borderTop: i ? "1px solid #1b1c22" : undefined, fontSize: 13 }}>
                  <span style={{ display: "inline-flex", gap: 6, alignItems: "center", color: t.kind === "buy" ? "#4ade80" : "#f87171", fontWeight: 700, minWidth: 58 }}>
                    {t.kind === "buy" ? <ArrowUpRight size={15} /> : <ArrowDownRight size={15} />}
                    {t.kind.toUpperCase()}
                  </span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    {amount(t.tokenAmount)} {coin.symbol}
                    <span style={{ color: "#6b7280" }}> · {money(t.volumeUsd)}</span>
                    {t.trader && (
                      <>
                        {" · "}
                        <a href={`https://solscan.io/account/${t.trader}`} target="_blank" rel="noopener noreferrer" style={{ color: "#a5b4fc" }}>
                          {short(t.trader)}
                        </a>
                      </>
                    )}
                  </span>
                  <span style={{ color: "#6b7280", whiteSpace: "nowrap" }}>
                    {ago(t.timestamp, now)}
                    {t.txHash && (
                      <>
                        {" "}
                        <a href={`https://solscan.io/tx/${t.txHash}`} target="_blank" rel="noopener noreferrer" aria-label="View transaction on Solscan" style={{ color: "#a5b4fc" }}>
                          <ExternalLink size={12} style={{ display: "inline" }} />
                        </a>
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <p className="status-note" style={{ fontSize: 12 }}>
        Market data: DexScreener and GeckoTerminal (chart embedded from GeckoTerminal). Prices can move fast and
        memecoins can go to zero — this page is information only, not financial advice. Verify the contract address
        before trading anywhere.
      </p>
      <style>{`@media (max-width: 900px){.coin-layout{grid-template-columns:minmax(0,1fr)!important}}`}</style>
    </section>
  );
}
