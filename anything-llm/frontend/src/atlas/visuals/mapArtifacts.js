import * as T from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

const tau = Math.PI * 2;
const v = (...p) => new T.Vector3(...p);
function mesh(parent, geometry, material, x = 0, y = 0, z = 0) {
  const m = new T.Mesh(geometry, material);
  parent.add(m);
  m.position.set(x, y, z);
  return m;
}
function ink(color, map = null) {
  return new T.MeshBasicMaterial({
    color,
    map,
    side: T.DoubleSide,
    // Without this, three.js prepares a see-through material again for every frame.
    forceSinglePass: true,
    transparent: !!map,
    alphaTest: map ? 0.08 : 0,
  });
}
// Reflect broad softboxes and narrow strip lights in view space. Grain is
// anchored to the part so it follows the surface as the camera moves.
function enamel(color, metal = false) {
  return new T.ShaderMaterial({
    uniforms: {
      finish: { value: new T.Color(color) },
      fade: { value: 1 },
      metal: { value: metal ? 1 : 0 },
    },
    side: T.DoubleSide,
    // Without this, three.js prepares a see-through material again for every frame.
    forceSinglePass: true,
    vertexShader: `
   varying vec3 eye,n,pos;
   void main(){
     vec4 mv=modelViewMatrix*vec4(position,1.);
     eye=-mv.xyz;n=normalMatrix*normal;pos=position;
     gl_Position=projectionMatrix*mv;
   }
  `,
    fragmentShader: `
   varying vec3 eye,n,pos;
   uniform vec3 finish;
   uniform float fade,metal;
   float hash(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
   void main(){
    vec3 N=normalize(n)*(gl_FrontFacing?1.:-1.);
    vec3 V=normalize(eye),R=reflect(-V,N);
    float edge=pow(1.-clamp(dot(N,V),0.,1.),3.);
    float key=max(0.,dot(N,normalize(vec3(-.41,.84,.59))));
    float axis=R.y+.35*R.x+.12*pos.x-.1*pos.y;
    float strip=exp(-abs(axis-.18)*18.)+.67*exp(-abs(axis+.31)*31.);
    float softbox=smoothstep(.03,.35,axis)*(1.-smoothstep(.39,.55,axis));
    float bounce=.5+.5*cos(axis*14.+pos.x*2.);
    float grain=hash(floor(pos.xy*mix(vec2(203.),vec2(15.,880.),metal)));
    vec3 base=finish*(.37+key*.69+.13*grain);
    vec3 polished=finish*(.14+.27*key+.52*bounce+strip*1.35+softbox*.94+.15*grain);
    vec3 c=mix(base,polished,metal)+vec3(.86,.95,1.)*(edge*.36+strip*.065);
    gl_FragColor=vec4(c,fade);
    #include <colorspace_fragment>
   }
  `,
  });
}
function box(o, w, h, d, m, x = 0, y = 0, z = 0) {
  return mesh(
    o,
    Math.min(w, h, d) > 0.035
      ? new RoundedBoxGeometry(
          w,
          h,
          d,
          2,
          Math.min(0.075, d * 0.36, w * 0.24, h * 0.24)
        )
      : new T.BoxGeometry(w, h, d),
    m,
    x,
    y,
    z
  );
}
function plate(o, w, h, m, x = 0, y = 0, z = 0) {
  return mesh(o, new T.PlaneGeometry(w, h), m, x, y, z);
}
function disc(o, r, m, x, y, z) {
  return mesh(o, new T.CircleGeometry(r, 36), m, x, y, z);
}
function ring(o, r, b, m, x = 0, y = 0, z = 0) {
  return mesh(o, new T.RingGeometry(r - b, r, 64), m, x, y, z);
}
function paint(w, h, draw) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d"), w, h);
  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
