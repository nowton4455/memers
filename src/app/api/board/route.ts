import { NextResponse } from "next/server";

/**
 * Board data — real market data only, aggregated server-side from:
 *  - GeckoTerminal API v2 (new pools, trending pools, pump-fun / pumpswap /
 *    raydium / meteora pools)
 *  - DexScreener API (latest token profiles + boosts, enriched via tokens/v1,
 *    plus latest/dex/search; tokens/v1 also backfills missing coin images)
 *  - Raydium official API v3 (pools/info/list sorted by 24h volume) for the
 *    live Raydium pools list, merged with GeckoTerminal's raydium pools
 *
 * Nothing here is invented: a field a source does not provide stays null and
 * the UI renders "—". The only derived number is bondingProgress, an estimate
 * computed from the source market cap versus the approximate pump.fun
 * graduation market cap (~410 SOL of market cap; the SOL price itself also
 * comes from the source payloads). It is labelled as an estimate in the UI.
 */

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
  pairCreatedAt: number | null; // epoch ms
  bondingProgress: number | null; // 0-100, estimate, bonding-stage coins only
  poolAddress: string | null; // pool/pair address when the source provides it
  url: string | null; // source pair page (DexScreener / GeckoTerminal)
  source: string;
};

type RaydiumPool = {
  id: string; // Raydium pool id / pool address
  name: string | null; // e.g. "Wrapped SOL / USD Coin" when provided
  symbolPair: string | null; // e.g. "SOL/USDC"
  symbolA: string | null;
  symbolB: string | null;
  mintA: string | null;
  mintB: string | null;
  tvl: number | null;
  volume24h: number | null;
  aprDay: number | null; // day APR %, Raydium official API only
  feeRate: number | null; // decimal fee rate, Raydium official API only
  url: string; // raydium.io pool link
  source: string;
};

const GT = "https://api.geckoterminal.com/api/v2/networks/solana";
const DS = "https://api.dexscreener.com";
const INCLUDE = "include=base_token,dex";
const COLUMN_LIMIT = 30;
// Pump.fun bonding curves graduate at roughly 410 SOL of market cap
// (1B supply; price at graduation is ~4.1e-7 SOL). Used only to estimate
// bonding progress from the real market cap — never shown as exact.
const GRADUATION_MCAP_SOL = 410;
const FINAL_STRETCH_MIN_PROGRESS = 55;

