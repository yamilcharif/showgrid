"use client";

import { NumInput } from "@/components/NumInput";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountNeeded, useSignedIn } from "@/components/AccountGate";
import { ConfirmButton } from "@/components/ConfirmButton";
import { useT } from "@/components/I18n";
import { shrinkImage } from "@/lib/image";
import { ProjectBar, useToolState } from "@/components/Projects";
import { ToolFiles } from "@/components/ToolFiles";
import { useI18n } from "@/components/I18n";
import { fmt, plural } from "@/lib/i18n/config";
import {
  CASE_COLORS,
  CASE_PRESETS,
  TRUCKS,
  fmtLen,
  fmtWeight,
  footprint,
  GROUP_PRESETS,
  barLoss,
  dropSamples,
  findSpot,
  tooHigh,
  landing,
  looseCases,
  turned,
  centered,
  moveGroup,
  settle,
  snap,
  stats,
  type CaseType,
  type Placed,
  caseNumbers,
  fleetOf,
  openTruck,
  truckName,
  type TruckPlan as Saved,
} from "@/lib/truck";
import { CaseList } from "./CaseList";
import { CaseSearch } from "./CaseSearch";
import { GroupTable } from "./GroupTable";
import { TruckPrint, type PrintMode } from "./TruckPrint";

// three.js is only loaded in the browser, and only on this page
const Truck3D = dynamic(() => import("./Truck3D").then((m) => m.Truck3D), { ssr: false });

const STORE_KEY = "sg_truck";
const CAB = 64;
const PAD = 14;


const uid = () => Math.random().toString(36).slice(2, 10);

/** A new plan: an empty truck and an empty case list. */
const START: Saved = { truck: TRUCKS[2], types: [], placed: [], metric: false };

interface Drag {
  /** moving a case already in the truck; null when it comes from the list */
  uid: string | null;
  /** several selected cases moving together with it */
  group?: string[];
  type: string;
  rot: boolean;
  tilt: 0 | 90 | 180;
  /** where in the case it was grabbed, in inches */
  gx: number;
  gy: number;
  x: number;
  y: number;
  /** the pointer on the screen */
  px: number;
  py: number;
  over: boolean;
}

/** A box drawn over the floor to select the cases it touches, in inches. */
interface Lasso {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** what was selected before, when adding to it (Shift) */
  keep: string[];
}

/** Steps ⌘Z can go back. */
const UNDO_STEPS = 100;
/** Fields with their own undo while you type in them. */
const typingIn = (el: Element | null) => el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !["checkbox", "color", "file", "radio"].includes(el.type));

