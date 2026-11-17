import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BotRole, WelcomeLanguage } from "./welcome-copy";
import { COPY, ROLES } from "./welcome-copy";

/** The strap runs this far above the stage, so the badge swings from a point off the top edge. */
const STRAP_ABOVE = 240;
const MAX_ANGLE = 34;
/** A loose pendulum: about one swing a second, settling in three or four. */
const STIFFNESS = 40;
const DAMPING = 2.8;
const TAP_SLOP = 6;

function reducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    return true;
  }
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function clampAngle(angle: number): number {
  return Math.max(-MAX_ANGLE, Math.min(MAX_ANGLE, angle));
}

/** Degrees of rotation that point the strap from its anchor towards (x, y). */
function angleTowards(anchorX: number, anchorY: number, x: number, y: number): number {
  return (-Math.atan2(x - anchorX, y - anchorY) * 180) / Math.PI;
}

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Bars drawn from the staff number, so each badge has its own code. */
function barcodeBars(code: string): { x: number; width: number }[] {
  const bars: { x: number; width: number }[] = [];
  let x = 0;
  for (const char of `*${code}*`) {
    const value = char.charCodeAt(0);
    for (let bit = 0; bit < 5; bit++) {
      const width = (value >> bit) & 1 ? 3 : 1.4;
      if (bit % 2 === 0) bars.push({ x, width });
      x += width + 1.6;
    }
  }
  return bars.map((bar) => ({ x: (bar.x / x) * 100, width: (bar.width / x) * 100 }));
}

function BotFace() {
  return (
    <svg viewBox="0 0 120 120" aria-hidden="true" className="rk-face">
      <circle cx="60" cy="60" r="46" />
      <rect x="40" y="44" width="13" height="30" rx="6.5" />
      <rect x="67" y="44" width="13" height="30" rx="6.5" />
    </svg>
  );
}

function BadgeCard({ role, language }: { role: BotRole; language: WelcomeLanguage }) {
  const other: WelcomeLanguage = language === "zh" ? "en" : "zh";
  return (
    <div className="rk-card" data-tone={role.tone}>
      <div className="rk-card-band">
        <span>{COPY.brand.zh}</span>
        <span>BOT</span>
      </div>
      <div className="rk-card-photo">
        <BotFace />
      </div>
      <div className="rk-card-name">
        <strong>{role.name[language]}</strong>
        <span>{role.name[other]}</span>
      </div>
      <div className="rk-card-title">
        {role.title.zh} · {role.title.en}
      </div>
      <dl className="rk-card-fields">
        <div>
          <dt>{COPY.fields.number[language]}</dt>
          <dd>{role.number}</dd>
        </div>
        <div>
          <dt>{COPY.fields.department[language]}</dt>
          <dd>{role.department[language]}</dd>
        </div>
        <div>
          <dt>{COPY.fields.desk[language]}</dt>
          <dd>{COPY.desk[language]}</dd>
        </div>
        <div>
          <dt>{COPY.fields.joined[language]}</dt>
          <dd>{today()}</dd>
        </div>
      </dl>
      <svg
        className="rk-card-code"
        viewBox="0 0 100 18"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {barcodeBars(role.number).map((bar) => (
          <rect key={bar.x} x={bar.x} width={bar.width} y="0" height="18" />
        ))}
      </svg>
      <div className="rk-card-stripe" />
    </div>
  );
}

type Drag = {
  pointerId: number;
  anchorX: number;
  anchorY: number;
  grabAngle: number;
  startAngle: number;
  startX: number;
  startY: number;
  moved: boolean;
  lastAngle: number;
  lastTime: number;
};

/**
 * A staff badge hanging on a lanyard from above the page. It drops in, swings like a pendulum,
 * can be tugged with the pointer, and turns over to show the next role when tapped.
 */
