"use client";

import Link from "next/link";
import { useState } from "react";
import { useSignedIn } from "@/components/AccountGate";
import { useT } from "@/components/I18n";
import type { FoundCase } from "@/lib/caseSearch";
import { fmt } from "@/lib/i18n/config";
import { fmtWeight } from "@/lib/truck";
import { searchCases, type CaseSearchResult } from "./actions";

/** Finds the size and weight of a case or piece of gear on the web, to add it without measuring. */
export function CaseSearch({ metric, onAdd }: { metric: boolean; onAdd: (c: FoundCase) => void }) {
  const all = useT();
  const t = all.truck.find;
  const signedIn = useSignedIn();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<CaseSearchResult | null>(null);
  const [added, setAdded] = useState<FoundCase | null>(null);

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || q.trim().length < 2) return;
    setAdded(null);
    if (signedIn === false) return setRes({ found: [], problem: "account" });
    setBusy(true);
    setRes(null);
    try {
      setRes(await searchCases(q));
    } catch {
      // offline, or the server didn't answer
      setRes({ found: [], problem: "failed" });
    } finally {
      setBusy(false);
    }
  };

  const n = (inches: number) => (metric ? Math.round(inches * 2.54) : Math.round(inches * 10) / 10);
  const size = (c: FoundCase) => `${n(c.l)} × ${n(c.w)} × ${n(c.h)} ${metric ? "cm" : "in"}`;

  return (
    <div className="case-find">
      <form role="search" onSubmit={search}>
        <input type="search" enterKeyHint="search" value={q} maxLength={100} placeholder={t.placeholder} aria-label={t.label} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" className="btn sm primary" disabled={busy || q.trim().length < 2}>
          {busy ? t.searching : t.search}
        </button>
      </form>
      <div aria-live="polite">
        {res?.problem === "account" ? (
          <p className="account-needed">
            🔒 {t.account}{" "}
            <Link className="btn sm primary" href="/sign-in?new=1">
              {all.tools.needAccountCta}
            </Link>
          </p>
        ) : res?.problem ? (
          <p className="muted small">{res.problem === "no-key" ? t.noKey : t.failed}</p>
        ) : res && !res.found.length ? (
          <p className="muted small">{t.none}</p>
        ) : res ? (
          <>
            <ul>
              {res.found.map((c) => (
                <li key={c.sources[0].url}>
                  <div>
                    <strong>{c.name}</strong>
                    <span className="num">
                      {size(c)}
                      {c.wt ? ` · ${fmtWeight(c.wt, metric)}` : ` · ${t.noWeight}`}
                    </span>
                    <span className="muted small">
                      {c.isCase ? t.isCase : t.bare}
                      {c.unitGuessed && ` · ${t.unitGuessed}`}
                      {" · "}
                      {c.sources.length > 1 && `${fmt(t.agree, { n: c.sources.length })} `}
                      {c.sources.map((s, j) => (
                        <span key={s.url}>
                          {j > 0 && ", "}
                          <a href={s.url} target="_blank" rel="noopener noreferrer">
                            {s.site}
                          </a>
                        </span>
                      ))}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn sm"
                    aria-label={`${t.add}: ${c.name}`}
                    onClick={() => {
                      onAdd(c);
                      // the results close, so the list with the new case is right below
                      setAdded(c);
                      setRes(null);
                      setQ("");
                    }}
                  >
                    {t.add}
                  </button>
                </li>
              ))}
            </ul>
            <p className="muted small">{t.check}</p>
          </>
        ) : added ? (
          <p className="small">
            ✓ {fmt(t.added, { name: added.name })} {added.isCase && added.wt ? t.emptyWeight : ""}
          </p>
        ) : null}
      </div>
    </div>
  );
}