function text(g, t, x, y, font, color) {
  g.fillStyle = color;
  g.font = font;
  g.textAlign = "center";
  g.fillText(t, x, y);
}
function words(g, s, y, w, step, limit) {
  let row = "",
    n = 0;
  for (const word of (String(s).trim() + " ").split(/\s+/)) {
    if (!word || (row && g.measureText(row + word).width > w)) {
      g.fillText(row.trim(), g.canvas.width / 2, y, w);
      row = "";
      y += step;
      if (++n === limit) break;
    }
    row += word + " ";
  }
}
function gradient(g, w, h, colors) {
  const fill = g.createLinearGradient(0, 0, w, h);
  colors.forEach((c, j) => fill.addColorStop(j / (colors.length - 1), c));
  g.fillStyle = fill;
  g.fillRect(0, 0, w, h);
}
function dial(o, r, m, face) {
  mesh(o, new T.TorusGeometry(r, 0.012, 8, 144), m);
  ring(o, r - 0.025, 0.004, m);
  ring(o, r - 0.07, 0.006, m);
  const lines = [];
  for (let j = 0; j < 120; j++) {
    const a = (j * tau) / 120;
    for (const rad of [r - 0.08, r - (j % 10 ? 0.115 : 0.18)])
      lines.push(v(rad * Math.cos(a), rad * Math.sin(a), 0));
  }
  o.add(
    new T.LineSegments(
      new T.BufferGeometry().setFromPoints(lines),
      new T.LineBasicMaterial({ color: face, transparent: true, opacity: 0.8 })
    )
  );
}
function reel(o, steel, body, accent, frame, motion) {
  box(o, 2.1, 1.34, 0.28, body);
  box(o, 2.04, 1.29, 0.17, steel, 0, 0, 0.11);
  box(o, 1.92, 1.17, 0.07, body, 0, 0, 0.22);
  const recess = ink("#0a1019");
  const flange = new T.Shape();
  flange.absarc(0, 0, 0.323, 0, tau, false);
  for (let i = 0; i < 6; i++) {
    const angle = (i * tau) / 6,
      hole = new T.Path();
    hole.absarc(
      0.205 * Math.cos(angle),
      0.205 * Math.sin(angle),
      0.076,
      0,
      tau,
      true
    );
    flange.holes.push(hole);
  }
  const rotor = new T.ExtrudeGeometry(flange, {
    depth: 0.014,
    bevelEnabled: true,
    bevelSize: 0.007,
    bevelThickness: 0.006,
    bevelSegments: 2,
    curveSegments: 12,
  });
  for (let d of [-1, 1]) {
    const spool = new T.Group();
    o.add(spool);
    spool.position.set(d * 0.61, 0.03, 0.27);
    disc(spool, 0.36, recess, 0, 0, 0);
    ring(spool, 0.356, 0.012, steel, 0, 0, 0.004);
    mesh(spool, rotor, steel, 0, 0, 0.023);
    for (const r of [0.296, 0.311, 0.117])
      ring(spool, r, 0.004, body, 0, 0, 0.045);
    mesh(spool, new T.TorusGeometry(0.098, 0.011, 8, 44), steel, 0, 0, 0.056);
    disc(spool, 0.084, recess, 0, 0, 0.054);
    ring(spool, 0.072, 0.015, accent, 0, 0, 0.058);
    mesh(
      spool,
      new T.CylinderGeometry(0.043, 0.047, 0.055, 6),
      steel,
      0,
      0,
      0.075
    ).rotation.x = Math.PI / 2;
    box(spool, 0.06, 0.01, 0.004, recess, 0, 0, 0.104);
    motion.push((t) => {
      spool.rotation.z = t * 0.24 * d;
    });
    for (let y of [-0.49, 0.49]) {
      disc(o, 0.04, steel, d * 0.88, y, 0.27);
      box(o, 0.059, 0.011, 0.007, body, d * 0.88, y, 0.274).rotation.z =
        d * 0.62;
    }
    for (let i = 0; i < 9; i++)
      box(
        o,
        0.014,
        i % 4 ? 0.04 : 0.076,
        0.012,
        steel,
        d * (0.46 + 0.039 * i),
        0.49,
        0.27
      );
    for (let i = 0; i < 6; i++)
      box(o, 0.016, 0.067, 0.024, recess, d * (0.46 + 0.039 * i), -0.46, 0.26);
    for (let y of [-0.49, 0.49])
      mesh(
        o,
        new T.TorusGeometry(0.043, 0.008, 7, 24),
        steel,
        d * 0.88,
        y,
        0.274
      );
  }
  box(o, 0.82, 1.5, 0.15, body, 0, 0, 0.32);
  plate(o, 0.736, 1.31, frame, 0, 0, 0.4);
  box(o, 0.23, 0.023, 0.024, accent, 0.65, -0.54, 0.259);
  for (const d of [-1, 1])
    box(o, 0.011, 1.34, 0.014, steel, d * 0.38, 0, 0.401);
}
function instrument(o, steel, body, accent, face) {
  box(o, 1.58, 1.96, 0.14, body);
  box(o, 1.51, 1.87, 0.09, steel, 0, 0, 0.095);
  plate(o, 1.39, 1.76, face, 0, 0, 0.15);
  box(o, 0.77, 0.21, 0.08, body, 0, 0.9, 0.19);
  box(o, 0.64, 0.055, 0.04, steel, 0, 0.91, 0.24);
  for (let d of [-1, 1]) disc(o, 0.033, accent, d * 0.31, 0.91, 0.27);
  const pen = new T.Group();
  o.add(pen);
  pen.position.set(0.66, -0.08, 0.24);
  pen.rotation.z = -0.22;
  mesh(pen, new T.CylinderGeometry(0.065, 0.065, 1.53, 12), body);
  mesh(pen, new T.CylinderGeometry(0.06, 0, 0.22, 12), steel, 0, -0.875, 0);
  for (let y of [0.66, 0.58, -0.54, -0.58, -0.62])
    mesh(pen, new T.CylinderGeometry(0.07, 0.07, 0.02, 12), accent, 0, y, 0);
}
function binder(o, cover, body, steel, accent, w, h, mechanical) {
  box(o, w + 0.14, h + 0.1, 0.26, body);
  box(o, w + 0.043, h, 0.21, ink("#f8ebd3"), 0.02, 0, 0.01);
  box(o, w + 0.12, h + 0.1, 0.042, body, 0, 0, 0.135);
  plate(o, w, h, cover, 0.025, 0, 0.16);
  const x = -w / 2 - 0.022;
  box(o, 0.115, h + 0.12, 0.32, body, x, 0, 0);
  for (let j of [-0.84, -0.74, 0.74, 0.84])
    box(o, 0.135, 0.041, 0.333, steel, x, j, 0);
  if (mechanical) {
    for (let j = 0; j < 14; j++) {
      const y = 0.675 - j * 0.104;
      mesh(
        o,
        new T.TorusGeometry(0.145, 0.014, 10, 36),
        steel,
        x,
        y,
        0.048
      ).rotation.x = Math.PI / 2;
      disc(o, 0.026, body, x + 0.105, y, 0.167);
      ring(o, 0.032, 0.006, steel, x + 0.105, y, 0.169);
    }
    for (const j of [0, 1, 2]) {
      box(
        o,
        0.16,
        0.29,
        0.042,
        j === 0 ? accent : steel,
        w / 2 + 0.102,
        0.64 - j * 0.32,
        0
      );
      box(o, 0.045, 0.009, 0.012, body, w / 2 + 0.14, 0.71 - j * 0.32, 0.022);
    }
  }
}
function nib(obj, gilt, rim, motion) {
  const vertices = [
      [0, 1.3, 0],
      [-0.64, 0.18, 0.04],
      [-0.37, -0.64, 0],
      [0.37, -0.64, 0],
      [0.64, 0.18, 0.04],
      [0, 0.12, 0.43],
      [0, -0.64, 0.29],
      [0, 0.12, -0.29],
    ],
    idx = [
      0, 1, 5, 0, 5, 4, 1, 2, 5, 2, 6, 5, 6, 3, 5, 5, 3, 4, 1, 0, 7, 0, 4, 7, 1,
      7, 2, 7, 3, 2, 7, 4, 3, 2, 3, 6,
    ];
  let geo = new T.BufferGeometry();
  geo.setAttribute(
    "position",
    new T.Float32BufferAttribute(
      idx.flatMap((k) => vertices[k]),
      3
    )
  );
  geo.computeVertexNormals();
  mesh(
    obj,
    geo,
    new T.ShaderMaterial({
      uniforms: { fade: { value: 1 } },
      side: T.DoubleSide,
      vertexShader: `
 varying vec3 v,n,p;
 void main(){p=position;vec4 q=modelViewMatrix*vec4(position,1.);v=-q.xyz;n=normalMatrix*normal;gl_Position=projectionMatrix*q;}
 `,
      fragmentShader: `
 varying vec3 v,n,p;
 uniform float fade;
 float fleck(vec2 q){
   vec3 t=fract(q.xyx*vec3(.1231,.3327,.1079));
   t+=dot(t,t.zyx+39.1);
   return fract((t.x+t.y)*t.z);
 }
 float mineral(vec2 q){
   vec2 i=floor(q), f=fract(q);
   f=f*f*(3.-2.*f);
   return mix(mix(fleck(i),fleck(i+vec2(1,0)),f.x),mix(fleck(i+vec2(0,1)),fleck(i+1.),f.x),f.y);
 }
 vec3 studio(vec3 d){
 float line=smoothstep(.86,1.,sin(14.*d.x+6.*d.y+3.*d.z));
 float panel=pow(max(0.,dot(d,normalize(vec3(.6,.7,-.36)))),22.);
 return vec3(.015,.074,.11)+vec3(.23,.88,.76)*(.22+.24*cos(d.z*10.+d.y*4.)+.64*line)+vec3(1.,.98,.83)*panel*2.;
 }
 void main(){
 vec3 N=normalize(n),eye=normalize(v);
 if(!gl_FrontFacing)N=-N;
 vec3 ref=reflect(-eye,N);
 vec3 ray=refract(-eye,N,.57);
 vec3 facet=normalize(vec3(sign(p.x)*.58,.22,-.8));
 vec3 r=reflect(ray,facet);
 float stripe=.5+.5*cos(p.x*15.+p.y*8.+sin(6.*p.y+3.*p.x)+eye.x*6.);
 vec3 col=studio(r)*vec3(.06,.68,.51)*(.33+.59*stripe)+studio(ref)*(.16+.48*pow(1.-abs(dot(eye,N)),3.));
 col+=vec3(.08,.84,.63)*pow(.5+.5*cos(17.*r.y+8.*r.x+1.6*p.y),9.);
 col+=vec3(.56,1.,.93)*smoothstep(.963,1.,cos(ref.x*12.+ref.z*6.));
 vec2 q=vec2(p.x*7.+p.y*4.,p.y*12.-p.x*4.)+.3*ray.xy;
 float band=mineral(q)+.45*mineral(q*3.1)+.26*mineral(q*7.2)+.12*mineral(q*17.);
 float filaments=pow(max(0.,1.-abs(band-.95)),20.);
 col*=.36+.63*band;
 col+=vec3(.12,.27,.15)*filaments*(.15+.6*mineral(q*4.));
 col+=vec3(.85,.76,.4)*smoothstep(.989,1.,fleck(floor(q*21.)));
 gl_FragColor=vec4(col,fade);
 #include <colorspace_fragment>
 }`,
    })
  );
  const pipe = (a, b, r = 0.018) =>
    mesh(
      obj,
      new T.TubeGeometry(new T.LineCurve3(v(...a), v(...b)), 1, r, 6),
      gilt
    );
  for (let [a, b] of [
    [0, 1],
    [1, 2],
    [0, 4],
    [4, 3],
    [2, 6],
    [3, 6],
    [0, 5],
    [5, 6],
  ])
    pipe(vertices[a], vertices[b]);
  for (let j = 0; j < 7; j++)
    for (let d of [-1, 1]) {
      let y = -0.52 + 0.063 * j;
      pipe(
        [0, y, 0.32 + 0.011 * j],
        [d * (0.43 + 0.021 * j), y + 0.24, 0.052],
        0.009
      );
    }
  mesh(obj, new T.TorusGeometry(0.117, 0.025, 12, 48), gilt, 0, 0.12, 0.44);
  mesh(obj, new T.TorusGeometry(0.144, 0.006, 8, 48), rim, 0, 0.12, 0.445);
  mesh(obj, new T.CircleGeometry(0.107, 36), ink("#092032"), 0, 0.12, 0.445);

  const jewel = mesh(
    obj,
    new T.IcosahedronGeometry(0.092),
    gilt,
    0,
    0.12,
    0.476
  );
  motion.push((t) => {
    jewel.rotation.y = t * 0.66;
  });
  for (let j = 0; j < 7; j++) {
    const radius = 0.333 - j * 0.016;
    mesh(
      obj,
      new T.CylinderGeometry(radius, radius, 0.012, 40),
      gilt,
      0,
      -0.766 - j * 0.04,
      0
    );
  }
  for (const y of [-0.64, -0.71])
    mesh(obj, new T.CylinderGeometry(0.39, 0.39, 0.055, 32), gilt, 0, y, 0);
  mesh(
    obj,
    new T.CylinderGeometry(0.34, 0.21, 0.34, 32),
    ink("#153646"),
    0,
    -0.89,
    0
  );
  obj.rotation.z = -0.42;
}
// Directional shading follows the paper UVs when either leaf pivots.
function pageFinish(g, w, h, left) {
  const light = g.createLinearGradient(left ? w : 0, 0, left ? 0 : w, 0);
  for (const [offset, color] of [
    [0, "#3318078a"],
    [0.09, "#53270b30"],
    [0.32, "#fff9dd12"],
    [0.56, "#fff9dd00"],
    [0.96, "#85502114"],
    [1, "#6134103d"],
  ])
    light.addColorStop(offset, color);
  g.fillStyle = light;
  g.fillRect(0, 0, w, h);
  // Repeatable, sparse paper fibres, kept off the original cover.
  if (!left) {
    let seed = 4147;
    const rand = () => (seed = Math.imul(seed, 16807) >>> 0) / 4294967296;
    g.fillStyle = "#6335111a";
    for (let j = 0; j < 18000; j++)
      g.fillRect(rand() * w, rand() * h, rand() * 3, 0.7);
  }
}
function folio(o, node, face, steel, body, accent, motion) {
  // Each leaf shares the same curved gutter profile, including the cover art.
  const title = ink(
    "#fff",
    paint(456, 616, (g, w, h) => {
      gradient(g, w, h, ["#af8956", "#f5e1b5", "#fff5d8", "#dfc79b"]);
      pageFinish(g, w, h, false);
      g.strokeStyle = "#916537";
      g.lineWidth = 2;
      g.strokeRect(29, 28, w - 58, h - 56);
      g.strokeRect(36, 35, w - 72, h - 70);
      text(g, "A T L A S", 228, 100, "bold 19px Georgia", "#92622c");
      text(g, "", 228, 0, "bold 36px Georgia", "#34251c");
      words(g, node.label, 180, 343, 43, 4);
      g.save();
      g.translate(228, 420);
      for (let i = 0; i < 16; i++) {
        g.rotate(Math.PI / 8);
        g.beginPath();
        g.ellipse(0, 0, 74, 19, 0, 0, tau);
        g.stroke();
      }
      g.restore();
      text(
        g,
        node.pageCount ? node.pageCount + " pages" : "PDF",
        228,
        551,
        "italic 23px Georgia",
        "#61422a"
      );
    })
  );
  for (const d of [-1, 1]) {
    const leaf = new T.Group();
    o.add(leaf);
    const sheet = (w, h, z, m) => {
      const geo = new T.PlaneGeometry(w, h, 24, 1);
      const pos = geo.attributes.position;
      for (let j = 0; j < pos.count; j++) {
        const u = (pos.getX(j) / w) * d + 0.5;
        pos.setZ(j, 0.19 * Math.sin(Math.PI * u) + u * 0.075);
      }
      geo.computeVertexNormals();
      mesh(leaf, geo, m, (d * w) / 2, 0, z);
    };
    sheet(1.37, 1.88, -0.135, body);
    sheet(1.34, 1.84, -0.105, steel);
    const paper = ink("#e7c994");
    for (let i = 0; i < 5; i++)
      sheet(
        1.32 - i * 0.013,
        1.826 - i * 0.01,
        -0.084 + 0.018 * i,
        i % 2 ? steel : paper
      );
    sheet(1.255, 1.77, 0.013, d < 0 ? face : title);
    for (let side of [-1, 1]) {
      box(leaf, 0.17, 0.052, 0.095, steel, d * 1.29, side * 0.901, 0.035);
      box(leaf, 0.049, 0.156, 0.095, steel, d * 1.35, side * 0.84, 0.035);
      disc(leaf, 0.014, accent, d * 1.35, side * 0.901, 0.084);
    }
    motion.push((t) => {
      leaf.rotation.y = -d * (0.105 + 0.065 * Math.sin(t * 0.79));
    });
  }
  mesh(o, new T.CylinderGeometry(0.048, 0.048, 1.95, 32), body);
  for (const y of [-0.94, -0.87, -0.71, 0.71, 0.87, 0.94]) {
    mesh(o, new T.CylinderGeometry(0.057, 0.057, 0.032, 32), steel, 0, y, 0);
  }
  const ribbon = ink(
    "#fff",
    paint(64, 192, (g, w, h) => {
      const silk = g.createLinearGradient(0, 0, w, 0);
      ["#4c1320", "#ad2a38", "#82212c", "#b73344", "#4e1021"].forEach((c, j) =>
        silk.addColorStop(j / 4, c)
      );
      g.fillStyle = silk;
      g.fillRect(0, 0, w, h);
      g.strokeStyle = "#f1b062";
      g.setLineDash([3, 3]);
      g.strokeRect(5, 1, w - 10, h);
      g.globalCompositeOperation = "destination-out";
      g.beginPath();
      g.moveTo(0, h);
      g.lineTo(w / 2, h - 27);
      g.lineTo(w, h);
      g.fill();
    })
  );
  plate(o, 0.1, 0.32, ribbon, 0.245, -0.97, 0.044);
}
function register(o, accent) {
  const lines = [];
  for (const x of [-1, 1])
    for (const y of [-1, 1]) {
      const a = v(1.16 * x, 1.17 * y, -0.16);
      lines.push(a, v(0.98 * x, a.y, a.z), a, v(a.x, 0.99 * y, a.z));
    }
  o.add(
    new T.LineSegments(
      new T.BufferGeometry().setFromPoints(lines),
      new T.LineBasicMaterial({ color: accent.color })
    )
  );
}
function makeFace(node, theme, small) {
  const drafting = theme === "drafting",
    isFilm = node.group === "video",
    note = node.group === "note";
  const w = small ? 128 : 384,
    h = isFilm ? Math.round((w * 16) / 9) : Math.round(w * 1.35);
  return paint(w, h, (g, w, h) => {
    g.scale(w / 384, h / 520);
    gradient(
      g,
      384,
      520,
      drafting || note ? ["#fcfaf3", "#e5e3d8"] : ["#294767", "#0c192e"]
    );
    let col = drafting || note ? "#19374c" : "#ffeecc";
    g.strokeStyle = col;
    g.lineWidth = 2;
    g.strokeRect(16, 16, 352, 488);
    text(g, node.group.toUpperCase(), 192, 68, "bold 21px monospace", col);
    text(g, "", 192, 0, "bold 31px Georgia", col);
    words(g, node.label, 157, 300, 38, 4);
    if (note) {
      text(g, "", 192, 0, "20px Georgia", col);
      words(g, (node.excerpt || "").slice(0, 98), 327, 291, 26, 6);
    } else {
      for (let j = 0; j < 10; j++) {
        g.save();
        g.translate(192, 376);
        g.rotate(j * 0.32);
        g.beginPath();
        g.ellipse(0, 0, 75, 30, 0, 0, tau);
        g.stroke();
        g.restore();
      }
    }
  });
}
/** A small dot at the corner of an item, in the colour of its kind, so that kinds can be told apart without reading a name. */
export function createTypeDot(color) {
  const dot = new T.Mesh(
    new T.CircleGeometry(0.24, 32),
    new T.MeshBasicMaterial({ color, transparent: true, depthWrite: false })
  );
  dot.position.set(1.08, 1.08, 0.3);
  return dot;
}

