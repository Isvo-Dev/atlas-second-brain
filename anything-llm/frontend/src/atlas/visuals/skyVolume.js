import { Matrix4, Vector3 } from "three";

// Hierarchical, overlapping parcels of gas. Project in graph space so the
// viewer can pass through each bank without a second WebGL context.
export function makeClouds(random, deep) {
  const colors = deep
    ? ["#6457de", "#386ab4", "#c17a92"]
    : ["#176c83", "#4e49ad", "#ce8845"];
  const sprites = colors.map((color) => {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const ctx = c.getContext("2d");
    const falloff = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    falloff.addColorStop(0, color);
    falloff.addColorStop(0.4, color + "77");
    falloff.addColorStop(1, color + "00");
    ctx.fillStyle = falloff;
    ctx.fillRect(0, 0, 128, 128);
    return c;
  });
  const gas = [];
  function branch(x, y, z, r, level, tone) {
    gas.push({
      x,
      y,
      z,
      r,
      tone,
      phase: random() * 6.28,
      alpha: (level === 0 ? 0.077 : 0.042) * (deep ? 1 : 0.86),
    });
    if (!level) return;
    for (let j = 0; j < 4; j++) {
      const d = r * (random() - 0.5);
      branch(
        x + d * 1.6,
        y + 0.43 * d + r * (random() - 0.5) * 0.84,
        z + r * (random() - 0.5) * 1.3,
        r * 0.48,
        level - 1,
        random() < 0.86 ? tone : Math.floor(random() * 3)
      );
    }
  }
  for (const [x, y, z, r, tone] of [
    [-146, -66, 18, 114, 0],
    [138, 76, -53, 110, 1],
    [72, 53, 92, 68, 2],
    [-78, 55, -115, 96, 1],
    [166, -62, 110, 80, 0],
  ])
    branch(x, y, z, r, 3, tone);
  const m = new Matrix4(),
    p = new Vector3();
  return (g, camera, t) => {
    if (!camera) return;
    m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const f = 380 * camera.projectionMatrix.elements[5];
    g.save();
    g.globalCompositeOperation = "lighter";
    for (const a of gas) {
      const u = t * 0.13 + a.phase;
      p.set(
        a.x + a.r * 0.16 * Math.cos(u),
        a.y + a.r * 0.13 * Math.sin(u),
        a.z
      );
      const depth = camera.position.distanceTo(p);
      p.applyMatrix4(m);
      if (p.z > 1 || p.z < -1 || depth < 1) continue;
      const r = Math.min(860, (f * a.r) / depth),
        x = 640 * (1 + p.x),
        y = 380 * (1 - p.y);
      if (x < -r || x > 1280 + r || y < -r || y > 760 + r) continue;
      g.globalAlpha =
        a.alpha * Math.min(1, depth / (a.r * 2)) * (0.86 + 0.14 * Math.sin(u));
      g.drawImage(sprites[a.tone], x - r, y - r, r * 2, r * 2);
    }
    g.restore();
  };
}

// Project only the strongest visible hubs. Distort background light alone,
// keeping hit targets, edges and artifact positions exact.
export function projectHubs(nodes, camera) {
  if (!camera) return [];
  const hubs = [];
  for (const node of nodes) {
    if (!Number.isFinite(node.x)) continue;
    const p = new Vector3(node.x, node.y, node.z).project(camera);
    if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || Math.abs(p.z) > 1) continue;
    hubs.push({
      x: 640 * (1 + p.x),
      y: 380 * (1 - p.y),
      radius: Math.min(96, 38 + node.degree * 2),
    });
  }
  return hubs;
}
export function meteor(g, t, deep, sprite) {
  const interval = deep ? 21 : 15;
  const index = Math.floor((t + interval - 4) / interval);
  const u = ((t + interval - 4) % interval) / 1.15;
  if (u > 1) return;
  const x = 185 + ((index * 421 + 618) % 950) - u * 258,
    y = 22 + ((index * 83) % 203) + u * 110;
  g.save();
  g.globalAlpha = Math.sin(Math.PI * u) * 0.88;
  g.translate(x, y);
  g.rotate(-0.403);
  const gradient = g.createLinearGradient(0, 0, 133, 0);
  gradient.addColorStop(0, "#ffffff");
  gradient.addColorStop(0.21, deep ? "#aacfffad" : "#ffd197ad");
  gradient.addColorStop(1, "#ffffff00");
  g.fillStyle = gradient;
  g.beginPath();
  g.moveTo(0, -1);
  g.lineTo(133, 0);
  g.lineTo(0, 1);
  g.fill();
  g.drawImage(sprite, -14, -14, 28, 28);
  g.restore();
}