export function TruckPlanner() {
  const t = useT().truck;
  const { t: T, locale } = useI18n();
  const tf = T.files;
  // kept in the open project, or on this device
  const { state, setState, project, saving } = useToolState("truck", STORE_KEY, START, (v) => {
    const saved = v as Saved;
    return saved?.truck && Array.isArray(saved.types) && Array.isArray(saved.placed) ? dropSamples(saved, t.presetNames) : START;
  });
  const [picked, setSel] = useState<string[]>([]);
  const [lasso, setLasso] = useState<Lasso | null>(null);
  // the case that found no place in the truck
  const [noRoom, setNoRoom] = useState<string | null>(null);
  const [drag, setDragState] = useState<Drag | null>(null);
  const [printing, setPrinting] = useState<{ mode: PrintMode; shot: string | null } | null>(null);
  // using the planner is open to everyone; printing needs an account
  const signedIn = useSignedIn();
  const [askAccount, setAskAccount] = useState(false);
  const print = (mode: PrintMode) => {
    if (!signedIn) return setAskAccount(true);
    setPrinting({ mode, shot: mode === "plan" ? (shotRef.current?.() ?? null) : null });
  };
  const shotRef = useRef<(() => string | null) | null>(null);
  // the pointer handlers read the drag from here, so a drop is handled once
  const dragRef = useRef<Drag | null>(null);
  const setDrag = useCallback((d: Drag | null) => {
    dragRef.current = d;
    setDragState(d);
  }, []);
  const svgRef = useRef<SVGSVGElement>(null);
  const { truck, types, placed, metric } = state;
  const fromDoors = state.fromDoors ?? true;
  const typeMap = useMemo(() => new Map(types.map((ty) => [ty.id, ty])), [types]);
  // a selected case may be gone after an undo
  const sel = useMemo(() => picked.filter((id) => placed.some((p) => p.uid === id)), [picked, placed]);
  // print what was asked for, then put the page back
  useEffect(() => {
    if (!printing) return;
    document.body.dataset.print = printing.mode;
    const done = () => setPrinting(null);
    window.addEventListener("afterprint", done);
    const id = setTimeout(() => window.print(), 150);
    return () => {
      clearTimeout(id);
      window.removeEventListener("afterprint", done);
      delete document.body.dataset.print;
    };
  }, [printing]);


  // ---------- undo ----------

  // the plan as last changed here, and the ones before and after it
  const latest = useRef(state);
  const history = useRef<{ past: Saved[]; future: Saved[]; typed: { el: Element; at: number } | null }>({ past: [], future: [], typed: null });
  const [steps, setSteps] = useState({ back: 0, forward: 0 });
  const countSteps = () => setSteps({ back: history.current.past.length, forward: history.current.future.length });
  useEffect(() => {
    if (state === latest.current) return;
    // loaded from the project or this device, not edited here: there is nothing to go back to
    latest.current = state;
    history.current = { past: [], future: [], typed: null };
    countSteps();
  }, [state]);

  // `tidy`: after a case is moved, one left without enough under it goes to the nearest place that holds it.
  // `step`: whether ⌘Z takes it back
  const update = useCallback((fn: (s: Saved) => Saved, tidy = false, step = true) => {
    const s = latest.current;
    const next = fn(s);
    const map = new Map(next.types.map((ty) => [ty.id, ty]));
    // a case taken off the list leaves every truck
    const fleet = next.fleet?.map((f) => (f.placed.some((p) => !map.has(p.type)) ? { ...f, placed: f.placed.filter((p) => map.has(p.type)) } : f));
    const done = { ...next, ...(fleet ? { fleet } : {}), placed: settle(next.placed.filter((p) => map.has(p.type)), map, tidy ? next.truck : undefined) };
    if (step) {
      const h = history.current;
      // typing in one field is one step, not one per letter
      const el = !tidy && next.placed === s.placed && document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
      const now = Date.now();
      if (!(el && h.typed?.el === el && now - h.typed.at < 1500)) h.past = [...h.past, s].slice(-UNDO_STEPS);
      h.typed = el && { el, at: now };
      h.future = [];
      countSteps();
    }
    latest.current = done;
    setState(done);
  }, [setState]);

  const travel = useCallback((dir: "back" | "forward") => {
    const h = history.current;
    const to = dir === "back" ? h.past.pop() : h.future.pop();
    if (!to) return;
    (dir === "back" ? h.future : h.past).push(latest.current);
    h.typed = null;
    latest.current = to;
    setState(to);
    setNoRoom(null);
    countSteps();
  }, [setState]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || typingIn(document.activeElement)) return;
      const k = e.key.toLowerCase();
      if (k !== "z" && !(k === "y" && e.ctrlKey)) return;
      e.preventDefault();
      // not with a case in hand
      if (!dragRef.current) travel(k === "y" || e.shiftKey ? "forward" : "back");
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [travel]);

  // the tour's trucks: Truck 1, Truck 2… sharing one case list
  const fleet = fleetOf(state);
  const cur = Math.min(Math.max(0, state.cur ?? 0), fleet.length - 1);
  const curName = truckName(fleet[cur], cur, t.truckWord);
  const [removing, setRemoving] = useState(false);
  const pickTruck = (i: number) => {
    setSel([]);
    setRemoving(false);
    // looking at another truck changes nothing: it is not a step to undo
    update((s) => openTruck(s, i), false, false);
  };
  const addTruck = () => {
    setSel([]);
    setRemoving(false);
    update((s) => {
      const list = fleetOf(s);
      // same size as the open one, empty
      const next = [...list, { id: uid(), name: "", truck: s.truck, placed: [] }];
      return openTruck({ ...s, fleet: next }, next.length - 1);
    });
  };
  const removeTruck = () => {
    setSel([]);
    setRemoving(false);
    update((s) => {
      const list = fleetOf(s);
      if (list.length < 2) return s;
      const i = Math.min(Math.max(0, s.cur ?? 0), list.length - 1);
      const next = list.filter((_, j) => j !== i);
      return openTruck({ ...s, fleet: next, cur: 0 }, Math.max(0, i - 1));
    });
  };

  const len = (n: number) => fmtLen(n, metric);
  // inputs show inches or centimetres; the plan is kept in inches
  const toShown = (n: number) => (metric ? Math.round(n * 2.54) : Math.round(n));
  const toShownWt = (lb: number | undefined) => (lb ? (metric ? Math.round(lb * 0.4536) : Math.round(lb)) : "");
  const fromShownWt = (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(100000, metric ? n / 0.4536 : n) : 0;
  };
  const fromShown = (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(2000, metric ? n / 2.54 : n) : 1;
  };

  // ---------- dragging ----------

  const toTruck = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current;
    const m = svg?.getScreenCTM();
    if (!svg || !m) return null;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: pt.x - CAB, y: pt.y };
  };

  // where the press started, until it turns into a drag: a press that never moves only selects the case
  const press = useRef<{ x: number; y: number } | null>(null);
  const startDrag = (e: React.PointerEvent, d: Omit<Drag, "x" | "y" | "px" | "py" | "over">) => {
    e.preventDefault();
    // out of any field, so the keyboard (⌘Z, Delete, R) acts on the truck
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    press.current = { x: e.clientX, y: e.clientY };
    const p = toTruck(e);
    if (!d.group) setSel(d.uid ? [d.uid] : []);
    setDrag({ ...d, x: p ? p.x - d.gx : -9999, y: p ? p.y - d.gy : -9999, px: e.clientX, py: e.clientY, over: false });
  };

  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      const p = toTruck(e);
      if (!d || !p) return;
      if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) < 5) return;
      press.current = null;
      const over = p.x > -CAB * 0.3 && p.x < truck.l + 20 && p.y > -20 && p.y < truck.w + 20;
      setDrag({ ...d, x: p.x - d.gx, y: p.y - d.gy, px: e.clientX, py: e.clientY, over });
    };
    const up = () => {
      const d = dragRef.current;
      setDrag(null);
      const ty = d && typeMap.get(d.type);
      if (!d || !ty) return;
      // a click or tap: the case stays where it is, selected to turn or tilt it
      if (press.current) {
        press.current = null;
        if (d.group && d.uid) setSel([d.uid]);
        return;
      }
      if (!d.over) {
        // dropped off the truck: back to the list
        const gone = d.group ?? [d.uid];
        if (d.uid) update((s) => ({ ...s, placed: s.placed.filter((p) => !gone.includes(p.uid)) }), true);
        setSel([]);
        return;
      }
      const from = d.group && placed.find((p) => p.uid === d.uid);
      if (d.group && from) {
        const next = moveGroup(placed, typeMap, truck, new Set(d.group), d.x - from.x, d.y - from.y);
        setNoRoom(next ? null : plural(d.group.length, t.nCases));
        if (next) update((s) => ({ ...s, placed: next }));
        return;
      }
      const f = footprint({ uid: "", type: d.type, x: d.x, y: d.y, z: 0, rot: d.rot, tilt: d.tilt }, ty);
      // without it, the cases it was holding come down first
      const others = settle(placed.filter((p) => p.uid !== d.uid), typeMap, truck);
      const at = landing({ ...f, ...snap(f, truck, others, typeMap) }, truck, others, typeMap);
      setNoRoom(at ? null : ty.name);
      // nothing holds it anywhere: it stays where it was, in the truck or in the list
      if (!at) return;
      const id = d.uid ?? uid();
      // a high z settles it on top of whatever is under it
      const next: Placed = { uid: id, type: d.type, x: at.x, y: at.y, z: 1e6, rot: d.rot, tilt: d.tilt };
      update((s) => ({ ...s, placed: [...s.placed.filter((p) => p.uid !== id), next] }), true);
      setSel([id]);
    };
    const key = (e: KeyboardEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if ((e.key === "r" || e.key === "R") && !d.group) setDrag({ ...d, rot: !d.rot, gx: d.gy, gy: d.gx });
      if (e.key === "Escape") setDrag(null);
    };
    window.addEventListener("pointermove", move);
    // the phone took the touch for itself (a call, a system gesture): nothing moves
    const cancel = () => {
      press.current = null;
      setDrag(null);
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
    };
    // the listeners only need re-binding when a drag starts or ends, or the plan changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag !== null, truck, placed, typeMap, update, setDrag]);

  // a case held at the top or bottom edge scrolls the page, to reach the truck when it is off the screen (phones)
  useEffect(() => {
    if (!drag) return;
    const id = setInterval(() => {
      const d = dragRef.current;
      if (!d || press.current) return;
      if (d.py > window.innerHeight - 90) window.scrollBy(0, 14);
      else if (d.py < 100) window.scrollBy(0, -14);
    }, 16);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs for as long as something is held
  }, [drag !== null]);

  const turn = useCallback(
    (id: string, change: Partial<Pick<Placed, "rot" | "tilt">>) => {
      const next = turned(placed, typeMap, truck, id, change);
      setNoRoom(next ? null : (typeMap.get(placed.find((p) => p.uid === id)?.type ?? "")?.name ?? null));
      if (next) update((s) => ({ ...s, placed: next }));
    },
    [update, placed, typeMap, truck],
  );
  const rotate = useCallback((id: string) => turn(id, { rot: !placed.find((p) => p.uid === id)?.rot }), [turn, placed]);
  /** Tips a case: 0° on its wheels, 90° standing on its end, 180° upside down. */
  const tilt = useCallback((id: string, deg: 0 | 90 | 180) => turn(id, { tilt: deg }), [turn]);
  const unload = useCallback((ids: string[]) => {
    update((s) => ({ ...s, placed: s.placed.filter((p) => !ids.includes(p.uid)) }), true);
    setSel([]);
  }, [update]);
  const middle = useMemo(() => centered(placed, typeMap, truck), [placed, typeMap, truck]);

  // ---------- selecting several ----------

  const startLasso = (e: React.PointerEvent) => {
    const p = toTruck(e);
    if (!p || e.button !== 0) return;
    e.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const keep = e.shiftKey || e.metaKey || e.ctrlKey ? sel : [];
    setSel(keep);
    setLasso({ x0: p.x, y0: p.y, x1: p.x, y1: p.y, keep });
  };
  useEffect(() => {
    if (!lasso) return;
    const move = (e: PointerEvent) => {
      const p = toTruck(e);
      if (!p) return;
      const [x0, x1] = [Math.min(lasso.x0, p.x), Math.max(lasso.x0, p.x)];
      const [y0, y1] = [Math.min(lasso.y0, p.y), Math.max(lasso.y0, p.y)];
      setLasso({ ...lasso, x1: p.x, y1: p.y });
      const inside = placed.filter((c) => {
        const f = footprint(c, typeMap.get(c.type)!);
        return x1 - x0 + y1 - y0 > 3 && f.x < x1 && x0 < f.x + f.l && f.y < y1 && y0 < f.y + f.w;
      });
      setSel([...new Set([...lasso.keep, ...inside.map((c) => c.uid)])]);
    };
    const end = () => setLasso(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [lasso, placed, typeMap]);

  /** Puts one more of a case in the first place it fits, for whoever would rather not drag. */
  const loadOne = (ty: CaseType) => {
    const at = findSpot(ty, truck, placed, typeMap);
    setNoRoom(at ? null : ty.name);
    if (!at) return;
    const id = uid();
    update((s) => ({ ...s, placed: [...s.placed, { uid: id, type: ty.id, x: at.x, y: at.y, z: 1e6, rot: at.rot, tilt: 0 }] }), true);
    setSel([id]);
  };

  // keyboard on the selected cases
  useEffect(() => {
    if (!sel.length || drag) return;
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if ((e.key === "r" || e.key === "R") && !e.metaKey && !e.ctrlKey && sel.length === 1) rotate(sel[0]);
      if (e.key === "Escape") setSel([]);
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        unload(sel);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [sel, drag, rotate, unload]);

  // ---------- derived ----------

  const held = drag?.uid ?? null;
  const heldGroup = drag?.group;
  const away = !!drag?.over;
  // once a case is carried off, the ones it was holding come down, as they will when it is dropped
  const shown = useMemo(() => {
    if (!held) return placed;
    const others = placed.filter((p) => p.uid !== held && !heldGroup?.includes(p.uid));
    return away ? settle(others, typeMap, truck) : others;
  }, [placed, held, heldGroup, away, typeMap, truck]);
  const loose = useMemo(() => looseCases(placed, typeMap), [placed, typeMap]);
  // a case loaded in any truck is no longer left to load
  const loadedAll = fleet.flatMap((f) => f.placed);
  const left = types.map((ty) => ({ ty, n: Math.max(0, ty.qty - loadedAll.filter((p) => p.type === ty.id).length) }));
  const st = stats(truck, placed, typeMap);
  // what is in hand, drawn where it would land; red when it hits the ceiling, or when nothing would hold it
  const ghosts = ((): { x: number; y: number; l: number; w: number; z: number; ty: CaseType; tall: boolean }[] => {
    if (!drag) return [];
    const ty = typeMap.get(drag.type);
    if (!ty) return [];
    const from = drag.group && placed.find((p) => p.uid === drag.uid);
    if (drag.group && from) {
      const ids = new Set(drag.group);
      const [dx, dy] = [drag.x - from.x, drag.y - from.y];
      const next = drag.over ? moveGroup(placed, typeMap, truck, ids, dx, dy) : null;
      const list = next ?? placed.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
      return list
        .filter((p) => ids.has(p.uid))
        .sort((a, b) => a.z - b.z)
        .map((p) => {
          const f = footprint(p, typeMap.get(p.type)!);
          return { ...f, z: p.z, ty: typeMap.get(p.type)!, tall: drag.over && (!next || tooHigh(f, p.z, truck)) };
        });
    }
    const f = footprint({ uid: "", type: drag.type, x: drag.x, y: drag.y, z: 0, rot: drag.rot, tilt: drag.tilt }, ty);
    const at = drag.over ? snap(f, truck, shown, typeMap) : { x: f.x, y: f.y };
    const to = drag.over ? landing({ ...f, ...at }, truck, shown, typeMap) : { ...at, z: 0 };
    return [{ ...f, ...at, z: 0, ...to, ty, tall: !to || tooHigh({ ...f, ...to }, to.z, truck) }];
  })();
  const boxes3d = useMemo(
    () =>
      placed.map((p) => {
        const ty = typeMap.get(p.type)!;
        const f = footprint(p, ty);
        return { id: p.uid, ...f, z: p.z, color: ty.color, bad: tooHigh(f, p.z, truck) || loose.has(p.uid), sel: sel.includes(p.uid) };
      }),
    [placed, typeMap, truck, sel, loose],
  );

  const vbW = CAB + truck.l + PAD;
  const vbH = truck.w;
  const selCase = sel.length === 1 ? placed.find((p) => p.uid === sel[0]) : null;
  const sorted = [...shown].sort((a, b) => a.z - b.z);
  const nums = caseNumbers(placed, typeMap, fromDoors);

  return (
    <div className="truck-tool">
      <ProjectBar project={project} saving={saving} />
      <ToolFiles
        tool="truck"
        name={fleet.length > 1 ? `${project?.name ?? t.planTitle} · ${fmt(t.nTrucks, { n: fleet.length })}` : `${project?.name ?? t.planTitle} · ${truck.key === "custom" ? Math.round(truck.l / 12) : truck.key}'`}
        data={state}
        onOpen={(v) => {
          const saved = v as Saved;
          if (saved?.truck && Array.isArray(saved.types) && Array.isArray(saved.placed)) update(() => saved);
        }}
        downloadLabel={tf.truckPdf}
        download={
          loadedAll.length
            ? async () => {
                // the plan and the case labels of every loaded truck, together
                const [{ truckPlanPdf, truckLabelsPdf, safeName }, { zipSync }] = await Promise.all([import("@/lib/projectExport"), import("fflate")]);
                const date = new Date().toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
                const files: Record<string, Uint8Array> = {};
                for (const [i, f] of fleet.entries()) {
                  if (!f.placed.length) continue;
                  const one = { ...state, truck: f.truck, placed: f.placed, fleet: undefined, cur: undefined, truckLabel: fleet.length > 1 ? truckName(f, i, t.truckWord) : undefined };
                  const base = safeName(fleet.length > 1 ? `${project?.name ?? t.planTitle} ${truckName(f, i, t.truckWord)}` : `${project?.name ?? t.planTitle} ${f.truck.key}'`);
                  files[`${base} - plan.pdf`] = new Uint8Array(await truckPlanPdf(one, t, date));
                  files[`${base} - case labels.pdf`] = new Uint8Array(await truckLabelsPdf(one, t));
                }
                const base = safeName(`${project?.name ?? t.planTitle}${fleet.length > 1 ? "" : ` ${truck.key}'`}`);
                const zip = zipSync(files);
                return { blob: new Blob([zip as BlobPart], { type: "application/zip" }), name: `${base}.zip` };
              }
            : undefined
        }
      />
      <aside className="auth-form truck-side">
        <div className="field truck-fleet">
          <span>{t.trucks}</span>
          <div className="truck-tabs" role="tablist" aria-label={t.trucks}>
            {fleet.map((f, i) => (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={i === cur}
                className={i === cur ? "on" : undefined}
                onClick={() => i !== cur && pickTruck(i)}
              >
                🚛 {truckName(f, i, t.truckWord)}
                {f.placed.length > 0 && <span className="muted num"> · {f.placed.length}</span>}
              </button>
            ))}
            <button type="button" className="truck-add" onClick={addTruck}>
              {t.addTruck}
            </button>
          </div>
          {fleet.length > 1 && (
            <div className="truck-name">
              <input
                value={fleet[cur].name}
                maxLength={40}
                placeholder={`${t.truckWord} ${cur + 1}`}
                aria-label={t.truckName}
                onChange={(e) =>
                  update((s) => {
                    const list = fleetOf(s);
                    return { ...s, fleet: list.map((f, j) => (j === cur ? { ...f, name: e.target.value } : f)) };
                  })
                }
              />
              {removing ? (
                <>
                  <button type="button" className="btn sm danger" onClick={removeTruck}>
                    {fmt(t.removeTruckSure, { name: curName })}
                  </button>
                  <button type="button" className="link small" onClick={() => setRemoving(false)}>
                    {t.cancel}
                  </button>
                </>
              ) : (
                <button type="button" className="link small" onClick={() => (placed.length ? setRemoving(true) : removeTruck())}>
                  {t.removeTruck}
                </button>
              )}
            </div>
          )}
        </div>
        <div className="field">
          <label htmlFor="truckSize">{t.truck}</label>
          <div className="seg" role="radiogroup" id="truckSize">
            {TRUCKS.map((tr) => (
              <button
                key={tr.key}
                type="button"
                role="radio"
                aria-checked={truck.key === tr.key}
                className={truck.key === tr.key ? "on" : undefined}
                onClick={() => update((s) => ({ ...s, truck: tr }))}
              >
                {tr.key}&apos;
              </button>
            ))}
          </div>
        </div>
        <h2>{t.cases}</h2>
        <CaseSearch
          metric={metric}
          onAdd={(c) => update((s) => ({ ...s, types: [...s.types, { id: uid(), name: c.name, l: c.l, w: c.w, h: c.h, wt: c.wt, qty: 1, color: CASE_COLORS[s.types.length % CASE_COLORS.length] }] }))}
        />
        <CaseList
          t={t}
          cases={left}
          groups={state.groups ?? []}
          metric={metric}
          toShown={toShown}
          fromShown={fromShown}
          toShownWt={toShownWt}
          fromShownWt={fromShownWt}
          onChange={(id, patch) => update((s) => ({ ...s, types: s.types.map((x) => (x.id === id ? { ...x, ...patch } : x)) }))}
          onRemove={(id) => update((s) => ({ ...s, types: s.types.filter((x) => x.id !== id) }))}
          onDrag={(e, ty) => startDrag(e, { uid: null, type: ty.id, rot: false, tilt: 0, gx: ty.l / 2, gy: ty.w / 2 })}
          onLoad={loadOne}
        />
        {noRoom && (
          <p className="case-noroom small" role="alert">
            {fmt(t.noRoom, { name: noRoom })}
          </p>
        )}
        <div className="inv-actions">
          <button
            type="button"
            className="btn sm"
            onClick={() => update((s) => ({ ...s, types: [...s.types, { id: uid(), name: t.newCase, l: 48, w: 24, h: 30, qty: 1, color: CASE_COLORS[s.types.length % CASE_COLORS.length] }] }))}
          >
            {t.addCase}
          </button>
          <select
            value=""
            aria-label={t.preset}
            onChange={(e) => {
              const i = Number(e.target.value);
              const p = CASE_PRESETS[i];
              if (p) update((s) => ({ ...s, types: [...s.types, { ...p, name: t.presetNames[i] ?? p.name, id: uid(), qty: 1, color: CASE_COLORS[s.types.length % CASE_COLORS.length] }] }));
            }}
          >
            <option value="">{t.preset}</option>
            {CASE_PRESETS.map((p, i) => (
              <option key={p.name} value={i}>
                {t.presetNames[i] ?? p.name} · {len(p.l)} × {len(p.w)} × {len(p.h)}
              </option>
            ))}
          </select>
        </div>

        <details className="truck-more">
          <summary>{t.moreSettings}</summary>
          <div>
        <div className="truck-dims">
          {(["l", "w", "h"] as const).map((k) => (
            <label key={k} className="field">
              <span>{k === "l" ? t.length : k === "w" ? t.width : t.height}</span>
              <NumInput
                min={1}
                value={toShown(truck[k])}
                onChange={(e) => update((s) => ({ ...s, truck: { ...s.truck, key: "custom", [k]: fromShown(e.target.value) } }))}
              />
            </label>
          ))}
          <label className="field">
            <span>{t.units}</span>
            <select value={metric ? "cm" : "in"} onChange={(e) => update((s) => ({ ...s, metric: e.target.value === "cm" }))}>
              <option value="in">in</option>
              <option value="cm">cm</option>
            </select>
          </label>
          <label className="field truck-payload">
            <span>
              {t.payload} ({metric ? "kg" : "lb"})
            </span>
            <NumInput
              min={0}
              value={toShownWt(truck.payload)}
              onChange={(e) => update((s) => ({ ...s, truck: { ...s.truck, payload: fromShownWt(e.target.value) } }))}
            />
          </label>
        </div>
        <label className="pat-check">
          <input
            type="checkbox"
            checked={!!truck.bar}
            onChange={(e) => update((s) => ({ ...s, truck: { ...s.truck, bar: e.target.checked ? { clear: Math.round(s.truck.h * 0.85), from: 0, depth: 12 } : null } }))}
          />
          {t.lowBar}
        </label>
        {truck.bar && (
          <div className="truck-dims truck-bar">
            {(
              [
                ["clear", t.barClear],
                ["from", t.barFrom],
                ["depth", t.barDepth],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="field">
                <span>{label}</span>
                <NumInput
                  min={0}
                  value={toShown(truck.bar![k])}
                  onChange={(e) => update((s) => ({ ...s, truck: { ...s.truck, bar: { ...s.truck.bar!, [k]: k === "depth" || k === "clear" ? fromShown(e.target.value) : Math.max(0, Number(e.target.value) ? fromShown(e.target.value) : 0) } } }))}
                />
              </label>
            ))}
            <p className="muted small">{fmt(t.barLost, { v: metric ? `${(barLoss(truck) * 1.6387e-5).toFixed(2)} m³` : `${Math.round(barLoss(truck) / 1728)} ft³` })}</p>
          </div>
        )}
        <p className="muted small">
          {t.inside}: {len(truck.l)} × {len(truck.w)} × {len(truck.h)}
        </p>

        <div className="field">
          <span>{t.logo}</span>
          <div className="pat-logo">
            {/* eslint-disable-next-line @next/next/no-img-element -- an uploaded logo */}
            {state.logo && <img className="truck-logo-thumb" src={state.logo} alt="" />}
            <label className="btn sm">
              {state.logo ? t.logoChange : t.logoAdd}
              <input
                type="file"
                hidden
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) shrinkImage(f, 800).then((logo) => update((s) => ({ ...s, logo })), () => {});
                }}
              />
            </label>
            {state.logo && (
              <button type="button" className="link small" onClick={() => update((s) => ({ ...s, logo: null }))}>
                {t.logoRemove}
              </button>
            )}
          </div>
          <span className="muted small">{t.logoHint}</span>
        </div>

        <h2>{t.groups}</h2>
        <p className="muted small">{t.groupsHint}</p>
        {(state.groups ?? []).map((g) => (
          <div key={g.id} className="truck-group">
            <input
              type="color"
              className="swatch-pick"
              value={g.color}
              aria-label={t.changeColor}
              onChange={(e) =>
                update((s) => ({
                  ...s,
                  groups: (s.groups ?? []).map((x) => (x.id === g.id ? { ...x, color: e.target.value } : x)),
                  // every case in the department takes its color
                  types: s.types.map((x) => (x.group === g.id ? { ...x, color: e.target.value } : x)),
                }))
              }
            />
            <input value={g.name} maxLength={40} aria-label={t.groupName} onChange={(e) => update((s) => ({ ...s, groups: (s.groups ?? []).map((x) => (x.id === g.id ? { ...x, name: e.target.value } : x)) }))} />
            <button
              type="button"
              className="link small"
              onClick={() => update((s) => ({ ...s, groups: (s.groups ?? []).filter((x) => x.id !== g.id), types: s.types.map((x) => (x.group === g.id ? { ...x, group: null } : x)) }))}
            >
              {t.remove}
            </button>
          </div>
        ))}
        <div className="inv-actions">
          <select
            value=""
            aria-label={t.addGroup}
            onChange={(e) => {
              const i = Number(e.target.value);
              if (e.target.value === "") return;
              const name = i >= 0 ? t.groupNames[i] ?? GROUP_PRESETS[i].name : t.newGroup;
              const color = i >= 0 ? GROUP_PRESETS[i].color : CASE_COLORS[(state.groups?.length ?? 0) % CASE_COLORS.length];
              update((s) => ({ ...s, groups: [...(s.groups ?? []), { id: uid(), name, color }] }));
            }}
          >
            <option value="">{t.addGroup}</option>
            {GROUP_PRESETS.map((g, i) => (
              <option key={g.name} value={i} disabled={(state.groups ?? []).some((x) => x.name === (t.groupNames[i] ?? g.name))}>
                {t.groupNames[i] ?? g.name}
              </option>
            ))}
            <option value={-1}>{t.newGroup}</option>
          </select>
        </div>
          </div>
        </details>
      </aside>

      <section className="truck-main">
        <div className="truck-stats">
          <div>
            <strong className="num">{Math.round(st.floor * 100)}%</strong>
            {t.floorUsed}
          </div>
          <div>
            <strong className="num">{Math.round(st.volume * 100)}%</strong>
            {t.volUsed}
          </div>
          <div>
            <strong className="num">{len(st.depth)}</strong>
            {t.depth}
          </div>
          <div>
            <strong className="num">
              {fmtWeight(st.weight, metric)}
              {truck.payload ? <small> / {fmtWeight(truck.payload, metric)}</small> : null}
            </strong>
            {st.weight ? fmt(t.split, { f: Math.round(st.frontShare * 100), b: 100 - Math.round(st.frontShare * 100) }) : t.totalWeight}
          </div>
          {st.over > 0 && <div className="bad">{fmt(t.overPayload, { n: fmtWeight(st.over, metric) })}</div>}
          {st.tooTall > 0 && <div className="bad">{plural(st.tooTall, t.tooTall)}</div>}
          {loose.size > 0 && (
            <div className="bad">
              {plural(loose.size, t.loose)}{" "}
              <button type="button" className="btn sm" onClick={() => update((s) => s, true)}>
                {t.fixLoose}
              </button>
            </div>
          )}
          <ConfirmButton className="link small" disabled={!placed.length} ask={t.confirmClear} onConfirm={() => update((s) => ({ ...s, placed: [] }))}>
            {t.clear}
          </ConfirmButton>
        </div>

        {(state.groups?.length ?? 0) > 0 && placed.length > 0 && <GroupTable plan={state} t={t} metric={metric} />}

        {noRoom && (
          <p className="case-noroom small">
            {fmt(t.noRoom, { name: noRoom })}
          </p>
        )}
        {/* turn and tilt, always in sight: they act on the case clicked in the plan */}
        <div className="load-tools">
          <button type="button" className="btn sm" disabled={!steps.back} onClick={() => travel("back")} title={`${t.undo} (⌘Z / Ctrl+Z)`}>
            ↶ {t.undo}
          </button>
          <button type="button" className="btn sm" disabled={!steps.forward} onClick={() => travel("forward")} title={`${t.redo} (⇧⌘Z / Ctrl+Y)`}>
            ↷ {t.redo}
          </button>
          <button type="button" className="btn sm" disabled={middle === placed} onClick={() => update((s) => ({ ...s, placed: middle }))} title={t.centerHint}>
            ⇕ {t.center}
          </button>
        </div>
        <div className={sel.length ? "case-tools on" : "case-tools"}>
          <strong className="small">{selCase ? typeMap.get(selCase.type)?.name : sel.length ? plural(sel.length, t.nSelected) : t.pickCase}</strong>
          <button type="button" className="btn sm" disabled={!selCase} onClick={() => selCase && rotate(selCase.uid)} title={t.rotateHint}>
            ⟳ {t.rotate} 90°
          </button>
          <span className="case-tools-lbl small">{t.tilt}</span>
          <span className="seg seg3 tilt-seg" role="radiogroup" aria-label={t.tilt}>
            {([0, 90, 180] as const).map((deg) => (
              <button
                key={deg}
                type="button"
                role="radio"
                disabled={!selCase}
                aria-checked={!!selCase && (selCase.tilt ?? 0) === deg}
                className={selCase && (selCase.tilt ?? 0) === deg ? "on" : undefined}
                title={t.tilts[deg]}
                onClick={() => selCase && tilt(selCase.uid, deg)}
              >
                {deg}°
              </button>
            ))}
          </span>
          <button type="button" className="btn sm" disabled={!sel.length} onClick={() => unload(sel)}>
            {t.unload}
          </button>
        </div>

        <svg
          ref={svgRef}
          className={drag ? "truck-svg dragging" : "truck-svg"}
          viewBox={`0 ${-PAD} ${vbW} ${vbH + PAD * 2}`}
          onPointerDown={(e) => {
            if (!(e.target as Element).closest(".case")) startLasso(e);
          }}
        >
          {/* cab, floor and walls */}
          <rect className="cab" x={6} y={truck.w * 0.08} width={CAB - 10} height={truck.w * 0.84} rx={14} />
          <text className="lbl" x={CAB / 2} y={truck.w / 2} textAnchor="middle" dominantBaseline="middle" transform={`rotate(-90 ${CAB / 2} ${truck.w / 2})`}>
            {t.front}
          </text>
          <rect className="floor" x={CAB} y={0} width={truck.l} height={truck.w} />
          {truck.bar && (
            <g className="lowbar">
              <rect x={CAB + truck.l - truck.bar.from - truck.bar.depth} y={0} width={Math.max(1, truck.bar.depth)} height={truck.w} />
              <text x={CAB + truck.l - truck.bar.from - truck.bar.depth / 2} y={truck.w / 2} textAnchor="middle" dominantBaseline="middle" transform={`rotate(-90 ${CAB + truck.l - truck.bar.from - truck.bar.depth / 2} ${truck.w / 2})`}>
                {t.lowBarShort} {len(truck.bar.clear)}
              </text>
            </g>
          )}
          {Array.from({ length: Math.floor(truck.l / 12) }, (_, i) => (
            <line key={i} className={(i + 1) % 4 ? "ft" : "ft four"} x1={CAB + (i + 1) * 12} x2={CAB + (i + 1) * 12} y1={0} y2={truck.w} />
          ))}
          <text className="lbl" x={CAB + truck.l / 2} y={-4} textAnchor="middle">
            {t.passengerSide}
          </text>
          <text className="lbl" x={CAB + truck.l / 2} y={truck.w + 9} textAnchor="middle">
            {t.driverSide}
          </text>
          <text className="lbl" x={CAB + truck.l + 6} y={truck.w / 2} dominantBaseline="middle" transform={`rotate(90 ${CAB + truck.l + 6} ${truck.w / 2})`} textAnchor="middle">
            {t.doors}
          </text>

          {sorted.map((p) => {
            const ty = typeMap.get(p.type)!;
            const f = footprint(p, ty);
            const tall = tooHigh(f, p.z, truck) || (!drag && loose.has(p.uid));
            const level = p.z > 0;
            // the label goes on the top case of a stack only
            const covered = shown.some((o) => {
              if (o.uid === p.uid || o.z <= p.z) return false;
              const g = footprint(o, typeMap.get(o.type)!);
              return g.x < f.x + f.l && f.x < g.x + g.l && g.y < f.y + f.w && f.y < g.y + g.w;
            });
            const height = shown.filter((o) => {
              const g = footprint(o, typeMap.get(o.type)!);
              return g.x < f.x + f.l && f.x < g.x + g.l && g.y < f.y + f.w && f.y < g.y + g.w;
            }).length;
            // a long name is cut to what fits on the case, after its number
            const size = Math.min(9, f.w / 2.6, f.l / 6);
            const room = Math.max(0, Math.floor((f.l - 4) / (size * 0.58)) - (level ? 8 : 3));
            const short = ty.name.length > room ? (room > 3 ? `${ty.name.slice(0, room - 1).trim()}…` : "") : ty.name;
            return (
              <g
                key={p.uid}
                className={`case${sel.includes(p.uid) ? " sel" : ""}${tall ? " tall" : ""}${level ? " up" : ""}`}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  // Shift or ⌘ adds a case to the selection, or takes it out
                  if (e.shiftKey || e.metaKey || e.ctrlKey) {
                    e.preventDefault();
                    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                    return setSel(sel.includes(p.uid) ? sel.filter((id) => id !== p.uid) : [...sel, p.uid]);
                  }
                  const at = toTruck(e);
                  startDrag(e, { uid: p.uid, group: sel.length > 1 && sel.includes(p.uid) ? sel : undefined, type: p.type, rot: p.rot, tilt: p.tilt ?? 0, gx: at ? at.x - p.x : f.l / 2, gy: at ? at.y - p.y : f.w / 2 });
                }}
                onDoubleClick={() => rotate(p.uid)}
              >
                <rect x={CAB + f.x} y={f.y} width={f.l} height={f.w} fill={ty.color} />
                {!covered && f.l > 14 && f.w > 8 && (
                  <text x={CAB + f.x + f.l / 2} y={f.y + f.w / 2} textAnchor="middle" dominantBaseline="middle" style={{ fontSize: size }}>
                    #{nums.get(p.uid)} {level ? `▲${height > 1 ? ` ×${height}` : ""} ${short}` : short}
                  </text>
                )}
              </g>
            );
          })}

          {ghosts.map((g, i) => (
            <g key={i} className={g.tall ? "ghost tall" : "ghost"}>
              <rect x={CAB + g.x} y={g.y} width={g.l} height={g.w} fill={g.ty.color} />
              {g.z > 0 && ghosts.length === 1 && (
                <text x={CAB + g.x + g.l / 2} y={g.y + g.w / 2} textAnchor="middle" dominantBaseline="middle" style={{ fontSize: Math.min(9, g.w / 2.6) }}>
                  {fmt(t.stackOn, { h: len(g.z) })}
                </text>
              )}
            </g>
          ))}
          {lasso && <rect className="lasso" x={CAB + Math.min(lasso.x0, lasso.x1)} y={Math.min(lasso.y0, lasso.y1)} width={Math.abs(lasso.x1 - lasso.x0)} height={Math.abs(lasso.y1 - lasso.y0)} />}
        </svg>

        <p className="muted small truck-help">{t.help}</p>

        <div className="truck-print-bar">
          <label className="truck-numbering">
            {t.numbering}
            <select value={fromDoors ? "doors" : "front"} onChange={(e) => update((s) => ({ ...s, fromDoors: e.target.value === "doors" }))}>
              <option value="doors">{t.numberDoors}</option>
              <option value="front">{t.numberFront}</option>
            </select>
          </label>
          <button type="button" className="btn primary" disabled={!placed.length} onClick={() => print("plan")}>
            🖨 {t.printPlan}
          </button>
          <button type="button" className="btn" disabled={!placed.length} onClick={() => print("labels")}>
            🏷 {t.printLabels}
          </button>
          {!placed.length && <span className="muted small">{t.nothingToPrint}</span>}
        </div>
        {askAccount && !signedIn && <AccountNeeded />}

        <h2 className="truck-3d-title">{t.view3d}</h2>
        <Truck3D truck={truck} boxes={boxes3d} hint={t.orbit} reset={t.resetView} shotRef={shotRef} />
        {/* the case in hand, until it is over the truck and the plan draws it in place */}
        {drag && !drag.over && drag.px > 0 && ghosts[0] && (
          <div className="case-hand" style={{ left: drag.px, top: drag.py, borderColor: ghosts[0].ty.color }}>
            <span className="swatch" style={{ background: ghosts[0].ty.color }} />
            {drag.group ? plural(drag.group.length, t.nCases) : ghosts[0].ty.name}
          </div>
        )}
        {printing && (
          <TruckPrint mode={printing.mode} label={fleet.length > 1 ? curName : undefined} truck={truck} placed={placed} types={typeMap} metric={metric} fromDoors={fromDoors} shot={printing.shot} logo={state.logo ?? null} groups={state.groups ?? []} />
        )}
      </section>
    </div>
  );
}

