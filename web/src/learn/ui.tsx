import { useEffect, useMemo, useState } from "react";
import { BADGES, LEVELS, levelFor } from "../../../shared/learn/progress";
import type { StudentView } from "../../../shared/learn/api";

/** A burst of confetti over the page; gone after a couple of seconds. */
export function Confetti({ burst }: { burst: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (!burst) return;
    setShown(burst);
    const t = setTimeout(() => setShown(0), 2600);
    return () => clearTimeout(t);
  }, [burst]);
  const pieces = useMemo(
    () =>
      Array.from({ length: 70 }, (_, i) => ({
        left: Math.random() * 100,
        delay: Math.random() * 0.5,
        dur: 1.6 + Math.random() * 1.1,
        color: ["#a4373a", "#f2b632", "#2e9e5b", "#3b82c4", "#e86fa8", "#8a5cd1"][i % 6],
        rot: Math.random() * 360,
        w: 6 + Math.random() * 6,
      })),
    [shown], // eslint-disable-line react-hooks/exhaustive-deps
  );
  if (!shown) return null;
  return (
    <div className="lx-confetti" aria-hidden="true">
      {pieces.map((p, i) => (
        <i key={i} style={{ left: `${p.left}%`, animationDelay: `${p.delay}s`, animationDuration: `${p.dur}s`, background: p.color, transform: `rotate(${p.rot}deg)`, width: p.w, height: p.w * 0.45 }} />
      ))}
    </div>
  );
}

export function XpBar({ xp, compact }: { xp: number; compact?: boolean }) {
  const lv = levelFor(xp);
  return (
    <div className={`lx-xp ${compact ? "compact" : ""}`} title={lv.next ? `${lv.toNext} XP to ${lv.next.title}` : "Top level!"}>
      <div className="lx-xp-badge" aria-hidden="true">{lv.emoji}</div>
      <div className="lx-xp-body">
        <div className="lx-xp-line">
          <strong>
            Level {lv.index}: {lv.title}
          </strong>
          <span>{xp} XP</span>
        </div>
        <div className="lx-xp-track" role="progressbar" aria-valuenow={Math.round(lv.progress * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Progress to the next level">
          <div className="lx-xp-fill" style={{ width: `${Math.round(lv.progress * 100)}%` }} />
        </div>
        {!compact && <div className="lx-xp-next">{lv.next ? `${lv.toNext} XP to ${lv.next.emoji} ${lv.next.title}` : "You've reached the top level. Access Ace!"}</div>}
      </div>
    </div>
  );
}

export function BadgeShelf({ earned, all = true }: { earned: string[]; all?: boolean }) {
  const list = all ? BADGES : BADGES.filter((b) => earned.includes(b.id));
  return (
    <div className="lx-badges">
      {list.map((b) => {
        const has = earned.includes(b.id);
        return (
          <div key={b.id} className={`lx-badge ${has ? "earned" : ""}`} title={`${b.title}: ${b.description}${has ? "" : " (not earned yet)"}`}>
            <span className="lx-badge-emoji">{has ? b.emoji : "🔒"}</span>
            <span className="lx-badge-name">{b.title}</span>
          </div>
        );
      })}
    </div>
  );
}

export function badgeById(id: string) {
  return BADGES.find((b) => b.id === id);
}

/** Toasts for XP, new badges and level-ups, shown when a step or quiz changes the student's view. */
export function useRewards() {
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: "xp" | "badge" | "level" }[]>([]);
  const [burst, setBurst] = useState(0);
  const push = (text: string, kind: "xp" | "badge" | "level") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "xp" ? 2200 : 4200);
  };
  /** Compares the view before and after, and celebrates what changed. */
  const celebrate = (before: StudentView | null, after: StudentView, big = false) => {
    if (!before) return;
    const gained = after.xp - before.xp;
    if (gained > 0) push(`+${gained} XP`, "xp");
    for (const b of after.badges.filter((x) => !before.badges.includes(x))) {
      const badge = badgeById(b);
      if (badge) push(`${badge.emoji} Badge earned: ${badge.title}!`, "badge");
    }
    const lb = levelFor(before.xp).index;
    const la = levelFor(after.xp);
    if (la.index > lb) push(`${la.emoji} Level up! You're now a ${la.title}`, "level");
    if (big || la.index > lb || after.badges.length > before.badges.length) setBurst((n) => n + 1);
  };
  const ui = (
    <>
      <Confetti burst={burst} />
      <div className="lx-toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`lx-toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </>
  );
  return { celebrate, ui, confetti: () => setBurst((n) => n + 1) };
}

export const LEVEL_COUNT = LEVELS.length;

export const FEELINGS = [
  { v: 1, emoji: "😣", label: "Lost" },
  { v: 2, emoji: "😕", label: "Unsure" },
  { v: 3, emoji: "🙂", label: "Got it" },
  { v: 4, emoji: "🤩", label: "Easy!" },
];

export function Ring({ pct, size = 64, label }: { pct: number; size?: number; label?: string }) {
  const r = size / 2 - 5;
  const c = 2 * Math.PI * r;
  const color = pct >= 80 ? "#2e9e5b" : pct >= 60 ? "#e0a020" : "#c42b1c";
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="lx-ring" role="img" aria-label={label ?? `${pct}%`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#eee" strokeWidth="6" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="6" strokeDasharray={`${(pct / 100) * c} ${c}`} strokeLinecap="round" transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="54%" dominantBaseline="middle" textAnchor="middle" fontSize={size / 4} fontWeight="600" fill="#262626">
        {pct}%
      </text>
    </svg>
  );
}
