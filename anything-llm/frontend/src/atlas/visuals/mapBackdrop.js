/** Ink has no scenery. Its map uses the plain drawing-board style. */
export const mapStyle = (appearance) =>
  appearance === "ink" ? "drafting" : appearance;

// Deterministic scenery shared by the shell and the map. Render once per selection.
const previews = new Map();
export function appearancePreview(theme) {
  if (!["observatory", "deep", "drafting"].includes(theme)) return undefined;
  if (!previews.has(theme)) previews.set(theme, paintBackdrop(theme, true));
  return previews.get(theme);
}
export function paintBackdrop(theme, miniature = false) {
  if (theme === "ink") return "none";
  const canvas = document.createElement("canvas");
  const w = 1680,
    h = 990;
  canvas.width = miniature ? 840 : w;
  canvas.height = miniature ? 495 : h;
  const g = canvas.getContext("2d");
  if (!g) return "none";
  if (miniature) {
    g.scale(canvas.width / w, canvas.height / h);
    g.fillStyle = theme === "drafting" ? "#e6edf2" : "#070e26";
    g.fillRect(0, 0, w, h);
  }
  let seed = 127;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const ellipse = (x, y, a, b, r, c) => {
    g.fillStyle = c;
    g.beginPath();
    g.ellipse(x, y, a, b, r, 0, Math.PI * 2);
    g.fill();
  };
  const light = (x, y, r, c) => {
    let grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, c);
    grad.addColorStop(1, c.slice(0, 7) + "00");
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  };
  if (theme === "deep") deepField(g, w, h, rand, light, miniature);
  else if (theme === "drafting") {
    // A broad light source across a matte technical drawing surface.
    const wash = g.createLinearGradient(0, 0, w, h);
    ["#65809924", "#ffffff14", "#ffffff05", "#67859d22"].forEach((c, i) =>
      wash.addColorStop(i / 3, c)
    );
    g.fillStyle = wash;
    g.fillRect(0, 0, w, h);
    for (let x = 112; x < w - 60; x += 104)
      for (let y = 105; y < h - 60; y += 104) {
        g.fillStyle = "#69889f61";
        g.fillRect(x - 4, y, 9, 1);
        g.fillRect(x, y - 4, 1, 9);
      }
    // Parametric section lines at opposite margins, clear of the drawing area.
    for (let side = 0; side < 2; side++) {
      g.save();
      if (side) {
        g.translate(w, h);
        g.rotate(Math.PI);
      }
      for (let j = 0; j < 39; j++) {
        g.beginPath();
        g.moveTo(-25, 455 - j * 6);
        g.bezierCurveTo(
          150 + j * 1.6,
          315 - j * 8,
          256 - j * 2,
          36 + j * 0.8,
          468 - j * 7,
          95 - j * 4
        );
        g.bezierCurveTo(
          676 - j * 8,
          152 - j * 6,
          714 - j * 6,
          78 - j * 4,
          904 - j * 5,
          -43
        );
        g.strokeStyle = j % 6 ? "#527b9917" : "#527b9936";
        g.stroke();
      }
      g.restore();
    }
    g.strokeStyle = "#8397a963";
    g.lineWidth = 1;
    for (let i = 0; i < 2; i++) {
      g.save();
      g.translate(i ? w - 60 : 60, i ? 60 : h - 60);
      for (let j = 0; j < 4; j++) {
        g.beginPath();
        g.arc(0, 0, [78, 110, 117, 252][j], 0, Math.PI * 2);
        g.stroke();
      }
      for (let j = 0; j < 180; j++) {
        g.rotate(Math.PI / 90);
        g.beginPath();
        g.moveTo(117, 0);
        g.lineTo(j % 5 ? 123 : 134, 0);
        g.stroke();
      }
      g.restore();
    }
    g.strokeRect(26, 26, w - 52, h - 52);
    g.font = "12px Consolas, monospace";
    g.fillStyle = "#62849abc";
    g.textAlign = "center";
    for (let i = 1; i <= 12; i++) {
      const x = (w * i) / 13;
      g.fillText(String(i).padStart(2, "0"), x, 16);
      g.fillText(String(i).padStart(2, "0"), x, h - 7);
    }
    for (let i = 1; i <= 7; i++) {
      g.fillText(String.fromCharCode(64 + i), 13, (h * i) / 8);
      g.fillText(String.fromCharCode(64 + i), w - 13, (h * i) / 8);
    }
    for (let j = 36; j < w - 26; j += 8) {
      g.fillStyle = "#8296ad80";
      g.fillRect(j, 26, 1, j % 40 === 36 ? 14 : 6);
      g.fillRect(j, h - 26, 1, j % 40 === 36 ? -14 : -6);
    }
    for (let j = 40; j < h - 30; j += 8) {
      g.fillRect(26, j, j % 40 ? 6 : 14, 1);
      g.fillRect(w - 26, j, j % 40 ? -6 : -14, 1);
    }
  } else {
    // A brass planisphere cropped at the rim, behind the navigable objects.
    light(1130, 130, 780, "#3d659c55");
    light(1340, 775, 468, "#52299252");
    light(805, 35, 670, "#058b985e");
    // Layered curtains of colored light behind the planisphere.
    g.save();
    g.globalCompositeOperation = "lighter";
    for (let side = 0; side < 2; side++) {
      g.save();
      if (side) {
        g.translate(w, h);
        g.rotate(Math.PI);
      }
      for (let x = 0; x < w; x += 2) {
        const y =
          116 +
          96 * Math.cos(x * 0.0041) +
          38 * Math.sin(x * 0.008) +
          13 * Math.cos(x * 0.016) +
          24 * Math.cos(x * 0.002 + side);
        const hue = side ? "#ba7746" : x < 1010 ? "#329e97" : "#735ad7";
        const sheet = g.createLinearGradient(x, y - 265, x, y + 130);
        sheet.addColorStop(0, hue + "00");
        sheet.addColorStop(0.59, hue + "74");
        sheet.addColorStop(0.68, hue + "8e");
        sheet.addColorStop(0.74, hue + "45");
        sheet.addColorStop(1, hue + "00");
        g.fillStyle = sheet;
        g.globalAlpha =
          (0.46 +
            0.2 * rand() +
            0.17 * Math.sin(x * 0.13) +
            0.1 * Math.cos(x * 0.065)) *
          (side ? 0.53 : 1);
        g.fillRect(x, y - 265, 2, 395);
      }
      g.restore();
    }
    g.restore();
    light(235, 899, 555, "#99473336");
    g.save();
    g.translate(w * 0.54, h * 0.55);
    g.rotate(-0.27);
    g.scale(1, 0.74);
    if (miniature) drawDial(g);
    g.restore();
    for (let j = 0; j < 8700; j++) {
      const x = rand() * w,
        y = rand() * h,
        r = rand() ** 7;
      g.globalAlpha = 0.16 + rand() * 0.78;
      ellipse(x, y, 0.4 + r, 0.4 + r, 0, j % 3 ? "#b8d7ff" : "#ffe6c5");
      if (j % 129 === 0) {
        const size = 4 + rand() ** 2 * 14;
        light(x, y, size * 2, j % 2 ? "#719efc44" : "#f1bc7744");
        light(x, y, size * 0.4, "#fff6d8bc");
        light(x, y, 2.4, "#fff9ecff");
      }
    }
    for (let k = 0; k < 2200; k++) {
      const x = rand() * w;
      const y =
        (k % 2 ? 70 : h - 94) +
        102 * Math.cos(x * 0.0047) +
        (rand() + rand() - 1) * 167;
      const r = 0.2 + rand() ** 7 * 2;
      g.globalAlpha = 0.3 + rand() * 0.65;
      ellipse(x, y, r, r, 0, "#ffdf95");
      if (r > 1.75) light(x, y, r * 6, "#ffad4594");
    }
    g.globalAlpha = 1;
  }
  if (miniature) {
    if (theme === "drafting") {
      g.lineWidth = 3;
      g.strokeStyle = "#36597833";
      for (let x = 0; x < w; x += 80)
        for (let y = 0; y < h; y += 80) g.strokeRect(x, y, 80, 80);
    }
    g.save();
    g.globalAlpha = 1;
    g.translate(w / 2, h / 2);
    if (theme === "observatory") {
      // Engraved meridians, gilded phase scale and small inset jewels.
      g.scale(0.64, 0.64);
      drawDial(g);
      for (const tilt of [-0.54, 0.54]) {
        g.save();
        g.rotate(tilt);
        g.strokeStyle = "#f1bf75be";
        for (const r of [1090, 1100]) {
          g.beginPath();
          g.ellipse(0, 0, r, 492, 0, 0, Math.PI * 2);
          g.lineWidth = 3;
          g.stroke();
        }
        for (const x of [-688, 688]) light(x, 378, 95, "#ffc066cc");
        g.restore();
      }
    } else if (theme === "deep") {
      for (const [x, y, r] of [
        [-447, 92, 104],
        [435, -180, 145],
        [573, 211, 65],
        [-330, -221, 57],
        [-500, 244, 51],
      ]) {
        g.save();
        g.translate(x, y);
        g.rotate(-0.25);
        g.globalCompositeOperation = "lighter";
        light(0, 0, r, "#8ac3ffcf");
        light(0, 0, r * 0.39, "#ffffff");
        for (let i = 0; i < 4; i++) {
          g.rotate(Math.PI / 2);
          g.fillStyle = "#ecf7ffb0";
          g.beginPath();
          g.moveTo(-5, 0);
          g.lineTo(0, r * 1.35);
          g.lineTo(5, 0);
          g.fill();
        }
        g.restore();
      }
    } else {
      g.strokeStyle = "#244f70a6";
      g.lineWidth = 3;
      for (const x of [-550, 550]) {
        g.save();
        g.translate(x, x < 0 ? 86 : -86);
        for (const r of [90, 140, 159, 282]) {
          g.beginPath();
          g.arc(0, 0, r, 0, Math.PI * 2);
          g.stroke();
        }
        for (let i = 0; i < 48; i++) {
          g.rotate(Math.PI / 24);
          g.fillStyle = "#234863";
          g.fillRect(141, -2, i % 4 ? 17 : 43, 4);
        }
        g.strokeStyle = "#dc7325";
        g.lineWidth = 6;
        g.beginPath();
        g.moveTo(-211, 0);
        g.lineTo(211, 0);
        g.moveTo(0, -211);
        g.lineTo(0, 211);
        g.stroke();
        g.restore();
      }
      g.setLineDash([23, 13]);
      g.strokeRect(-398, -303, 796, 606);
      g.fillStyle = "#254562";
      g.font = "34px monospace";
      g.fillText("R 28.5", -535, -256);
      g.fillText("A - A", 383, 286);
    }
    g.restore();
  }
  return 'url("' + canvas.toDataURL("image/webp", 0.9) + '")';
}