export function createArtifact(node, theme, small = false) {
  const deep = theme === "deep",
    drafting = theme === "drafting";
  const root = new T.Group(),
    motion = [],
    face = ink(
      "#ffffff",
      !node.sun && deep ? null : makeFace(node, theme, small)
    );
  const steel = enamel(drafting ? "#c5ced1" : "#efc477", true),
    body = enamel(drafting ? "#243747" : "#193462"),
    accent = ink(drafting ? "#d45322" : "#f6c366");
  if (deep && !node.sun) star(root, node, motion);
  else if (deep) {
    // Resolve the selected star into its source at the same coordinates.
    const width = node.group === "video" ? 1.13 : 1.48;
    const rim = ink("#b9d8fa");
    box(root, width + 0.06, 2.06, 0.08, body);
    plate(root, width, 2, face, 0, 0, 0.043);
    for (const d of [-1, 1]) {
      box(root, 0.014, 2.08, 0.015, rim, d * (width * 0.5 + 0.03), 0, 0.05);
      box(root, width + 0.072, 0.014, 0.015, rim, 0, d * 1.03, 0.05);
    }
  } else if (small) {
    if (node.group === "note" && !drafting) {
      const jewel = mesh(
        root,
        new T.OctahedronGeometry(0.85),
        enamel("#2bc3a1")
      );
      jewel.scale.set(0.79, 1.35, 0.35);
      root.rotation.z = -0.42;
    } else {
      plate(root, node.group === "video" ? 1.12 : 1.55, 2, face);
      if (node.group === "video")
        for (const d of [-1, 1]) box(root, 0.095, 2, 0.07, accent, d * 0.59);
      else box(root, 0.14, 2, 0.09, body, -0.76);
    }
  } else if (node.group === "pdf") {
    if (theme === "observatory")
      folio(root, node, face, steel, body, accent, motion);
    else binder(root, face, body, steel, accent, 1.48, 2, drafting);
  } else if (node.group === "video") {
    if (drafting) reel(root, steel, body, accent, face, motion);
    else {
      const geo = new T.PlaneGeometry(1.11, 1.98, 2, 24);
      const a = geo.attributes.position;
      for (let j = 0; j < a.count; j++) {
        let y = a.getY(j);
        a.setZ(j, 0.19 * Math.sin(y * 3));
      }
      geo.computeVertexNormals();
      mesh(root, geo, face);
      const gloss = new T.ShaderMaterial({
        uniforms: { fade: { value: 1 } },
        transparent: true,
        depthWrite: false,
        blending: T.AdditiveBlending,
        vertexShader: `varying vec3 n,eye;void main(){n=normalMatrix*normal;vec4 p=modelViewMatrix*vec4(position,1.);eye=-p.xyz;gl_Position=projectionMatrix*p;}`,
        fragmentShader: `varying vec3 n,eye;uniform float fade;
        void main(){vec3 r=reflect(-normalize(eye),normalize(n));
        float a=.14*exp(-abs(r.y+.72+.45*r.x)*12.)+.09*exp(-abs(r.y-.83)*28.);
        gl_FragColor=vec4(.8,.92,1.,a*fade);}`,
      });
      const sheen = mesh(root, geo, gloss, 0, 0, 0.004);
      sheen.renderOrder = 1;
      sheen.raycast = () => {};
      for (let d of [-1, 1]) {
        const p = plate(
          root,
          0.148,
          1.98,
          ink(
            "#fff",
            paint(48, 640, (g, w, h) => {
              gradient(g, w, h, [
                "#51290f",
                "#141318",
                "#514445",
                "#17151a",
                "#704629",
              ]);
              g.strokeStyle = "#dda771";
              g.lineWidth = 1.3;
              g.strokeRect(2, 0, w - 4, h);
              for (let i = 8; i < h; i += 40) {
                g.beginPath();
                g.roundRect(11, i, 26, 18, 4);
                g.stroke();
                g.save();
                g.clip();
                g.clearRect(10, i, 28, 18);
                g.restore();
                g.fillStyle = "#e9b875";
                g.font = "bold 10px monospace";
                g.fillText(
                  String((i - 8) / 40 + 1).padStart(2, "0"),
                  17,
                  i + 30
                );
              }
            })
          ),
          d * 0.63,
          0,
          0
        );
        p.geometry.dispose();
        p.geometry = geo.clone();
        p.scale.x = 0.135;
      }
    }
  } else if (node.group === "note" && !drafting) {
    nib(root, steel, accent, motion);
  } else instrument(root, steel, body, accent, face);
  if (!small && drafting && node.sun) register(root, accent);
  if (!small && !drafting && !deep && !node.sun) {
    const wheel = new T.Group();
    root.add(wheel);
    wheel.position.z = -0.27;
    dial(wheel, 1.41, steel, "#ffe3a7");
    motion.push((t) => {
      wheel.rotation.z = t * 0.08;
    });
  }
  // Soft contact shadow under the engraved bezel.
  if (drafting && !small) {
    const shadow = ink(
      "#111e2f",
      paint(128, 128, (g) => {
        const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
        grad.addColorStop(0, "#ffffffad");
        grad.addColorStop(0.43, "#ffffff40");
        grad.addColorStop(1, "#ffffff00");
        g.fillStyle = grad;
        g.fillRect(0, 0, 128, 128);
      })
    );
    shadow.alphaTest = 0;
    shadow.userData.shadow = true;
    plate(root, 3.7, 3.55, shadow, 0.12, -0.16, -0.32).raycast = () => {};
  }
  const tilt = root.rotation.z;
  const resources = new Set([steel, body, accent, face].filter(Boolean));
  root.traverse((m) => {
    if (m.geometry) resources.add(m.geometry);
    if (m.material) resources.add(m.material);
  });
  let dead = false;
  return {
    root,
    update(t, inspect) {
      root.rotation.y =
        (deep && !node.sun) || inspect
          ? 0
          : (drafting ? 0.115 : 0.23) * Math.sin(t * 0.49 + 1);
      root.rotation.z =
        tilt +
        ((deep && !node.sun) || drafting || inspect
          ? 0
          : 0.115 * Math.cos(t * 0.55));
      root.position.y = drafting || inspect ? 0 : 0.066 * Math.sin(t * 0.8);
      motion.forEach((f) => f(t));
    },
    show(image) {
      if (dead) return;
      face.map?.dispose();
      const width = node.sun ? 768 : small ? 96 : 384;
      face.map = paint(
        width,
        Math.round(width * (node.group === "video" ? 16 / 9 : 1.35)),
        (g, w, h) => {
          g.fillStyle = node.group === "video" ? "#122230" : "#fff";
          g.fillRect(0, 0, w, h);
          const s = Math.min(w / image.width, h / image.height);
          g.drawImage(
            image,
            (w - image.width * s) / 2,
            (h - image.height * s) / 2,
            image.width * s,
            image.height * s
          );
          if (theme === "observatory" && node.group === "pdf" && !small)
            pageFinish(g, w, h, true);
        }
      );
      face.needsUpdate = true;
    },
    dim(value) {
      for (let m of resources)
        if (m.isMaterial) {
          m.transparent = true;
          m.opacity = value ? 0.56 : 1;
          m.depthWrite =
            !value && !m.userData.shadow && m.blending === T.NormalBlending;
          if (m.uniforms?.fade) m.uniforms.fade.value = m.opacity;
        }
    },
    dispose() {
      dead = true;
      for (let m of resources) {
        m.map?.dispose();
        m.dispose();
      }
    },
  };
}

