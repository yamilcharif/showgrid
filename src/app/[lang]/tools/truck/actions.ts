"use server";

import { cacheLife } from "next/cache";
import { getAccount } from "@/lib/auth";
import { caseQueries, readResults, type FoundCase, type WebResult } from "@/lib/caseSearch";

export interface CaseSearchResult {
  found: FoundCase[];
  /** why nothing could be searched */
  problem?: "account" | "no-key" | "failed";
}

/** One Google search through Serper.dev. Kept for days: gear doesn't change size, and every search costs. */
async function webSearch(q: string): Promise<WebResult[]> {
  "use cache";
  cacheLife("weeks");
  const res = await fetch("https://google.serper.dev/search", {
    method: "POST",
    headers: { "X-API-KEY": process.env.SERPER_API_KEY!.trim(), "Content-Type": "application/json" },
    body: JSON.stringify({ q, num: 10 }),
    signal: AbortSignal.timeout(8000),
  });
  // 401/403: wrong key; 429/402: out of searches. Thrown so a failure is never kept
  if (!res.ok) throw new Error(`Serper answered ${res.status} ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { organic?: { title?: string; link?: string; snippet?: string; attributes?: Record<string, unknown> }[] };
  return (body.organic ?? []).map((r) => ({
    title: r.title ?? "",
    link: r.link ?? "",
    snippet: [r.snippet ?? "", ...Object.entries(r.attributes ?? {}).map(([k, v]) => `${k}: ${v}`)].join(" · "),
  }));
}

/** Sizes and weights found on the web for a case or a piece of gear. Needs an account, since each search is paid for. */
export async function searchCases(typed: string): Promise<CaseSearchResult> {
  const q = String(typed).replace(/\s+/g, " ").trim().toLowerCase().slice(0, 100);
  if (q.length < 2) return { found: [] };
  if (!(await getAccount())) return { found: [], problem: "account" };
  if (!process.env.SERPER_API_KEY?.trim()) {
    console.error("searchCases: SERPER_API_KEY is not set on this server");
    return { found: [], problem: "no-key" };
  }
  const done = await Promise.allSettled(caseQueries(q).map(webSearch));
  const ok = done.flatMap((d) => (d.status === "fulfilled" ? [d.value] : []));
  for (const d of done) if (d.status === "rejected") console.error("searchCases: search failed", d.reason);
  if (!ok.length) return { found: [], problem: "failed" };
  return { found: readResults(q, ok.flat()) };
}
