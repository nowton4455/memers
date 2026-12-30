import { NextRequest, NextResponse } from "next/server";
type Profile = {
  chainId: string;
  tokenAddress: string;
  icon?: string;
  description?: string;
};
type Pair = {
  dexId: string;
  pairAddress?: string;
  baseToken: { address: string; name: string; symbol: string };
  marketCap?: number;
  fdv?: number;
  liquidity?: { usd?: number };
  volume?: { h24?: number };
  txns?: { h1?: { buys?: number } };
  info?: { imageUrl?: string };
  url: string;
  pairCreatedAt?: number;
};
// Raydium API v3 pool item (api-v3.raydium.io/pools/info/list): id is the
// pool address, tvl is pool liquidity in USD, day.volume is 24h volume.
type RaydiumPool = {
  id: string;
  mintA: { address: string; logoURI?: string };
  mintB: { address: string; logoURI?: string };
  tvl?: number;
  day?: { volume?: number };
};
export async function GET(req: NextRequest) {
  try {
    const isNew = req.nextUrl.searchParams.get("tab") === "new";
    const platform = req.nextUrl.searchParams.get("platform");
    const options = { next: { revalidate: 60 }, signal: AbortSignal.timeout(10000) };
    const sources = await Promise.allSettled([
      fetch("https://api.dexscreener.com/token-profiles/latest/v1", options).then(async r => { if(!r.ok) throw new Error("Profiles unavailable"); return await r.json() as Profile[]; }),
      // Raydium API v3 top pools by 24h volume, so active Raydium coins are
      // discovered even when they have no recent DexScreener profile.
      fetch("https://api-v3.raydium.io/pools/info/list?poolType=all&poolSortField=volume24h&sortType=desc&pageSize=50&page=1", options).then(async r => {
        if(!r.ok) throw new Error("Pool discovery unavailable");
        const data = await r.json() as { data?: { data?: RaydiumPool[] } };
        return (data.data?.data || []).flatMap(p => [p.mintA,p.mintB]).map(m => ({ chainId: "solana", tokenAddress: m.address, icon: m.logoURI }));
      }),
    ]);
    if(sources.every(r => r.status === "rejected")) throw new Error("Token discovery unavailable");
    const dexProfiles: Profile[] = sources[0].status === "fulfilled" && Array.isArray(sources[0].value) ? sources[0].value : [];
    const raydiumProfiles: Profile[] = sources[1].status === "fulfilled" && Array.isArray(sources[1].value) ? sources[1].value : [];
    const excluded = new Set(["So11111111111111111111111111111111111111112", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
    const unique = new Map<string,Profile>();
    const addProfile = (profile: Profile) => {
      if(profile.chainId !== "solana" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(profile.tokenAddress) || excluded.has(profile.tokenAddress)) return;
      const old = unique.get(profile.tokenAddress);
      if(!old) unique.set(profile.tokenAddress, profile);
      else unique.set(profile.tokenAddress, { ...old, icon: old.icon || profile.icon, description: old.description || profile.description });
    };
    // Reserve candidate slots for Raydium top-pool mints first (except on the
    // Pump.fun tab, where they would only be filtered out) so a long profile
    // list can never push Raydium pools out of the 60-token lookup.
    if(platform !== "pumpfun") for(const profile of raydiumProfiles.slice(0,30)) addProfile(profile);
    for(const profile of dexProfiles) addProfile(profile);
    if(platform === "pumpfun") for(const profile of raydiumProfiles) addProfile(profile);
    const solana = [...unique.values()].slice(0,60);
    if (!solana.length) return NextResponse.json({ tokens: [], source: "DEX Screener / Raydium" });
    const batches = [solana.slice(0,30),solana.slice(30)].filter(batch => batch.length);
    const pairResponses = await Promise.allSettled(batches.map(batch => fetch("https://api.dexscreener.com/tokens/v1/solana/" + batch.map(p => p.tokenAddress).join(","), { next: { revalidate: 60 }, signal: AbortSignal.timeout(10000) }).then(async r => { if(!r.ok) throw new Error("Market data unavailable"); return await r.json() as Pair[]; })));
    if(pairResponses.every(r => r.status === "rejected")) throw new Error("Market data unavailable");
    const pairs: Pair[] = pairResponses.flatMap(r => r.status === "fulfilled" && Array.isArray(r.value) ? r.value : []);
    const best = new Map<string, Pair>();
    for (const p of pairs) {
      if (!p.baseToken || !unique.has(p.baseToken.address) || !/^https:\/\//.test(p.url)) continue;
      if (platform === "raydium" && p.dexId !== "raydium") continue;
      if (platform === "pumpfun" && !p.dexId.startsWith("pump")) continue;
      const old = best.get(p.baseToken.address);
      if (!old || (p.liquidity?.usd || 0) > (old.liquidity?.usd || 0))
        best.set(p.baseToken.address, p);
    }
    const tokens = Array.from(best.values())
      .sort((a, b) =>
        isNew
          ? (b.pairCreatedAt || 0) - (a.pairCreatedAt || 0)
          : (b.txns?.h1?.buys || 0) - (a.txns?.h1?.buys || 0),
      )
      .map((p) => ({
        mint: p.baseToken.address,
        name: p.baseToken.name,
        symbol: p.baseToken.symbol,
        image:
          p.info?.imageUrl ||
          solana.find((t) => t.tokenAddress === p.baseToken.address)?.icon ||
          "",
        description:
          solana.find((t) => t.tokenAddress === p.baseToken.address)
            ?.description || p.baseToken.name,
        marketCap: p.marketCap || p.fdv || 0,
        buys: p.txns?.h1?.buys || 0,
        url: p.url,
        dexId: p.dexId,
        poolAddress: p.pairAddress || "",
        liquidityUsd: p.liquidity?.usd || 0,
        volume24h: p.volume?.h24 || 0,
        // Pump.fun mints end in "pump" and keep their coin page after
        // graduating to PumpSwap, so link by suffix as well as by venue.
        launchUrl: p.dexId.startsWith("pump") || p.baseToken.address.endsWith("pump") ? `https://pump.fun/coin/${p.baseToken.address}` : "",
      }));
    return NextResponse.json({
      tokens,
      source: "DEX Screener / Raydium",
      updatedAt: new Date().toISOString(),
    });
  } catch {
    return NextResponse.json(
      { error: "Live token data is unavailable. Please refresh shortly." },
      { status: 502 },
    );
  }
}