function deepField(g, w, h, rand, light, miniature) {
  // A warped dust lane crossing the core of an inclined spiral.
  const lut = Float32Array.from({ length: 65536 }, rand);
  function noise(x, y) {
    let i = Math.floor(x),
      j = Math.floor(y);
    x -= i;
    y -= j;
    x *= x * (3 - 2 * x);
    y *= y * (3 - 2 * y);
    const p = (i & 255) + 256 * (j & 255),
      q = ((i + 1) & 255) + 256 * (j & 255);
    return (
      (lut[p] * (1 - x) + lut[q] * x) * (1 - y) +
      (lut[(p + 256) & 65535] * (1 - x) + lut[(q + 256) & 65535] * x) * y
    );
  }
  function f(x, y) {
    let a = 0.49,
      sum = 0;
    for (let i = 0; i < 7; i++) {
      sum += a * noise(x, y);
      let t = 1.63 * x + 1.31 * y;
      y = 1.63 * y - 1.31 * x;
      x = t;
      a *= 0.53;
    }
    return sum;
  }
  const c = document.createElement("canvas");
  c.width = miniature ? 650 : 1280;
  c.height = miniature ? 383 : 754;
  const ctx = c.getContext("2d"),
    im = ctx.createImageData(c.width, c.height),
    px = im.data;
  for (let j = 0; j < c.height; j++)
    for (let i = 0; i < c.width; i++) {
      const x = i / c.width - 0.57,
        y = j / c.height - 0.44,
        u = (x - 0.33 * y) * 8,
        z = (y + 0.8 * x) * 14;
      const a = f(u + 17, z + 9),
        b = f(u + 2 * a, z - 1.7 * a);
      const d = y + 0.78 * x + 0.19 * (a - 0.5);
      const lane = Math.exp(-d * d * 22),
        dust = Math.pow(Math.max(0, b - 0.19), 2.6) * lane * 5;
      const r = Math.hypot(u, z * 1.35);
      const wave =
        0.55 +
        0.45 * Math.cos(Math.atan2(z, u) * 2 + Math.log(1 + r) * 5 + a * 3);
      const dustShadow = Math.exp(
        -Math.pow((d + 0.041 + 0.032 * (b - 0.5)) * 36, 2)
      );
      const obscuration = 1 - 0.86 * dustShadow * Math.min(1, b * 1.7);
      const mass =
        (0.24 + 0.76 * wave) * dust * Math.exp(-r * 0.125) * obscuration;
      const clouds = Math.pow(Math.max(0, b - 0.45), 2) * lane * (1 - wave);
      const grains = rand() ** 9 * mass;
      const core = Math.exp(-r * 1.5) * (0.5 + b);
      const m = (j * c.width + i) * 4;
      px[m] =
        4 +
        mass * (78 + 135 * a) +
        core * 227 * obscuration +
        clouds * 345 +
        grains * 64 +
        rand() * 3;
      px[m + 1] =
        7 +
        mass * (89 + 120 * b) +
        core * 189 * obscuration +
        grains * 71 +
        rand() * 3;
      px[m + 2] =
        20 +
        mass * 240 +
        core * 158 * obscuration +
        clouds * 195 +
        grains * 83 +
        rand() * 4;
      px[m + 3] = 255;
    }
  ctx.putImageData(im, 0, 0);
  g.drawImage(c, 0, 0, w, h);
  g.globalCompositeOperation = "lighter";
  for (let j = 0; j < (miniature ? 4000 : 32000); j++) {
    const x = rand() * w,
      y =
        j % 3
          ? rand() * h
          : h * (0.44 - 0.78 * (x / w - 0.57) + 0.46 * (rand() + rand() - 1));
    const r = rand() ** 6;
    g.globalAlpha = 0.12 + 0.76 * rand();
    g.fillStyle = j % 5 ? "#adcfff" : "#ffd295";
    g.fillRect(x, y, 0.42 + r, 0.42 + r);
    if (j % 547 === 0) {
      const size = rand() ** 2;
      light(x, y, 7 + size * 10, j % 2 ? "#ffba8670" : "#8bbfff86");
      light(x, y, 2 + size * 3, "#fff8e6e9");
      g.fillStyle = "#fff";
      g.fillRect(x - 1, y - 1, 2, 2);
    }
    if (j % 810 === 0) {
      light(x, y, 25, "#709cff42");
      light(x, y, 4, "#ffefdbaa");
    }
  }
  // Loose associations along the galactic plane, with sparse foreground stars.
  for (let k = 0; k < (miniature ? 12 : 85); k++) {
    const cx = rand() * w,
      cy = h * (0.44 - 0.78 * (cx / w - 0.57) + 0.72 * (rand() + rand() - 1));
    const radius = 18 + rand() * 74;
    const warm = rand() < 0.31;
    g.globalAlpha = 0.55;
    light(cx, cy, radius, warm ? "#eba57514" : "#6384cf1c");
    for (let i = 0; i < 94; i++) {
      const a = rand() * 6.283,
        r = radius * rand() ** 1.4;
      const x = cx + Math.cos(a) * r,
        y = cy + Math.sin(a) * r;
      const size = 0.32 + rand() ** 9 * 1.6;
      g.globalAlpha = 0.25 + 0.64 * rand();
      g.fillStyle = warm ? "#ffddb2" : "#d2e7ff";
      g.fillRect(x, y, size, size);
      if (size > 1.55) light(x, y, size * 3, warm ? "#ffb07050" : "#72a5ff63");
    }
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = "source-over";
}

function drawDial(g) {
  const metal = g.createLinearGradient(-775, -320, 760, 364);
  ["#db975525", "#fbd892b0", "#986b3e50", "#ffc76d75", "#ce955b24"].forEach(
    (c, i) => metal.addColorStop(i / 4, c)
  );
  g.strokeStyle = metal;
  g.lineWidth = 1.35;
  for (const radius of [735, 741, 798, 803, 941]) {
    g.beginPath();
    g.arc(0, 0, radius, 0, Math.PI * 2);
    g.stroke();
  }
  for (let i = 0; i < 360; i++) {
    g.rotate(Math.PI / 180);
    g.fillStyle = metal;
    g.fillRect(741, -0.65, i % 15 === 0 ? 48 : i % 5 === 0 ? 19 : 8, 1.3);
    if (i % 15 === 0) {
      g.save();
      g.translate(765, 0);
      g.fillStyle = "#101933";
      g.beginPath();
      g.arc(0, 0, 17, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = "#fbd293";
      g.beginPath();
      g.arc(0, 0, 11, 0, Math.PI * 2);
      g.fill();
      g.clip();
      g.fillStyle = "#101933";
      g.beginPath();
      g.arc(14 * Math.sin(i * 0.027), -3, 11, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }
    if (i % 30 === 0) {
      g.font = "16px Georgia";
      g.fillText(String(i) + String.fromCharCode(176), 810, 5);
    }
  }
}