const EXCLUDED = new Set([
  "So11111111111111111111111111111111111111112", // wrapped SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function dexLabel(dex: string): string {
  const labels: Record<string, string> = {
    "pump-fun": "Pump.fun",
    pumpfun: "Pump.fun",
    pumpswap: "PumpSwap",
    raydium: "Raydium",
    "raydium-launchlab": "Raydium LaunchLab",
    orca: "Orca",
    meteora: "Meteora",
    "meteora-damm-v2": "Meteora",
    "meteora-dlmm": "Meteora",
  };
  return labels[dex] ?? dex;
}

function stageOf(address: string, dex: string): BoardCoin["stage"] {
  if (dex === "pump-fun" || dex === "pumpfun") return "bonding";
  // PumpSwap only lists graduated pump.fun coins. A pump-origin mint
  // (address ending in "pump") trading on any other DEX has also migrated.
  if (dex === "pumpswap" || address.endsWith("pump")) return "migrated";
  return "other";
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    next: { revalidate: 30 },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return (await res.json()) as T;
}

/* ---------------- GeckoTerminal ---------------- */

type GtPool = {
  attributes?: {
    address?: string;
    name?: string;
    pool_created_at?: string;
    fdv_usd?: string | null;
    market_cap_usd?: string | null;
    reserve_in_usd?: string | null;
    base_token_price_usd?: string | null;
    quote_token_price_usd?: string | null;
    volume_usd?: { h1?: string; h24?: string };
    price_change_percentage?: { h24?: string };
    transactions?: { h24?: { buys?: number; sells?: number } };
  };
  relationships?: {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
};
type GtIncluded = {
  id: string;
  type: string;
  attributes?: {
    address?: string;
    name?: string;
    symbol?: string;
    image_url?: string | null;
  };
};
type GtResponse = { data?: GtPool[]; included?: GtIncluded[] };

function parseGecko(
  payload: GtResponse,
  out: BoardCoin[],
  solPrices: number[],
  raydiumPools: RaydiumPool[] = [],
): void {
  const tokens = new Map<string, GtIncluded["attributes"]>();
  for (const inc of payload.included ?? []) {
    if (inc.type === "token" && inc.attributes?.address) {
      tokens.set(inc.attributes.address, inc.attributes);
    }
  }
  for (const pool of payload.data ?? []) {
    const a = pool.attributes ?? {};
    const baseId = pool.relationships?.base_token?.data?.id ?? "";
    const address = baseId.replace(/^solana_/, "");
    const dex = pool.relationships?.dex?.data?.id ?? "";
    const quoteId = pool.relationships?.quote_token?.data?.id ?? "";
    const quoteAddress = quoteId.replace(/^solana_/, "");

    // Raydium pools are collected even when the base token is SOL/USDC/USDT
    // (excluded as board coins, but their pools are real top Raydium pools).
    // GeckoTerminal has no APR/fee rate, so those stay null here and are
    // filled from the Raydium official API when the same pool appears there.
    if (dex.startsWith("raydium") && a.address && ADDRESS_RE.test(a.address)) {
      const pairParts = (a.name ?? "").split("/").map((s) => s.trim());
      const symbolA = tokens.get(address)?.symbol || pairParts[0] || null;
      const symbolB = tokens.get(quoteAddress)?.symbol || pairParts[1] || null;
      raydiumPools.push({
        id: a.address,
        name: a.name?.trim() || null,
        symbolPair:
          symbolA && symbolB ? `${symbolA}/${symbolB}` : a.name?.trim() || null,
        symbolA,
        symbolB,
        mintA: ADDRESS_RE.test(address) ? address : null,
        mintB: ADDRESS_RE.test(quoteAddress) ? quoteAddress : null,
        tvl: num(a.reserve_in_usd),
        volume24h: num(a.volume_usd?.h24),
        aprDay: null,
        feeRate: null,
        url: `https://raydium.io/liquidity/increase/?mode=add&pool_id=${a.address}`,
        source: "GeckoTerminal",
      });
    }

    if (!ADDRESS_RE.test(address) || EXCLUDED.has(address) || !dex) continue;

    if (quoteId.endsWith("So11111111111111111111111111111111111111112")) {
      const sol = num(a.quote_token_price_usd);
      if (sol && sol > 0) solPrices.push(sol);
    }

    const token = tokens.get(address);
    const poolName = (a.name ?? "").split("/")[0]?.trim() ?? "";
    const symbol = token?.symbol || poolName;
    const name = token?.name || symbol;
    if (!name || !symbol) continue;
    const created = a.pool_created_at ? Date.parse(a.pool_created_at) : NaN;

    out.push({
      address,
      name,
      symbol,
      image: token?.image_url || null,
      dex,
      dexLabel: dexLabel(dex),
      stage: stageOf(address, dex),
      marketCap: num(a.market_cap_usd),
      fdv: num(a.fdv_usd),
      liquidity: num(a.reserve_in_usd),
      volume24h: num(a.volume_usd?.h24),
      volume1h: num(a.volume_usd?.h1),
      priceUsd: num(a.base_token_price_usd),
      priceChange24h: num(a.price_change_percentage?.h24),
      buys24h: num(a.transactions?.h24?.buys),
      sells24h: num(a.transactions?.h24?.sells),
      pairCreatedAt: Number.isFinite(created) ? created : null,
      bondingProgress: null, // filled in after SOL price is known
      poolAddress: a.address && ADDRESS_RE.test(a.address) ? a.address : null,
      url: a.address
        ? `https://www.geckoterminal.com/solana/pools/${a.address}`
        : null,
      source: "GeckoTerminal",
    });
  }
}

/* ---------------- DexScreener ---------------- */

type DsProfile = {
  chainId?: string;
  tokenAddress?: string;
  icon?: string;
};
type DsPair = {
  chainId?: string;
  dexId?: string;
  url?: string;
  pairAddress?: string;
  icon?: string;
  baseToken?: { address?: string; name?: string; symbol?: string };
  quoteToken?: { address?: string };
  priceUsd?: string;
  priceNative?: string;
  txns?: { h24?: { buys?: number; sells?: number } };
  volume?: { h1?: number; h24?: number };
  priceChange?: { h24?: number };
  liquidity?: { usd?: number };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
  info?: { imageUrl?: string };
};

function parseDexPair(
  p: DsPair,
  icons: Map<string, string>,
  out: BoardCoin[],
  solPrices: number[],
): void {
  const address = p.baseToken?.address ?? "";
  const dex = p.dexId ?? "";
  if (p.chainId !== "solana" || !ADDRESS_RE.test(address)) return;
  if (EXCLUDED.has(address) || !dex) return;
  const name = p.baseToken?.name ?? "";
  const symbol = p.baseToken?.symbol ?? "";
  if (!name || !symbol) return;

  if (p.quoteToken?.address === "So11111111111111111111111111111111111111112") {
    const usd = num(p.priceUsd);
    const native = num(p.priceNative);
    if (usd && native && native > 0) solPrices.push(usd / native);
  }

  out.push({
    address,
    name,
    symbol,
    image: p.info?.imageUrl || p.icon || icons.get(address) || null,
    dex,
    dexLabel: dexLabel(dex),
    stage: stageOf(address, dex),
    marketCap: num(p.marketCap),
    fdv: num(p.fdv),
    liquidity: num(p.liquidity?.usd),
    volume24h: num(p.volume?.h24),
    volume1h: num(p.volume?.h1),
    priceUsd: num(p.priceUsd),
    priceChange24h: num(p.priceChange?.h24),
    buys24h: num(p.txns?.h24?.buys),
    sells24h: num(p.txns?.h24?.sells),
    pairCreatedAt: num(p.pairCreatedAt),
    bondingProgress: null,
    poolAddress:
      p.pairAddress && ADDRESS_RE.test(p.pairAddress) ? p.pairAddress : null,
    url: p.url && /^https:\/\//.test(p.url) ? p.url : null,
    source: "DexScreener",
  });
}

/* ---------------- Raydium official API ---------------- */

type RaydiumMint = {
  address?: string;
  symbol?: string;
  name?: string;
  logoURI?: string;
};
type RaydiumApiPool = {
  id?: string;
  mintA?: RaydiumMint;
  mintB?: RaydiumMint;
  feeRate?: number;
  tvl?: number;
  day?: { volume?: number; apr?: number };
};
type RaydiumApiResponse = {
  success?: boolean;
  data?: { count?: number; data?: RaydiumApiPool[] } | RaydiumApiPool[];
};

function parseRaydiumOfficial(payload: RaydiumApiResponse): RaydiumPool[] {
  const list = Array.isArray(payload.data)
    ? payload.data
    : (payload.data?.data ?? []);
  const pools: RaydiumPool[] = [];
  for (const p of list) {
    if (!p.id || !ADDRESS_RE.test(p.id)) continue;
    const symbolA = p.mintA?.symbol || null;
    const symbolB = p.mintB?.symbol || null;
    const nameA = p.mintA?.name || symbolA;
    const nameB = p.mintB?.name || symbolB;
    pools.push({
      id: p.id,
      name: nameA && nameB ? `${nameA} / ${nameB}` : null,
      symbolPair: symbolA && symbolB ? `${symbolA}/${symbolB}` : null,
      symbolA,
      symbolB,
      mintA:
        p.mintA?.address && ADDRESS_RE.test(p.mintA.address)
          ? p.mintA.address
          : null,
      mintB:
        p.mintB?.address && ADDRESS_RE.test(p.mintB.address)
          ? p.mintB.address
          : null,
      tvl: num(p.tvl),
      volume24h: num(p.day?.volume),
      aprDay: num(p.day?.apr),
      feeRate: num(p.feeRate),
      url: `https://raydium.io/liquidity/increase/?mode=add&pool_id=${p.id}`,
      source: "Raydium",
    });
  }
  return pools;
}

/**
 * Official Raydium pools carry APR + fee rate; GeckoTerminal raydium pools
 * fill any gaps (and stand alone if the official API is down). Deduped by
 * pool id, ranked by real 24h volume.
 */
function mergeRaydiumPools(
  official: RaydiumPool[],
  gecko: RaydiumPool[],
): RaydiumPool[] {
  const byId = new Map<string, RaydiumPool>();
  for (const pool of [...official, ...gecko]) {
    const existing = byId.get(pool.id);
    if (!existing) {
      byId.set(pool.id, pool);
      continue;
    }
    byId.set(pool.id, {
      ...existing,
      name: existing.name ?? pool.name,
      symbolPair: existing.symbolPair ?? pool.symbolPair,
      symbolA: existing.symbolA ?? pool.symbolA,
      symbolB: existing.symbolB ?? pool.symbolB,
      mintA: existing.mintA ?? pool.mintA,
      mintB: existing.mintB ?? pool.mintB,
      tvl: existing.tvl ?? pool.tvl,
      volume24h: existing.volume24h ?? pool.volume24h,
      aprDay: existing.aprDay ?? pool.aprDay,
      feeRate: existing.feeRate ?? pool.feeRate,
    });
  }
  return [...byId.values()]
    // Drop dust-TVL pools: volume-sorted lists surface wash/junk pools with
    // a few dollars of TVL and absurd APRs that would mislead the board.
    .filter((p) => p.tvl === null || p.tvl >= 1000)
    .sort((a, b) => (b.volume24h ?? -1) - (a.volume24h ?? -1))
    .slice(0, 15);
}

/* ---------------- merge + classify ---------------- */

function mergeCoins(coins: BoardCoin[]): BoardCoin[] {
  const byAddress = new Map<string, BoardCoin>();
  for (const coin of coins) {
    const existing = byAddress.get(coin.address);
    if (!existing) {
      byAddress.set(coin.address, coin);
      continue;
    }
    // A migrated pool supersedes a stale bonding-curve listing for the same
    // mint; otherwise the deeper-liquidity pool carries the fresher stats.
    // Stats are never summed across sources (the same pool appears in both).
    const rank = (c: BoardCoin) =>
      (c.stage === "migrated" ? 2 : c.stage === "bonding" ? 1 : 0) * 1e15 +
      (c.liquidity ?? -1);
    const [primary, secondary] =
      rank(coin) > rank(existing) ? [coin, existing] : [existing, coin];
    byAddress.set(coin.address, {
      ...primary,
      image: primary.image ?? secondary.image,
      marketCap: primary.marketCap ?? secondary.marketCap,
      fdv: primary.fdv ?? secondary.fdv,
      liquidity: primary.liquidity ?? secondary.liquidity,
      volume24h: primary.volume24h ?? secondary.volume24h,
      volume1h: primary.volume1h ?? secondary.volume1h,
      priceUsd: primary.priceUsd ?? secondary.priceUsd,
      priceChange24h: primary.priceChange24h ?? secondary.priceChange24h,
      buys24h: primary.buys24h ?? secondary.buys24h,
      sells24h: primary.sells24h ?? secondary.sells24h,
      pairCreatedAt: primary.pairCreatedAt ?? secondary.pairCreatedAt,
      poolAddress: primary.poolAddress ?? secondary.poolAddress,
      url: primary.url ?? secondary.url,
    });
  }
  return [...byAddress.values()].filter(
    (c) => c.marketCap !== null || c.fdv !== null || c.liquidity !== null,
  );
}

const mcapOf = (c: BoardCoin) => c.marketCap ?? c.fdv ?? -1;

export async function GET() {
  const coins: BoardCoin[] = [];
  const solPrices: number[] = [];
  const sources: string[] = [];
  const raydiumGeckoPools: RaydiumPool[] = [];
  let raydiumOfficialPools: RaydiumPool[] = [];

  const geckoJobs: Array<[string, string]> = [
    ["GeckoTerminal new pools", `${GT}/new_pools?page=1&${INCLUDE}`],
    ["GeckoTerminal new pools", `${GT}/new_pools?page=2&${INCLUDE}`],
    ["GeckoTerminal trending pools", `${GT}/trending_pools?page=1&${INCLUDE}`],
    ["GeckoTerminal trending pools", `${GT}/trending_pools?page=2&${INCLUDE}`],
    [
      "GeckoTerminal pump.fun pools",
      `${GT}/dexes/pump-fun/pools?page=1&sort=h24_volume_usd_desc&${INCLUDE}`,
    ],
    [
      // Page 2 widens the bonding-curve candidate pool for Final Stretch /
      // King of the Hill beyond the top-volume page.
      "GeckoTerminal pump.fun pools",
      `${GT}/dexes/pump-fun/pools?page=2&sort=h24_volume_usd_desc&${INCLUDE}`,
    ],
    [
      "GeckoTerminal PumpSwap pools",
      `${GT}/dexes/pumpswap/pools?page=1&sort=h24_volume_usd_desc&${INCLUDE}`,
    ],
    [
      "GeckoTerminal Raydium pools",
      `${GT}/dexes/raydium/pools?page=1&sort=h24_volume_usd_desc&${INCLUDE}`,
    ],
    [
      "GeckoTerminal Meteora pools",
      `${GT}/dexes/meteora/pools?page=1&sort=h24_volume_usd_desc&${INCLUDE}`,
    ],
  ];

  const [geckoResults, raydiumRes] = await Promise.all([
    Promise.allSettled(
      geckoJobs.map(([, url]) => fetchJson<GtResponse>(url)),
    ),
    Promise.allSettled([
      fetchJson<RaydiumApiResponse>(
        "https://api-v3.raydium.io/pools/info/list?poolType=all&poolSortField=volume24h&sortType=desc&pageSize=20&page=1",
      ),
    ]).then((r) => r[0]),
  ]);
  geckoResults.forEach((r, i) => {
    if (r.status === "fulfilled") {
      parseGecko(r.value, coins, solPrices, raydiumGeckoPools);
      if (!sources.includes(geckoJobs[i][0])) sources.push(geckoJobs[i][0]);
    }
  });
  if (raydiumRes.status === "fulfilled") {
    raydiumOfficialPools = parseRaydiumOfficial(raydiumRes.value);
    if (raydiumOfficialPools.length) sources.push("Raydium official API");
  }

  // DexScreener: latest profiles + top boosts give candidate mints (with
  // icons); tokens/v1 enriches them with real pair stats. Search adds
  // pump-related pairs directly.
  const [profilesRes, boostsRes, searchRes] = await Promise.allSettled([
    fetchJson<DsProfile[]>(`${DS}/token-profiles/latest/v1`),
    fetchJson<DsProfile[]>(`${DS}/token-boosts/top/v1`),
    fetchJson<{ pairs?: DsPair[] }>(
      `${DS}/latest/dex/search?q=${encodeURIComponent("pump.fun")}`,
    ),
  ]);

  const icons = new Map<string, string>();
  const candidates: string[] = [];
  for (const res of [profilesRes, boostsRes]) {
    if (res.status !== "fulfilled" || !Array.isArray(res.value)) continue;
    for (const p of res.value) {
      if (p.chainId !== "solana" || !p.tokenAddress) continue;
      if (!ADDRESS_RE.test(p.tokenAddress) || EXCLUDED.has(p.tokenAddress)) {
        continue;
      }
      if (p.icon && !icons.has(p.tokenAddress)) {
        icons.set(p.tokenAddress, p.icon);
      }
      if (!candidates.includes(p.tokenAddress)) {
        candidates.push(p.tokenAddress);
      }
    }
  }
  if (profilesRes.status === "fulfilled") {
    sources.push("DexScreener token profiles");
  }
  if (boostsRes.status === "fulfilled") sources.push("DexScreener token boosts");

  if (candidates.length) {
    const batches: string[][] = [];
    for (let i = 0; i < Math.min(candidates.length, 90); i += 30) {
      batches.push(candidates.slice(i, i + 30));
    }
    const pairResults = await Promise.allSettled(
      batches.map((batch) =>
        fetchJson<DsPair[]>(`${DS}/tokens/v1/solana/${batch.join(",")}`),
      ),
    );
    let enriched = false;
    for (const r of pairResults) {
      if (r.status === "fulfilled" && Array.isArray(r.value)) {
        enriched = true;
        for (const pair of r.value) parseDexPair(pair, icons, coins, solPrices);
      }
    }
    if (enriched) sources.push("DexScreener token pairs");
  }

  if (searchRes.status === "fulfilled" && Array.isArray(searchRes.value.pairs)) {
    for (const pair of searchRes.value.pairs) {
      // Search is fuzzy; keep only pump-stage pairs so unrelated results
      // never reach the board.
      const addr = pair.baseToken?.address ?? "";
      if (pair.dexId === "pumpfun" || pair.dexId === "pumpswap" || addr.endsWith("pump")) {
        parseDexPair(pair, icons, coins, solPrices);
      }
    }
    sources.push("DexScreener search");
  }

  if (!coins.length) {
    return NextResponse.json(
      {
        error:
          "Live board data is unavailable right now (DexScreener and GeckoTerminal did not respond). Please refresh shortly.",
      },
      { status: 502 },
    );
  }

  // Median SOL price from the payloads themselves (robust to one bad quote).
  solPrices.sort((a, b) => a - b);
  const solPriceUsd = solPrices.length
    ? solPrices[Math.floor(solPrices.length / 2)]
    : null;
  const graduationMcapUsd = solPriceUsd
    ? GRADUATION_MCAP_SOL * solPriceUsd
    : null;

  const merged = mergeCoins(coins);
  for (const coin of merged) {
    if (coin.stage === "bonding" && graduationMcapUsd) {
      const mcap = coin.marketCap ?? coin.fdv;
      coin.bondingProgress =
        mcap !== null
          ? Math.min(100, Math.max(0, (mcap / graduationMcapUsd) * 100))
          : null;
    }
  }

  const now = Date.now();
  const bonding = merged.filter((c) => c.stage === "bonding");
  const migratedAll = merged.filter((c) => c.stage === "migrated");

  // Final Stretch: bonding coins closest to graduation. Prefer those at or
  // past the threshold; if few qualify, fill with the next-closest and let
  // each card's real progress % speak for itself (subtitle says "closest").
  const byProgress = [...bonding]
    .filter((c) => c.bondingProgress !== null)
    .sort((a, b) => (b.bondingProgress ?? 0) - (a.bondingProgress ?? 0));
  const finalStretch = byProgress
    .filter((c) => (c.bondingProgress ?? 0) >= FINAL_STRETCH_MIN_PROGRESS)
    .slice(0, COLUMN_LIMIT);
  if (finalStretch.length < 8) {
    for (const coin of byProgress) {
      if (finalStretch.length >= Math.min(8, byProgress.length)) break;
      if (!finalStretch.includes(coin)) finalStretch.push(coin);
    }
  }

  // Migrated: most recently migrated first (pool creation = migration pool),
  // widening the window only if the recent list is thin.
  const migratedSorted = [...migratedAll].sort(
    (a, b) => (b.pairCreatedAt ?? 0) - (a.pairCreatedAt ?? 0),
  );
  let migrated = migratedSorted.filter(
    (c) => c.pairCreatedAt !== null && now - c.pairCreatedAt <= 7 * 86400_000,
  );
  if (migrated.length < 8) {
    migrated = migratedSorted.filter(
      (c) => c.pairCreatedAt !== null && now - c.pairCreatedAt <= 30 * 86400_000,
    );
  }
  if (migrated.length < 8) migrated = migratedSorted;
  migrated = migrated.slice(0, COLUMN_LIMIT);

  // New Pairs: freshest pools not already placed in another column.
  const placed = new Set([
    ...finalStretch.map((c) => c.address),
    ...migrated.map((c) => c.address),
  ]);
  const fresh = merged
    .filter((c) => !placed.has(c.address) && c.pairCreatedAt !== null)
    .sort((a, b) => (b.pairCreatedAt ?? 0) - (a.pairCreatedAt ?? 0));
  let newPairs = fresh.filter((c) => now - (c.pairCreatedAt ?? 0) <= 2 * 3600_000);
  if (newPairs.length < 8) {
    newPairs = fresh.filter((c) => now - (c.pairCreatedAt ?? 0) <= 24 * 3600_000);
  }
  if (newPairs.length < 8) newPairs = fresh;
  newPairs = newPairs.slice(0, COLUMN_LIMIT);

  // King of the Hill (pump.fun's own definition): highest market cap coin
  // still on the bonding curve. Only genuine pump.fun bonding candidates
  // qualify — pump-suffix mint, bonding stage, not yet at 100% progress.
  // A coin whose FDV is more than 2x the graduation market cap while still
  // supposedly bonding is suspicious / non-bonding (stale or mislabelled
  // pool) and is excluded. Market cap is preferred over FDV for ranking.
  // No volume fallback: a migrated/other coin is never crowned.
  const kingCandidates = bonding.filter((c) => {
    if (!c.address.endsWith("pump")) return false;
    if (c.bondingProgress !== null && c.bondingProgress >= 100) return false;
    if (
      graduationMcapUsd &&
      c.fdv !== null &&
      c.fdv > 2 * graduationMcapUsd
    ) {
      return false;
    }
    return mcapOf(c) > 0;
  });
  const king =
    [...kingCandidates].sort((a, b) => mcapOf(b) - mcapOf(a))[0] ?? null;

  // Backfill missing coin images from DexScreener tokens/v1 (icon /
  // info.imageUrl) for the coins actually shown on the board. Same object
  // references sit in the columns/king, so mutating image updates them all.
  const shown = new Map<string, BoardCoin>();
  for (const coin of [...newPairs, ...finalStretch, ...migrated]) {
    shown.set(coin.address, coin);
  }
  if (king) shown.set(king.address, king);
  const missingImages = [...shown.values()].filter((c) => !c.image);
  if (missingImages.length) {
    const batches: string[][] = [];
    for (let i = 0; i < Math.min(missingImages.length, 90); i += 30) {
      batches.push(missingImages.slice(i, i + 30).map((c) => c.address));
    }
    const imageResults = await Promise.allSettled(
      batches.map((batch) =>
        fetchJson<DsPair[]>(`${DS}/tokens/v1/solana/${batch.join(",")}`),
      ),
    );
    let filled = 0;
    for (const r of imageResults) {
      if (r.status !== "fulfilled" || !Array.isArray(r.value)) continue;
      for (const pair of r.value) {
        const addr = pair.baseToken?.address ?? "";
        const coin = shown.get(addr);
        const image = pair.info?.imageUrl || pair.icon || null;
        if (coin && !coin.image && image) {
          coin.image = image;
          filled++;
        }
        // Also backfill the pool address if the board source lacked one.
        if (
          coin &&
          !coin.poolAddress &&
          pair.pairAddress &&
          ADDRESS_RE.test(pair.pairAddress)
        ) {
          coin.poolAddress = pair.pairAddress;
        }
      }
    }
    if (filled > 0) sources.push("DexScreener image enrichment");
  }

  const raydiumPools = mergeRaydiumPools(
    raydiumOfficialPools,
    raydiumGeckoPools,
  );

  return NextResponse.json({
    king,
    kingBasis: king
      ? "Highest market cap pump.fun coin still on the bonding curve"
      : "No qualifying bonding-curve coin right now",
    columns: { newPairs, finalStretch, migrated },
    raydiumPools,
    solPriceUsd,
    graduationMcapUsd,
    finalStretchMinProgress: FINAL_STRETCH_MIN_PROGRESS,
    sources,
    updatedAt: new Date().toISOString(),
  });
}
