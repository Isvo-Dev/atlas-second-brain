import { makeClouds, projectHubs, meteor } from "./skyVolume";
import React, { useEffect, useRef, useState } from "react";

// Separate from graph rendering: distant light can drift while the force
// simulation sleeps. The foreground stars respond to the actual camera.
function glow(radius, color) {
  const c = document.createElement("canvas");
  c.width = c.height = radius * 2;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(
    radius,
    radius,
    0,
    radius,
    radius,
    radius
  );
  grad.addColorStop(0, "#fff");
  grad.addColorStop(0.09, color);
  grad.addColorStop(0.32, color + "42");
  grad.addColorStop(1, color + "00");
  g.fillStyle = grad;
  g.fillRect(0, 0, c.width, c.height);
  return c;
}
function aurora(g, t) {
  g.save();
  g.globalCompositeOperation = "lighter";
  // Curved luminous filaments form a folded curtain along the upper rim.
  for (let i = 0; i < 52; i++) {
    const k = i / 52;
    g.beginPath();
    for (let x = 0; x <= 1290; x += 10) {
      const u = x * 0.006 + t * 0.23 + k * 0.84;
      const y =
        22 +
        110 * k +
        52 * Math.sin(u) +
        24 * Math.cos(1.7 * u - t * 0.48) +
        21 * Math.sin(x * 0.018 + t * 0.35 + k);
      g.lineTo(x, y);
    }
    g.lineWidth = 1 + 3 * k;
    g.strokeStyle =
      i % 8 === 0 ? "#88ffe412" : i < 33 ? "#40cba009" : "#9895ff09";
    g.stroke();
  }
  g.restore();
}
let goldSprite;
function gold() {
  return goldSprite ?? (goldSprite = glow(24, "#ffca73"));
}

export default function MapSky({ theme, graph, reduced, enabled, nodes }) {
  const ref = useRef(null);
  const elapsed = useRef(0);
  const [paused, setPaused] = useState(false);
  const deep = theme === "deep";
  const active = enabled && !reduced && !paused && theme !== "drafting";
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    if (!deep) c.parentElement.style.removeProperty("--sky-shift");
    if (!active) return;
    const g = c.getContext("2d");
    if (!g) return;
    const parent = c.parentElement;
    let seed = 3819;
    const random = () =>
      (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const sprites = [gold(), glow(24, "#a4ceff"), glow(24, "#f7f5ff")];
    const points = Array.from({ length: deep ? 1680 : 426 }, () => ({
      x: random() * 1500,
      y: random() * 940,
      z: random() ** 2,
      r: random() ** 6,
      phase: random() * 6.283,
      color: deep ? (random() < 0.16 ? 0 : random() < 0.52 ? 1 : 2) : 0,
    }));
    const clouds = makeClouds(random, deep);
    const strongest = nodes
      .filter((n) => n.degree >= 4)
      .sort((a, b) => b.degree - a.degree)
      .slice(0, 5);
    let frame,
      prior = 0,
      time = elapsed.current,
      visible = true;
    function draw(now) {
      if (!visible || document.hidden) return;
      frame = requestAnimationFrame(draw);
      if (now - prior < 48) return;
      time += Math.min(0.1, (now - prior) / 1000);
      prior = now;
      const camera = graph.current?.camera?.();
      const e = camera?.matrixWorld.elements;
      const yaw = e?.[8] || 0,
        pitch = e?.[9] || 0;
      elapsed.current = time;
      const t = time;
      const px = deep ? Math.sin(t * 0.102) * 18 - yaw * 24 : 0;
      const py = deep ? Math.cos(t * 0.092) * 10 + pitch * 17 : 0;
      parent.style.setProperty(
        "--sky-shift",
        deep
          ? "translate3d(" +
              px +
              "px," +
              py +
              "px,0) scale(" +
              (1.11 + 0.018 * Math.sin(0.124 * t)) +
              ")"
          : "none"
      );
      g.clearRect(0, 0, 1280, 760);
      clouds(g, camera, t);
      const hubs = projectHubs(strongest, camera);
      if (!deep) aurora(g, t);
      g.globalCompositeOperation = "lighter";
      for (const p of points) {
        const speed = 0.18 + 0.82 * p.z;
        let x =
          ((p.x +
            1500 +
            speed *
              (deep
                ? 12 * Math.sin(t * 0.15 + p.phase) - yaw * 128
                : 24 * Math.sin(t * 0.3 + p.phase) - yaw * 60) +
            px) %
            1500) -
          110;
        let y =
          ((((p.y +
            9400 +
            speed *
              (deep
                ? 13 * Math.cos(t * 0.14 + p.phase) + pitch * 110
                : -t * 13 + pitch * 54) +
            py) %
            940) +
            940) %
            940) -
          90;
        if (x < -18 || x > 1298 || y < -18 || y > 778) continue;
        for (const h of hubs) {
          const dx = x - h.x,
            dy = y - h.y;
          const q = (dx * dx + dy * dy) / (h.radius * h.radius);
          if (q >= 1) continue;
          const bend = 0.42 * (1 - q) ** 2;
          x += dx * bend;
          y += dy * bend;
        }
        const pulse = 0.5 + 0.5 * Math.sin(t * (0.4 + p.z * 0.8) + p.phase);
        g.globalAlpha = deep ? 0.36 + 0.32 * pulse : 0.2 + 0.68 * pulse;
        const size = deep ? 1.2 + speed * p.r * 12 : 2 + speed * p.r * 18;
        if (size < 3) {
          g.fillStyle = deep ? "#c3d6ff" : "#ffdc94";
          g.fillRect(x, y, size * 0.48, size * 0.48);
        } else
          g.drawImage(sprites[p.color], x - size / 2, y - size / 2, size, size);
      }
      g.globalAlpha = 1;
      meteor(g, t, deep, sprites[deep ? 1 : 0]);
      g.globalCompositeOperation = "source-over";
    }
    function resume() {
      cancelAnimationFrame(frame);
      prior = performance.now();
      frame = requestAnimationFrame(draw);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      resume();
    });
    observer.observe(c);
    document.addEventListener("visibilitychange", resume);
    resume();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [active, deep, graph, nodes]);
  if (theme === "drafting" || reduced) return null;
  return (
    <>
      <canvas
        key={theme}
        ref={ref}
        aria-hidden="true"
        className="av-sky"
        width="1280"
        height="760"
      />
      <button
        type="button"
        className="av-sky-toggle av-btn"
        onClick={() => setPaused((v) => !v)}
        aria-pressed={paused}
      >
        {paused ? "Resume sky" : "Pause sky"}
      </button>
    </>
  );
}
