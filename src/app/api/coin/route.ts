import { NextRequest, NextResponse } from "next/server";

// Real market data only: DexScreener (all pairs/stats/socials — Pump.fun,
// PumpSwap, Raydium and every other venue) and GeckoTerminal (token info:
// creator, launchpad graduation/migrated pool, live trades). Neither source
// returns creator-fee earnings, so creator.fees is always an honest null.
// Nothing here is estimated or fabricated; missing fields stay null and the
// page labels them "not available".

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

type DexPair = {
  chainId: string;
  dexId: string;
  url: string;
  pairAddress: string;
  baseToken: { address: string; name: string; symbol: string };
  quoteToken: { address: string; name: string; symbol: string };
  priceNative?: string;
  priceUsd?: string;
  txns?: Record<string, { buys?: number; sells?: number } | undefined>;
  volume?: Record<string, number | undefined>;
  priceChange?: Record<string, number | undefined>;
  liquidity?: { usd?: number; base?: number; quote?: number };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
  info?: {
    imageUrl?: string;
    header?: string;
    websites?: { url?: string; label?: string }[];
    socials?: { url?: string; type?: string }[];
  };
};

type GtTokenInfo = {
  data?: {
    attributes?: {
      name?: string;
      symbol?: string;
      image_url?: string;
      description?: string | null;
      websites?: string[];
      discord_url?: string | null;
      telegram_handle?: string | null;
      twitter_handle?: string | null;
      holders?: { count?: number | null };
      mint_authority?: string | null;
      freeze_authority?: string | null;
      developer_address?: string | null;
      developer_holding_percentage?: string | null;
      launchpad_details?: {
        graduation_percentage?: number | null;
        completed?: boolean | null;
        completed_at?: string | null;
        migrated_destination_pool_address?: string | null;
      } | null;
    };
  };
};

type GtTrade = {
  attributes?: {
    block_timestamp?: string;
    tx_hash?: string;
    tx_from_address?: string;
    kind?: string;
    from_token_address?: string;
    to_token_address?: string;
    from_token_amount?: string;
    to_token_amount?: string;
    volume_in_usd?: string;
  };
};

