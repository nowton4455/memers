import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

// Public payment destination and prices approved by the site owner.
export const PLATFORM_RECEIVING_WALLET = "2Cj3RtZaWHwNGD6szajeppc1vMJKrHqdvs2iEBVZVWK4";
export const BASE_FEE_LAMPORTS = 200_000_000;
export const AUTHORITY_FEE_LAMPORTS = 100_000_000;
// Display strings derived from the lamport constants above — the single
// source of truth. Banner, fee panel, FAQ and the on-chain transfer all
// read from here, so the advertised price can never drift from the
// charged price again.
export const BASE_FEE_SOL = (BASE_FEE_LAMPORTS / 1_000_000_000).toFixed(1);
export const AUTHORITY_FEE_SOL = (AUTHORITY_FEE_LAMPORTS / 1_000_000_000).toFixed(1);
export const MAX_PLATFORM_FEE_SOL = ((BASE_FEE_LAMPORTS + AUTHORITY_FEE_LAMPORTS * 3) / 1_000_000_000).toFixed(1);
export type PaidAuthorities = {
  revokeMintAuthority: boolean;
  revokeFreezeAuthority: boolean;
  revokeUpdateAuthority?: boolean;
};
export function platformFeeLamports(config: PaidAuthorities): number {
  return BASE_FEE_LAMPORTS + AUTHORITY_FEE_LAMPORTS *
    [config.revokeMintAuthority, config.revokeFreezeAuthority, config.revokeUpdateAuthority].filter(Boolean).length;
}
export function platformFeeSol(config: PaidAuthorities): string {
  return (platformFeeLamports(config) / 1_000_000_000).toFixed(1);
}
export function platformFeeInstruction(payer: PublicKey, config: PaidAuthorities): TransactionInstruction {
  return SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(PLATFORM_RECEIVING_WALLET), lamports: platformFeeLamports(config) });
}