export function BadgeStage({ language }: { language: WelcomeLanguage }) {
  const [index, setIndex] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const rigRef = useRef<HTMLDivElement>(null);
  const turnRef = useRef<HTMLDivElement>(null);
  const motion = useRef({ angle: 9, velocity: 0, frame: 0, last: 0 });
  const drag = useRef<Drag | null>(null);
  const returning = useRef(false);
  const turning = useRef(false);

  const paint = useCallback(() => {
    const rig = rigRef.current;
    if (!rig) return;
    const angle = motion.current.angle.toFixed(2);
    rig.style.setProperty("--rk-swing", `${angle}deg`);
    rig.style.setProperty("--rk-tilt", angle);
  }, []);

  const step = useCallback(
    (time: number) => {
      const state = motion.current;
      const dt = state.last ? Math.min((time - state.last) / 1000, 1 / 30) : 1 / 60;
      state.last = time;
      if (!drag.current) {
        const acceleration = -STIFFNESS * state.angle - DAMPING * state.velocity;
        state.velocity += acceleration * dt;
        state.angle = clampAngle(state.angle + state.velocity * dt);
      }
      paint();
      const settled = Math.abs(state.angle) < 0.05 && Math.abs(state.velocity) < 0.05;
      if (settled && !drag.current) {
        state.angle = 0;
        state.velocity = 0;
        state.frame = 0;
        state.last = 0;
        paint();
        return;
      }
      state.frame = requestAnimationFrame(step);
    },
    [paint],
  );

  const run = useCallback(() => {
    if (reducedMotion()) {
      motion.current.angle = 0;
      motion.current.velocity = 0;
      paint();
      return;
    }
    if (!motion.current.frame) motion.current.frame = requestAnimationFrame(step);
  }, [paint, step]);

  useEffect(() => {
    run();
    const state = motion.current;
    return () => {
      if (state.frame) cancelAnimationFrame(state.frame);
      state.frame = 0;
    };
  }, [run]);

  const next = useCallback(() => {
    if (turning.current) return;
    const card = turnRef.current;
    const advance = () => setIndex((current) => (current + 1) % ROLES.length);
    motion.current.velocity += 70;
    run();
    if (!card || typeof card.animate !== "function" || reducedMotion()) {
      advance();
      return;
    }
    turning.current = true;
    card
      .animate([{ transform: "rotateY(0deg)" }, { transform: "rotateY(90deg)" }], {
        duration: 170,
        easing: "cubic-bezier(0.5, 0, 0.75, 0)",
      })
      .finished.then(() => {
        returning.current = true;
        advance();
      })
      .catch(() => {
        turning.current = false;
      });
  }, [run]);

  // The far half of the turn plays once the next role has rendered on the card.
  useLayoutEffect(() => {
    const card = turnRef.current;
    if (!returning.current || !card) return;
    returning.current = false;
    card
      .animate([{ transform: "rotateY(-90deg)" }, { transform: "rotateY(0deg)" }], {
        duration: 320,
        easing: "cubic-bezier(0.16, 1, 0.3, 1)",
      })
      .finished.finally(() => {
        turning.current = false;
      });
  }, [index]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (!stage || event.button !== 0) return;
    const rect = stage.getBoundingClientRect();
    const anchorX = rect.left + rect.width / 2;
    const anchorY = rect.top - STRAP_ABOVE;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      anchorX,
      anchorY,
      grabAngle: angleTowards(anchorX, anchorY, event.clientX, event.clientY),
      startAngle: motion.current.angle,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      lastAngle: motion.current.angle,
      lastTime: performance.now(),
    };
    motion.current.velocity = 0;
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) > TAP_SLOP) {
      current.moved = true;
    }
    if (!current.moved || reducedMotion()) return;
    const pointing = angleTowards(current.anchorX, current.anchorY, event.clientX, event.clientY);
    const angle = clampAngle(current.startAngle + (pointing - current.grabAngle) * 2.2);
    const now = performance.now();
    const elapsed = Math.max((now - current.lastTime) / 1000, 1 / 120);
    motion.current.velocity = (angle - current.lastAngle) / elapsed;
    current.lastAngle = angle;
    current.lastTime = now;
    motion.current.angle = angle;
    paint();
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (!current.moved) {
      next();
      return;
    }
    motion.current.velocity = Math.max(-400, Math.min(400, motion.current.velocity));
    motion.current.last = 0;
    if (!motion.current.frame) run();
  };

  const role = ROLES[index] ?? ROLES[0];
  if (!role) return null;
  return (
    <div
      className="rk-stage"
      ref={stageRef}
      style={{ "--rk-strap-above": `${STRAP_ABOVE}px` } as CSSProperties}
    >
      <div className="rk-drop">
        <div className="rk-rig" ref={rigRef}>
          <div className="rk-strap" aria-hidden="true">
            <span>{"RAKAZO × 无影 · ".repeat(8)}</span>
          </div>
          <div className="rk-clip" aria-hidden="true" />
          <div
            className="rk-holder"
            role="img"
            aria-label={`${COPY.badgeLabel[language]}: ${role.name[language]}, ${role.title[language]}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => {
              drag.current = null;
              run();
            }}
          >
            <div className="rk-turn" ref={turnRef}>
              <BadgeCard role={role} language={language} />
            </div>
          </div>
        </div>
      </div>
      <div className="rk-stage-controls">
        <button type="button" className="rk-next" onClick={next}>
          {COPY.nextRole[language]}{" "}
          <span className="rk-next-count">
            {index + 1} / {ROLES.length}
          </span>
        </button>
        <span className="rk-stage-hint">{COPY.badgeHint[language]}</span>
      </div>
    </div>
  );
}