function num(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

const DEX_LABELS: Record<string, string> = {
  pumpfun: "Pump.fun",
  pumpswap: "PumpSwap",
  raydium: "Raydium",
  meteora: "Meteora",
  orca: "Orca",
  jupiter: "Jupiter",
};

function dexLabel(dexId: string): string {
  return DEX_LABELS[dexId] ?? dexId.charAt(0).toUpperCase() + dexId.slice(1);
}

// External trade link for one pool. Raydium pools deep-link to the Raydium
// swap prefilled with this pool's pair; Pump.fun/PumpSwap coins (mint ends
// in "pump") link to their pump.fun coin page, which is also where PumpSwap
// trading for graduated coins is reached from. Other DEXes fall back to the
// pair's DexScreener page rather than a guessed URL.
function poolTradeUrl(pair: DexPair, mint: string): string | null {
  const isBase = pair.baseToken.address === mint;
  const other = isBase ? pair.quoteToken : pair.baseToken;
  if (pair.dexId === "raydium" && BASE58.test(other.address ?? "")) {
    return `https://raydium.io/swap/?inputMint=${other.address}&outputMint=${mint}`;
  }
  if ((pair.dexId === "pumpfun" || pair.dexId === "pumpswap") && mint.endsWith("pump")) {
    return `https://pump.fun/coin/${mint}`;
  }
  return httpsUrl(pair.url);
}

function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string, revalidate: number): Promise<T> {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    next: { revalidate },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Upstream ${res.status}`);
  return (await res.json()) as T;
}

async function tradesResponse(mint: string, pool: string) {
  // GeckoTerminal free API: latest trades for one pool. Direction is derived
  // from which side of the swap is our mint, so buy/sell stays correct even
  // when the mint is the pool's quote token.
  const data = await fetchJson<{ data?: GtTrade[] }>(
    `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool}/trades?trade_volume_in_usd_greater_than=0`,
    10,
  );
  const trades = (Array.isArray(data.data) ? data.data : [])
    .map((t) => {
      const a = t.attributes ?? {};
      const isBuy = a.to_token_address === mint;
      const isSell = a.from_token_address === mint;
      if (!isBuy && !isSell) return null;
      const tokenAmount = num(isBuy ? a.to_token_amount : a.from_token_amount);
      const counterAmount = num(isBuy ? a.from_token_amount : a.to_token_amount);
      const volumeUsd = num(a.volume_in_usd);
      return {
        kind: isBuy ? ("buy" as const) : ("sell" as const),
        tokenAmount,
        counterAmount,
        volumeUsd,
        priceUsd:
          volumeUsd !== null && tokenAmount ? volumeUsd / tokenAmount : null,
        trader: a.tx_from_address && BASE58.test(a.tx_from_address) ? a.tx_from_address : null,
        txHash: typeof a.tx_hash === "string" ? a.tx_hash : null,
        timestamp: typeof a.block_timestamp === "string" ? a.block_timestamp : null,
      };
    })
    .filter((t) => t !== null)
    .slice(0, 50);
  return NextResponse.json({
    trades,
    source: "GeckoTerminal",
    updatedAt: new Date().toISOString(),
  });
}

export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get("address") ?? "";
  const pool = req.nextUrl.searchParams.get("pool");
  if (!BASE58.test(address)) {
    return NextResponse.json(
      { error: "Provide a valid Solana token address." },
      { status: 400 },
    );
  }
  try {
    if (pool !== null) {
      if (!BASE58.test(pool)) {
        return NextResponse.json(
          { error: "Provide a valid pool address." },
          { status: 400 },
        );
      }
      return await tradesResponse(address, pool);
    }

    const [dexResult, gtResult] = await Promise.allSettled([
      fetchJson<DexPair[]>(
        `https://api.dexscreener.com/tokens/v1/solana/${address}`,
        15,
      ),
      fetchJson<GtTokenInfo>(
        `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${address}/info`,
        60,
      ),
    ]);
    if (dexResult.status === "rejected") {
      return NextResponse.json(
        { error: "Live token data is unavailable. Please refresh shortly." },
        { status: 502 },
      );
    }
    const pairs = (Array.isArray(dexResult.value) ? dexResult.value : []).filter(
      (p) =>
        p.chainId === "solana" &&
        BASE58.test(p.pairAddress ?? "") &&
        (p.baseToken?.address === address || p.quoteToken?.address === address),
    );
    if (!pairs.length) {
      return NextResponse.json(
        {
          error:
            "No trading pair found for this token on DexScreener. It may not be trading yet, or the address is wrong.",
        },
        { status: 404 },
      );
    }
    // Most liquid pair is the headline pool (same rule as /api/trending),
    // but every pair DexScreener returns is listed in `pools` below so
    // Pump.fun, PumpSwap, Raydium and any other venue all show.
    const sortedPairs = [...pairs].sort(
      (a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0),
    );
    const pair = sortedPairs[0];
    const pools = sortedPairs.map((p) => {
      const mintIsBase = p.baseToken.address === address;
      const other = mintIsBase ? p.quoteToken : p.baseToken;
      return {
        dexId: p.dexId,
        dex: dexLabel(p.dexId),
        poolAddress: p.pairAddress,
        quoteSymbol: other.symbol || "",
        quoteAddress: other.address,
        // DexScreener prices the pair's base token; when our mint is the
        // quote side the price describes the other token, so it stays null.
        priceUsd: mintIsBase ? num(p.priceUsd) : null,
        priceNative: mintIsBase ? num(p.priceNative) : null,
        liquidityUsd: num(p.liquidity?.usd),
        volume24h: num(p.volume?.h24),
        volume1h: num(p.volume?.h1),
        buys24h: num(p.txns?.h24?.buys),
        sells24h: num(p.txns?.h24?.sells),
        pairCreatedAt: num(p.pairCreatedAt),
        dexScreenerUrl: httpsUrl(p.url),
        tradeUrl: poolTradeUrl(p, address),
      };
    });
    // One live badge per venue that actually has a pool for this mint.
    const sources = [...new Set(pools.map((p) => p.dexId))].map((dexId) => ({
      dexId,
      label: dexLabel(dexId),
      live: true as const,
      poolCount: pools.filter((p) => p.dexId === dexId).length,
    }));
    const raydiumPool = pools.find((p) => p.dexId === "raydium");
    const links = {
      jupiter: `https://jup.ag/swap/SOL-${address}`,
      // Only when a Raydium pool really exists for this mint.
      raydium: raydiumPool
        ? `https://raydium.io/swap/?inputMint=${raydiumPool.quoteAddress}&outputMint=${address}`
        : null,
      raydiumPool: raydiumPool?.poolAddress ?? null,
      // Pump.fun mints carry the "pump" suffix; other mints get no link
      // rather than a pump.fun page that does not exist.
      pumpFun: address.endsWith("pump") ? `https://pump.fun/coin/${address}` : null,
    };
    const isBase = pair.baseToken.address === address;
    const token = isBase ? pair.baseToken : pair.quoteToken;
    const quote = isBase ? pair.quoteToken : pair.baseToken;
    const gt =
      gtResult.status === "fulfilled" ? gtResult.value.data?.attributes : undefined;

    const socials = new Map<string, { type: string; url: string }>();
    const addSocial = (type: string, raw: unknown) => {
      const url = httpsUrl(raw);
      if (url && !socials.has(url)) socials.set(url, { type, url });
    };
    for (const s of pair.info?.socials ?? []) addSocial(s.type || "link", s.url);
    for (const w of pair.info?.websites ?? []) addSocial("website", w.url);
    for (const w of gt?.websites ?? []) addSocial("website", w);
    if (gt?.twitter_handle) addSocial("twitter", `https://x.com/${gt.twitter_handle.replace(/^@/, "")}`);
    if (gt?.telegram_handle) addSocial("telegram", `https://t.me/${gt.telegram_handle.replace(/^@/, "")}`);
    addSocial("discord", gt?.discord_url ?? undefined);

    const launchpad = gt?.launchpad_details ?? null;
    const graduation = num(launchpad?.graduation_percentage);
    const bonding = launchpad
      ? {
          status: launchpad.completed ? ("migrated" as const) : ("bonding" as const),
          progressPct:
            graduation === null ? null : Math.min(100, Math.max(0, graduation)),
          completedAt: launchpad.completed_at ?? null,
          migratedPool:
            launchpad.migrated_destination_pool_address &&
            BASE58.test(launchpad.migrated_destination_pool_address)
              ? launchpad.migrated_destination_pool_address
              : null,
          source: "GeckoTerminal launchpad data",
        }
      : pair.dexId === "pumpfun"
        ? {
            // On the pump.fun bonding curve, but no graduation figure was
            // returned — say so instead of estimating one.
            status: "bonding" as const,
            progressPct: null,
            completedAt: null,
            migratedPool: null,
            source: "DexScreener (bonding-curve pair); graduation % not available",
          }
        : null;

    return NextResponse.json({
      coin: {
        mint: address,
        name: token.name || gt?.name || "Unknown token",
        symbol: token.symbol || gt?.symbol || "",
        image: httpsUrl(pair.info?.imageUrl) || httpsUrl(gt?.image_url) || "",
        header: httpsUrl(pair.info?.header) || "",
        description: typeof gt?.description === "string" ? gt.description : "",
        socials: [...socials.values()],
        pool: {
          address: pair.pairAddress,
          dexId: pair.dexId,
          dexScreenerUrl: httpsUrl(pair.url),
          quoteSymbol: quote.symbol || "",
          quoteAddress: quote.address,
          pairCreatedAt: num(pair.pairCreatedAt),
          pairCount: pairs.length,
        },
        // DexScreener prices the pair's base token; if our mint is the quote
        // side those figures describe the other token, so null them out
        // rather than show wrong numbers.
        priceUsd: isBase ? num(pair.priceUsd) : null,
        priceNative: isBase ? num(pair.priceNative) : null,
        marketCap: isBase ? num(pair.marketCap) : null,
        fdv: isBase ? num(pair.fdv) : null,
        liquidityUsd: num(pair.liquidity?.usd),
        volume: {
          h24: num(pair.volume?.h24),
          h6: num(pair.volume?.h6),
          h1: num(pair.volume?.h1),
          m5: num(pair.volume?.m5),
        },
        txns: {
          h24: {
            buys: num(pair.txns?.h24?.buys),
            sells: num(pair.txns?.h24?.sells),
          },
          h1: {
            buys: num(pair.txns?.h1?.buys),
            sells: num(pair.txns?.h1?.sells),
          },
        },
        priceChange: {
          m5: isBase ? num(pair.priceChange?.m5) : null,
          h1: isBase ? num(pair.priceChange?.h1) : null,
          h6: isBase ? num(pair.priceChange?.h6) : null,
          h24: isBase ? num(pair.priceChange?.h24) : null,
        },
        pools,
        sources,
        links,
        bonding,
        creator: {
          address:
            gt?.developer_address && BASE58.test(gt.developer_address)
              ? gt.developer_address
              : null,
          holdingPct: num(gt?.developer_holding_percentage),
          holders: num(gt?.holders?.count),
          mintAuthority: gt?.mint_authority ?? null,
          freezeAuthority: gt?.freeze_authority ?? null,
          // GeckoTerminal token info (incl. launchpad_details: graduation %,
          // completed/completed_at, migrated_destination_pool_address) and
          // DexScreener return no creator-fee earnings field, so this stays
          // an honest null — never estimated from volume.
          fees: null,
          feesNote:
            "Creator fee data is not available from the data source: DexScreener and GeckoTerminal do not return creator fee earnings.",
          source: gt ? "GeckoTerminal token info" : null,
        },
      },
      source: "DexScreener / GeckoTerminal",
      updatedAt: new Date().toISOString(),
    });
  } catch {
    return NextResponse.json(
      { error: "Live token data is unavailable. Please refresh shortly." },
      { status: 502 },
    );
  }
}
