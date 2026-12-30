"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Crown,
  RefreshCw,
  Search,
  Rocket,
  Flame,
  Sparkles,
  ExternalLink,
} from "lucide-react";

type BoardCoin = {
  address: string;
  name: string;
  symbol: string;
  image: string | null;
  dex: string;
  dexLabel: string;
  stage: "bonding" | "migrated" | "other";
  marketCap: number | null;
  fdv: number | null;
  liquidity: number | null;
  volume24h: number | null;
  volume1h: number | null;
  priceUsd: number | null;
  priceChange24h: number | null;
  buys24h: number | null;
  sells24h: number | null;
  pairCreatedAt: number | null;
  bondingProgress: number | null;
  poolAddress: string | null;
  url: string | null;
  source: string;
};

type RaydiumPool = {
  id: string;
  name: string | null;
  symbolPair: string | null;
  symbolA: string | null;
  symbolB: string | null;
  mintA: string | null;
  mintB: string | null;
  tvl: number | null;
  volume24h: number | null;
  aprDay: number | null;
  feeRate: number | null;
  url: string;
  source: string;
};

type BoardData = {
  king: BoardCoin | null;
  kingBasis: string;
  columns: {
    newPairs: BoardCoin[];
    finalStretch: BoardCoin[];
    migrated: BoardCoin[];
  };
  raydiumPools?: RaydiumPool[];
  solPriceUsd: number | null;
  graduationMcapUsd: number | null;
  finalStretchMinProgress: number;
  sources: string[];
  updatedAt: string;
};

type SortKey = "board" | "mcap" | "volume" | "newest" | "oldest";

type DexFilter = "all" | "pumpfun" | "pumpswap" | "raydium" | "meteora";

const DEX_FILTERS: Array<{ key: DexFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "pumpfun", label: "Pump.fun" },
  { key: "pumpswap", label: "PumpSwap" },
  { key: "raydium", label: "Raydium" },
  { key: "meteora", label: "Meteora" },
];

function dexFamily(coin: BoardCoin): DexFilter | "other" {
  const dex = coin.dex.toLowerCase();
  if (dex === "pump-fun" || dex === "pumpfun") return "pumpfun";
  if (dex === "pumpswap") return "pumpswap";
  if (dex.startsWith("raydium")) return "raydium";
  if (dex.startsWith("meteora")) return "meteora";
  return "other";
}

const shortAddress = (addr: string | null) =>
  addr ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : "—";

const pct = (n: number | null) =>
  n === null
    ? "—"
    : `${new Intl.NumberFormat("en-US", {
        notation: "compact",
        maximumFractionDigits: 2,
      }).format(n)}%`;

// Raydium feeRate is a decimal (0.0025 = 0.25%).
const feePct = (n: number | null) =>
  n === null ? "—" : `${(n <= 1 ? n * 100 : n).toFixed(2)}%`;

const REFRESH_MS = 30_000;

const money = (n: number | null) =>
  n === null
    ? "—"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        notation: "compact",
        maximumFractionDigits: 2,
      }).format(n);

