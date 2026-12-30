import { NextRequest, NextResponse } from "next/server";
import { list, put } from "@vercel/blob";
import { randomUUID } from "node:crypto";

// Per-token comments stored in Vercel Blob (same storage as src/lib/storage.ts).
// One immutable JSON blob per comment under comments/{mint}/ — no
// read-modify-write race and no stale CDN copy of a single growing file.
// If Blob storage is not configured/reachable we return an honest 503;
// comments are never faked or kept only in memory.

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_RETURNED = 100;
const RATE_LIMIT = 5; // comments per IP per window (best effort, per instance)
const RATE_WINDOW_MS = 10 * 60 * 1000;

type StoredComment = {
  id: string;
  mint: string;
  name: string;
  comment: string;
  createdAt: string;
};

// In-memory rate limit: serverless instances each keep their own map, so this
// slows spam down but is not a hard guarantee. Documented as such.
const attempts = new Map<string, { times: number[]; lastText: string }>();

function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim() || "unknown";
  return req.headers.get("x-real-ip") || "unknown";
}

function clean(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function storageUnavailable() {
  return NextResponse.json(
    {
      error:
        "Comments storage is unavailable right now, so comments cannot be loaded or saved. Nothing was stored.",
      storageAvailable: false,
    },
    { status: 503 },
  );
}

function isStoredComment(value: unknown, mint: string): value is StoredComment {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  return (
    c.mint === mint &&
    typeof c.id === "string" &&
    typeof c.name === "string" &&
    c.name.length <= 32 &&
    typeof c.comment === "string" &&
    c.comment.length <= 500 &&
    typeof c.createdAt === "string" &&
    !Number.isNaN(Date.parse(c.createdAt))
  );
}

export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get("address") ?? "";
  if (!BASE58.test(address)) {
    return NextResponse.json(
      { error: "Provide a valid Solana token address." },
      { status: 400 },
    );
  }
  try {
    const { blobs } = await list({
      prefix: `comments/${address}/`,
      limit: 1000,
      abortSignal: AbortSignal.timeout(10000),
    });
    // Pathnames start with the epoch-ms timestamp, so sorting by pathname
    // sorts by time; newest first for display.
    const latest = [...blobs]
      .sort((a, b) => b.pathname.localeCompare(a.pathname))
      .slice(0, MAX_RETURNED);
    const loaded = await Promise.allSettled(
      latest.map(async (blob) => {
        const res = await fetch(blob.url, {
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error("Comment unavailable");
        return (await res.json()) as unknown;
      }),
    );
    const comments = loaded
      .flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))
      .filter((c): c is StoredComment => isStoredComment(c, address))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return NextResponse.json({ comments, storageAvailable: true });
  } catch {
    return storageUnavailable();
  }
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > 4000) {
      return NextResponse.json({ error: "Comment is too large." }, { status: 413 });
    }
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Send a valid comment." }, { status: 400 });
  }
  const { address, name, comment } = (body ?? {}) as Record<string, unknown>;
  if (typeof address !== "string" || !BASE58.test(address)) {
    return NextResponse.json(
      { error: "Provide a valid Solana token address." },
      { status: 400 },
    );
  }
  const cleanName = typeof name === "string" ? clean(name).replace(/\s+/g, " ") : "";
  const cleanComment = typeof comment === "string" ? clean(comment) : "";
  if (cleanName.length < 2 || cleanName.length > 32 || /https?:\/\//i.test(cleanName)) {
    return NextResponse.json(
      { error: "Use a display name of 2–32 characters, without links." },
      { status: 400 },
    );
  }
  if (!cleanComment || cleanComment.length > 500) {
    return NextResponse.json(
      { error: "Write a comment of 1–500 characters." },
      { status: 400 },
    );
  }
  if ((cleanComment.match(/https?:\/\//gi) ?? []).length > 2) {
    return NextResponse.json(
      { error: "Comments can contain at most 2 links." },
      { status: 400 },
    );
  }

  const ip = clientIp(req);
  const now = Date.now();
  const entry = attempts.get(ip) ?? { times: [], lastText: "" };
  entry.times = entry.times.filter((t) => now - t < RATE_WINDOW_MS);
  if (entry.times.length >= RATE_LIMIT) {
    return NextResponse.json(
      { error: "Too many comments from this connection. Please wait a few minutes." },
      { status: 429 },
    );
  }
  if (entry.lastText === `${address}:${cleanComment}`) {
    return NextResponse.json(
      { error: "That exact comment was just posted. Please don't repeat it." },
      { status: 429 },
    );
  }

  const stored: StoredComment = {
    id: randomUUID(),
    mint: address,
    name: cleanName,
    comment: cleanComment,
    createdAt: new Date(now).toISOString(),
  };
  try {
    await put(
      `comments/${address}/${now}-${stored.id}.json`,
      JSON.stringify(stored),
      {
        access: "public",
        allowOverwrite: false,
        contentType: "application/json",
        abortSignal: AbortSignal.timeout(15000),
      },
    );
  } catch {
    return storageUnavailable();
  }
  entry.times.push(now);
  entry.lastText = `${address}:${cleanComment}`;
  attempts.set(ip, entry);
  if (attempts.size > 5000) attempts.clear(); // bound memory on long-lived instances
  return NextResponse.json({ comment: stored }, { status: 201 });
}
