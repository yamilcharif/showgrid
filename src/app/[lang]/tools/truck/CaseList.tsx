"use client";

import { NumInput } from "@/components/NumInput";
import type { Dict } from "@/lib/i18n/en";
import { fmt } from "@/lib/i18n/config";
import type { CaseType, Group } from "@/lib/truck";

interface Props {
  t: Dict["truck"];
  /** each case with how many are still to load, counting every truck */
  cases: { ty: CaseType; n: number }[];
  groups: Group[];
  metric: boolean;
  toShown: (inches: number) => number;
  fromShown: (v: string) => number;
  toShownWt: (lb: number | undefined) => number | "";
  fromShownWt: (v: string) => number;
  onChange: (id: string, patch: Partial<CaseType>) => void;
  onRemove: (id: string) => void;
  onDrag: (e: React.PointerEvent, ty: CaseType) => void;
  onLoad: (ty: CaseType) => void;
}

/** The one case list: what you have, how many are left to load, and where they are dragged to the truck from. */
export function CaseList({ t, cases, groups, metric, toShown, fromShown, toShownWt, fromShownWt, onChange, onRemove, onDrag, onLoad }: Props) {
  if (!cases.length) return <p className="case-empty muted small">{t.emptyList}</p>;
  const unit = metric ? "cm" : "in";
  return (
    <>
      <p className="muted small">{t.dragHint}</p>
      <ul className="case-list">
        {cases.map(({ ty, n }) => (
          <li
            key={ty.id}
            className={n ? "ready" : undefined}
            style={{ borderLeftColor: ty.color }}
            onPointerDown={(e) => {
              if (!n || e.button !== 0) return;
              const el = e.target as HTMLElement;
              if (el.closest("input, select, button, label")) return;
              // a finger on the card scrolls the list; it drags from the handle only
              if (e.pointerType !== "mouse" && !el.closest(".case-grip")) return;
              onDrag(e, ty);
            }}
          >
            <div className="case-top">
              <span className="case-grip" aria-hidden="true">
                ⠿
              </span>
              <input type="color" className="swatch-pick" value={ty.color} aria-label={t.changeColor} title={t.changeColor} onChange={(e) => onChange(ty.id, { color: e.target.value })} />
              <input value={ty.name} maxLength={60} aria-label={t.caseName} title={ty.name} onChange={(e) => onChange(ty.id, { name: e.target.value })} />
              <button type="button" className="link small" onClick={() => onRemove(ty.id)}>
                {t.remove}
              </button>
            </div>
            <div className="case-nums">
              {(["l", "w", "h"] as const).map((k) => (
                <label key={k}>
                  <span>
                    {k === "l" ? t.length : k === "w" ? t.width : t.height} {unit}
                  </span>
                  <NumInput min={1} value={toShown(ty[k])} onChange={(e) => onChange(ty.id, { [k]: fromShown(e.target.value) })} />
                </label>
              ))}
              <label>
                <span>
                  {t.weight} {metric ? "kg" : "lb"}
                </span>
                <NumInput min={0} value={toShownWt(ty.wt)} onChange={(e) => onChange(ty.id, { wt: fromShownWt(e.target.value) })} />
              </label>
              <label>
                <span>{t.qty}</span>
                <NumInput min={0} max={500} value={ty.qty} onChange={(e) => onChange(ty.id, { qty: Math.max(0, Math.min(500, Math.round(Number(e.target.value) || 0))) })} />
              </label>
            </div>
            <div className="case-foot">
              {groups.length > 0 && (
                <select
                  value={ty.group ?? ""}
                  aria-label={t.groupCol}
                  onChange={(e) => {
                    const g = groups.find((x) => x.id === e.target.value);
                    onChange(ty.id, g ? { group: g.id, color: g.color } : { group: null });
                  }}
                >
                  <option value="">{t.groupNone}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              )}
              <span className="muted small">{n ? fmt(t.left, { n }) : ty.qty ? `✓ ${t.allLoaded}` : ""}</span>
              <button type="button" className="btn sm" disabled={!n} onClick={() => onLoad(ty)}>
                {t.loadOne}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