function ageLabel(pairCreatedAt: number | null, now: number): string {
  if (pairCreatedAt === null) return "—";
  const seconds = Math.max(0, Math.floor((now - pairCreatedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return days < 30 ? `${days}d ${hours % 24}h` : `${Math.floor(days / 30)}mo`;
}

const mcapOf = (c: BoardCoin) => c.marketCap ?? c.fdv;

function sortCoins(coins: BoardCoin[], sort: SortKey): BoardCoin[] {
  if (sort === "board") return coins;
  const sorted = [...coins];
  switch (sort) {
    case "mcap":
      return sorted.sort((a, b) => (mcapOf(b) ?? -1) - (mcapOf(a) ?? -1));
    case "volume":
      return sorted.sort((a, b) => (b.volume24h ?? -1) - (a.volume24h ?? -1));
    case "newest":
      return sorted.sort(
        (a, b) => (b.pairCreatedAt ?? 0) - (a.pairCreatedAt ?? 0),
      );
    case "oldest":
      return sorted.sort(
        (a, b) =>
          (a.pairCreatedAt ?? Number.MAX_SAFE_INTEGER) -
          (b.pairCreatedAt ?? Number.MAX_SAFE_INTEGER),
      );
  }
}

function CoinAvatar({ coin, size = 44 }: { coin: BoardCoin; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (!coin.image || broken) {
    return (
      <div
        className="coin-logo"
        style={{ width: size, height: size, fontSize: size * 0.4 }}
        aria-hidden="true"
      >
        {coin.symbol.charAt(0).toUpperCase() || "?"}
      </div>
    );
  }
  return (
    // Remote token icons come from DexScreener/GeckoTerminal CDNs; a plain
    // img avoids next/image remote-pattern config for arbitrary hosts.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="coin-logo"
      style={{ width: size, height: size }}
      src={coin.image}
      alt=""
      loading="lazy"
      onError={() => setBroken(true)}
    />
  );
}

function ProgressBar({ coin }: { coin: BoardCoin }) {
  if (coin.stage === "migrated") {
    return (
      <div className="mt-3">
        <div className="flex justify-between text-[11px] text-zinc-400">
          <span>Bonding curve</span>
          <span className="font-semibold text-emerald-400">
            Migrated ✓ · now on {coin.dexLabel}
          </span>
        </div>
        <div
          className="mt-1 h-1.5 overflow-hidden rounded-full bg-zinc-800"
          role="progressbar"
          aria-valuenow={100}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Bonding curve complete, coin has migrated"
        >
          <div className="h-full w-full rounded-full bg-emerald-400" />
        </div>
      </div>
    );
  }
  if (coin.stage !== "bonding" || coin.bondingProgress === null) return null;
  const pct = Math.round(coin.bondingProgress);
  const hot = pct >= 55;
  return (
    <div className="mt-3">
      <div className="flex justify-between text-[11px] text-zinc-400">
        <span>Bonding progress (est.)</span>
        <span className={hot ? "font-semibold text-orange-400" : ""}>
          {pct}%
        </span>
      </div>
      <div
        className="mt-1 h-1.5 overflow-hidden rounded-full bg-zinc-800"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`Estimated bonding progress ${pct} percent`}
      >
        <div
          className={`h-full rounded-full ${hot ? "bg-orange-400" : "bg-[#9945FF]"}`}
          style={{ width: `${Math.max(2, pct)}%` }}
        />
      </div>
    </div>
  );
}

function CoinCard({ coin, now }: { coin: BoardCoin; now: number }) {
  const change = coin.priceChange24h;
  return (
    <Link
      href={`/coin/${coin.address}`}
      className="block rounded-lg border border-[#22242d] bg-[#101114] p-3 transition-colors hover:border-[#5c02e4] hover:bg-[#14141b]"
    >
      <div className="flex items-start gap-3">
        <CoinAvatar coin={coin} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <h3 className="truncate text-[15px] font-bold leading-tight">
              {coin.name}
            </h3>
            <span className="shrink-0 text-xs text-zinc-400">
              ${coin.symbol}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            {coin.dexLabel} · {ageLabel(coin.pairCreatedAt, now)} old
            {change !== null && (
              <span
                className={
                  change >= 0 ? " text-emerald-400" : " text-red-400"
                }
              >
                {" "}
                · {change >= 0 ? "+" : ""}
                {change.toFixed(1)}% 24h
              </span>
            )}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-[10px] uppercase tracking-wide text-zinc-500">
            {coin.marketCap !== null ? "Mkt Cap" : "FDV"}
          </p>
          <p className="text-[15px] font-bold leading-tight text-emerald-400">
            {money(mcapOf(coin))}
          </p>
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded bg-zinc-900/80 px-1 py-1.5">
          <dt className="text-[10px] uppercase tracking-wide text-zinc-500">
            Liquidity
          </dt>
          <dd className="truncate text-[13px] font-semibold">
            {money(coin.liquidity)}
          </dd>
        </div>
        <div className="rounded bg-zinc-900/80 px-1 py-1.5">
          <dt className="text-[10px] uppercase tracking-wide text-zinc-500">
            Vol 24h
          </dt>
          <dd className="truncate text-[13px] font-semibold">
            {money(coin.volume24h)}
          </dd>
        </div>
        <div className="rounded bg-zinc-900/80 px-1 py-1.5">
          <dt className="text-[10px] uppercase tracking-wide text-zinc-500">
            Buys/Sells 24h
          </dt>
          <dd className="truncate text-[13px] font-semibold">
            {coin.buys24h === null && coin.sells24h === null
              ? "—"
              : `${coin.buys24h?.toLocaleString() ?? "—"}/${coin.sells24h?.toLocaleString() ?? "—"}`}
          </dd>
        </div>
      </dl>
      <ProgressBar coin={coin} />
    </Link>
  );
}

function Column({
  title,
  subtitle,
  icon,
  accent,
  coins,
  now,
  emptyText,
}: {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  accent: string;
  coins: BoardCoin[];
  now: number;
  emptyText: string;
}) {
  return (
    <section
      aria-label={title}
      className="flex min-w-0 flex-col rounded-xl border border-[#22242d] bg-[#16161a]"
    >
      <header className="border-b border-[#22242d] px-4 py-3">
        <h2
          className="flex items-center gap-2 text-base font-bold"
          style={{ color: accent }}
        >
          {icon}
          {title}
          <span className="ml-auto rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] font-semibold text-zinc-300">
            {coins.length}
          </span>
        </h2>
        <p className="mt-0.5 text-[11px] leading-snug text-zinc-500">
          {subtitle}
        </p>
      </header>
      <div className="flex flex-col gap-2 overflow-y-auto p-2 lg:max-h-[calc(100vh-340px)] lg:min-h-[300px]">
        {coins.length === 0 ? (
          <div className="pools-empty" style={{ padding: 24 }}>
            {emptyText}
          </div>
        ) : (
          coins.map((coin) => (
            <CoinCard key={coin.address} coin={coin} now={now} />
          ))
        )}
      </div>
    </section>
  );
}

function RaydiumPoolsSection({ pools }: { pools: RaydiumPool[] }) {
  return (
    <section
      aria-label="Raydium live pools"
      className="mt-5 rounded-xl border border-[#22242d] bg-[#16161a]"
    >
      <header className="border-b border-[#22242d] px-4 py-3">
        <h2 className="flex items-center gap-2 text-base font-bold text-sky-400">
          <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-60" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-sky-400" />
          </span>
          Raydium Live Pools
          <span className="ml-auto rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] font-semibold text-zinc-300">
            {pools.length}
          </span>
        </h2>
        <p className="mt-0.5 text-[11px] leading-snug text-zinc-500">
          Top Raydium pools by 24h volume — Raydium official API merged with
          GeckoTerminal. “—” means that source did not provide the figure.
        </p>
      </header>
      {pools.length === 0 ? (
        <div className="pools-empty" style={{ padding: 24 }}>
          No Raydium pools returned by the data sources right now.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-[#22242d] text-[10px] uppercase tracking-wide text-zinc-500">
                <th scope="col" className="px-4 py-2 font-semibold">
                  Pool
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  TVL
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  Vol 24h
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  APR (day)
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  Fee
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  <span className="sr-only">Open on Raydium</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {pools.slice(0, 10).map((pool) => (
                <tr
                  key={pool.id}
                  className="border-b border-[#1c1e26] transition-colors last:border-0 hover:bg-[#14141b]"
                >
                  <td className="px-4 py-2.5">
                    <p className="font-bold leading-tight">
                      {pool.symbolPair ?? pool.name ?? shortAddress(pool.id)}
                    </p>
                    <p
                      className="mt-0.5 truncate text-[11px] text-zinc-500"
                      title={`Pool ${pool.id}${pool.mintA ? ` · mintA ${pool.mintA}` : ""}${pool.mintB ? ` · mintB ${pool.mintB}` : ""}`}
                    >
                      {pool.name && pool.symbolPair ? `${pool.name} · ` : ""}
                      {shortAddress(pool.mintA)} / {shortAddress(pool.mintB)}
                      {" · "}
                      {pool.source}
                    </p>
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold">
                    {money(pool.tvl)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold">
                    {money(pool.volume24h)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold text-emerald-400">
                    {pct(pool.aprDay)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold">
                    {feePct(pool.feeRate)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <a
                      href={pool.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-sky-400 underline-offset-2 hover:underline"
                      aria-label={`Open ${pool.symbolPair ?? "pool"} on Raydium`}
                    >
                      Raydium <ExternalLink size={12} />
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function BoardPage() {
  const [data, setData] = useState<BoardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [dexFilter, setDexFilter] = useState<DexFilter>("all");
  const [sort, setSort] = useState<SortKey>("board");
  const [now, setNow] = useState(() => Date.now());
  const hasData = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    if (hasData.current) setRefreshing(true);
    try {
      const res = await fetch("/api/board", { signal });
      const json = (await res.json()) as BoardData & { error?: string };
      if (!res.ok) throw new Error(json.error || "Board data unavailable");
      setData(json);
      hasData.current = true;
      setError("");
      setNow(Date.now());
    } catch (e) {
      if (signal?.aborted) return;
      // Keep showing the last good board on a failed refresh; only surface
      // the error when there is nothing to show yet.
      if (!hasData.current) {
        setError(
          e instanceof Error ? e.message : "Unable to load the board",
        );
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [load]);

  // 1s tick drives the "updated Xs ago" live indicator and coin ages.
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  const filtered = useMemo(() => {
    if (!data) return null;
    const q = query.trim().toLowerCase();
    const apply = (coins: BoardCoin[]) =>
      sortCoins(
        coins.filter(
          (c) =>
            (dexFilter === "all" || dexFamily(c) === dexFilter) &&
            (!q ||
              c.name.toLowerCase().includes(q) ||
              c.symbol.toLowerCase().includes(q) ||
              c.address.toLowerCase().includes(q)),
        ),
        sort,
      );
    return {
      newPairs: apply(data.columns.newPairs),
      finalStretch: apply(data.columns.finalStretch),
      migrated: apply(data.columns.migrated),
    };
  }, [data, query, sort, dexFilter]);

  const dexCounts = useMemo(() => {
    const counts: Record<DexFilter, number> = {
      all: 0,
      pumpfun: 0,
      pumpswap: 0,
      raydium: 0,
      meteora: 0,
    };
    if (!data) return counts;
    const seen = new Set<string>();
    for (const coin of [
      ...data.columns.newPairs,
      ...data.columns.finalStretch,
      ...data.columns.migrated,
    ]) {
      if (seen.has(coin.address)) continue;
      seen.add(coin.address);
      counts.all++;
      const family = dexFamily(coin);
      if (family !== "other") counts[family]++;
    }
    return counts;
  }, [data]);

  const king = data?.king ?? null;
  const searching = query.trim().length > 0 || dexFilter !== "all";
  const updatedSecondsAgo = data
    ? Math.max(0, Math.floor((now - Date.parse(data.updatedAt)) / 1000))
    : null;

  return (
    <section className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold">Coin Board</h1>
          <p className="mt-1 max-w-xl text-sm text-zinc-400">
            Live Solana memecoins from DexScreener, GeckoTerminal &amp;
            Raydium — new pairs, coins nearing bonding-curve graduation,
            recently migrated coins, and top Raydium pools.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {data && (
            <span className="inline-flex items-center gap-1.5 text-xs text-zinc-500">
              <span className="relative flex h-2 w-2" aria-hidden="true">
                <span
                  className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${
                    updatedSecondsAgo !== null && updatedSecondsAgo > 90
                      ? "bg-amber-400"
                      : "bg-emerald-400"
                  }`}
                />
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    updatedSecondsAgo !== null && updatedSecondsAgo > 90
                      ? "bg-amber-400"
                      : "bg-emerald-400"
                  }`}
                />
              </span>
              Live · updated{" "}
              {updatedSecondsAgo === null
                ? "—"
                : updatedSecondsAgo < 60
                  ? `${updatedSecondsAgo}s ago`
                  : `${Math.floor(updatedSecondsAgo / 60)}m ${updatedSecondsAgo % 60}s ago`}{" "}
              (
              {new Date(data.updatedAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })}
              ) · auto-refresh 30s
            </span>
          )}
          <button
            className="refresh-button"
            aria-label="Refresh board"
            disabled={loading || refreshing}
            onClick={() => void load()}
          >
            <RefreshCw
              size={18}
              className={loading || refreshing ? "animate-spin" : ""}
            />
          </button>
        </div>
      </div>

      {king && (
        <Link
          href={`/coin/${king.address}`}
          className="mt-5 flex flex-wrap items-center gap-4 rounded-xl border border-amber-400/40 bg-gradient-to-r from-[#2a1e05] via-[#1d1d20] to-[#101114] p-4 transition-colors hover:border-amber-400/80"
        >
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-amber-400/15 text-amber-300">
            <Crown size={26} />
          </span>
          <CoinAvatar coin={king} size={52} />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-widest text-amber-300">
              👑 King of the Hill
            </p>
            <h2 className="truncate text-xl font-bold leading-tight">
              {king.name}{" "}
              <span className="text-sm font-medium text-zinc-400">
                ${king.symbol}
              </span>
            </h2>
            <p className="text-xs text-zinc-400">
              {data?.kingBasis} · {king.dexLabel} ·{" "}
              {ageLabel(king.pairCreatedAt, now)} old
              {king.bondingProgress !== null &&
                ` · bonding ${Math.round(king.bondingProgress)}% (est.)`}
            </p>
          </div>
          <dl className="flex gap-5 text-right">
            <div>
              <dt className="text-[10px] uppercase tracking-wide text-zinc-500">
                {king.marketCap !== null ? "Mkt Cap" : "FDV"}
              </dt>
              <dd className="text-lg font-bold text-emerald-400">
                {money(mcapOf(king))}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wide text-zinc-500">
                Vol 24h
              </dt>
              <dd className="text-lg font-bold">{money(king.volume24h)}</dd>
            </div>
            <div className="hidden sm:block">
              <dt className="text-[10px] uppercase tracking-wide text-zinc-500">
                Liquidity
              </dt>
              <dd className="text-lg font-bold">{money(king.liquidity)}</dd>
            </div>
          </dl>
        </Link>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <label className="relative min-w-[220px] flex-1 sm:max-w-sm">
          <Search
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, symbol or address…"
            aria-label="Search coins by name, symbol or address"
            className="field"
            style={{ paddingLeft: 36 }}
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-zinc-400">
          Sort
          <select
            className="platform-select"
            aria-label="Sort coins within each column"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
          >
            <option value="board">Board order</option>
            <option value="mcap">Market cap</option>
            <option value="volume">Volume 24h</option>
            <option value="newest">Age: newest first</option>
            <option value="oldest">Age: oldest first</option>
          </select>
        </label>
        {searching && filtered && (
          <span className="text-xs text-zinc-500">
            {filtered.newPairs.length +
              filtered.finalStretch.length +
              filtered.migrated.length}{" "}
            match{query.trim() ? ` for “${query.trim()}”` : ""}
          </span>
        )}
      </div>

      <div
        className="mt-3 flex flex-wrap items-center gap-2"
        role="group"
        aria-label="Filter coins by DEX"
      >
        {DEX_FILTERS.map(({ key, label }) => {
          const active = dexFilter === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => setDexFilter(key)}
              className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                active
                  ? "border-[#5c02e4] bg-[#5c02e4] text-white"
                  : "border-[#22242d] bg-[#101114] text-zinc-400 hover:border-[#5c02e4] hover:text-zinc-200"
              }`}
            >
              {label}
              <span className={active ? " text-white/70" : " text-zinc-600"}>
                {" "}
                {dexCounts[key]}
              </span>
            </button>
          );
        })}
      </div>

      {error ? (
        <div className="mt-6">
          <p role="alert" className="pools-error">
            {error}
          </p>
          <button className="primary-action" onClick={() => void load()}>
            <RefreshCw size={16} /> Try again
          </button>
        </div>
      ) : loading || !filtered ? (
        <div className="pools-empty" style={{ marginTop: 24 }}>
          Loading live coins from DexScreener, GeckoTerminal &amp; Raydium…
        </div>
      ) : (
        <>
        <div className="mt-5 grid gap-4 lg:grid-cols-3">
          <Column
            title="New Pairs"
            subtitle="Freshest Solana pools, newest first."
            icon={<Sparkles size={18} />}
            accent="#14F195"
            coins={filtered.newPairs}
            now={now}
            emptyText={
              searching
                ? "No new pairs match your filters."
                : "No new pairs returned by the data sources right now."
            }
          />
          <Column
            title="Final Stretch"
            subtitle={
              data?.graduationMcapUsd
                ? `Bonding-curve coins closest to graduation (~${money(data.graduationMcapUsd)} market cap, est.). Progress is estimated from market cap.`
                : "Bonding-curve coins closest to graduation. Progress is estimated from market cap."
            }
            icon={<Flame size={18} />}
            accent="#fb923c"
            coins={filtered.finalStretch}
            now={now}
            emptyText={
              searching
                ? "No final-stretch coins match your filters."
                : "No bonding-curve coins near graduation right now."
            }
          />
          <Column
            title="Migrated"
            subtitle="Recently graduated pump.fun coins, now trading on PumpSwap / Raydium."
            icon={<Rocket size={18} />}
            accent="#a78bfa"
            coins={filtered.migrated}
            now={now}
            emptyText={
              searching
                ? "No migrated coins match your filters."
                : "No recently migrated coins returned right now."
            }
          />
        </div>
        <RaydiumPoolsSection pools={data?.raydiumPools ?? []} />
        </>
      )}

      <p className="status-note" style={{ marginTop: 20, fontSize: 12 }}>
        Data: {data?.sources.join(" · ") || "DexScreener · GeckoTerminal"}.
        Market cap, liquidity, volume and age are as reported by those
        sources; “—” means the source did not provide that figure. Bonding
        progress is an estimate from market cap versus the approximate
        graduation market cap
        {data?.graduationMcapUsd
          ? ` (~${money(data.graduationMcapUsd)} at the current SOL price)`
          : ""}
        , not an on-chain reading. Memecoins are extremely risky — this board
        is information only, not financial advice.
        {king?.url && (
          <>
            {" "}
            <a
              href={king.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 underline"
            >
              King of the Hill on {king.source} <ExternalLink size={12} />
            </a>
          </>
        )}
      </p>
    </section>
  );
}