// All sources share one telescope orientation. Brightness and color vary by
// source, while the actual click target stays independent of the optical halo.
function star(root, node, motion) {
  let seed = 2166136261;
  for (const c of String(node.id))
    seed = Math.imul(seed ^ c.charCodeAt(0), 16777619);
  const variant = (seed >>> 0) / 4294967296;
  const starMaterial = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: T.CustomBlending,
    blendSrc: T.SrcAlphaFactor,
    blendDst: T.OneFactor,
    blendSrcAlpha: T.OneFactor,
    blendDstAlpha: T.OneMinusSrcAlphaFactor,
    uniforms: {
      spectrum: {
        value: new T.Color(
          node.group === "pdf"
            ? "#83b1ff"
            : node.group === "video"
              ? "#ffae79"
              : node.group === "note"
                ? "#ffeac7"
                : "#d5e0ff"
        ),
      },
      exposure: { value: 1 },
      fade: { value: 1 },
      phase: { value: variant * 58 },
    },
    vertexShader: `
    varying vec2 coord;
    void main(){coord=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}
  `,
    fragmentShader: `
    varying vec2 coord;
    uniform vec3 spectrum;
    uniform float exposure,fade,phase;
    float hash(vec2 p){
      vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));
      q+=dot(q,q.yzx+33.33);
      return fract((q.x+q.y)*q.z);
    }
    float noise(vec2 p){
      vec2 i=floor(p),f=fract(p);
      f=f*f*(3.-2.*f);
      return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
    }
    void main(){
      vec2 p=coord;
      float r=length(p);
      if(r>=1.) discard;
      float aa=max(fwidth(r)*.38,.001);
      // A compact saturated core, extended scattering wings and dust.
      float core=exp(-r*r/(.00155+aa*aa))*5.5;
      float wing=1./pow(1.+r*r*116.,1.62);
      float gas=noise(p*7.+phase)*.55+noise(p*18.-phase)*.27+noise(p*48.)*.13+noise(p*130.)*.05;
      float angle=atan(p.y,p.x);
      float corona=pow(.5+.5*cos(angle*97.+3.*sin(angle*31.+phase)),6.);
      float haze=(.017+gas*gas*.23)*exp(-r*4.4);
      vec2 axis=abs(mat2(.973,.231,-.231,.973)*p);
      float width=.0024+aa;
      float spike=exp(-min(axis.x,axis.y)/width)*exp(-r*5.)*.88*.005/width;
      vec3 fringe=.66+.34*cos(vec3(78.,92.,111.)*r);
      vec3 flux=core*mix(spectrum,vec3(1.),.61)+spectrum*exposure*(
        wing*(1.12+.32*corona)+haze+spike*fringe);
      flux+=vec3(.25,.36,.68)*.015*exp(-abs(r-.185)*136.);
      vec3 light=1.-exp(-flux*exposure);
      gl_FragColor=vec4(light,1.);
      #include <colorspace_fragment>
      float peak=max(.001,max(gl_FragColor.r,max(gl_FragColor.g,gl_FragColor.b)));
      gl_FragColor.rgb/=peak;
      gl_FragColor.a=peak*fade*(1.-smoothstep(.45,1.,r));
    }
  `,
  });
  const halo = plate(root, 7, 7, starMaterial);
  halo.raycast = () => {};
  halo.renderOrder = 1;
  const target = ink("#000");
  target.colorWrite = false;
  target.blending = T.AdditiveBlending;
  plate(root, 1.9, 1.9, target);
  motion.push((t) => {
    const intensity = 0.69 + 0.65 * variant;
    starMaterial.uniforms.exposure.value =
      intensity * (1 + 0.034 * Math.sin(t * 0.92 + (seed % 41)));
    halo.scale.setScalar(0.81 + 0.34 * variant);
  });
}
