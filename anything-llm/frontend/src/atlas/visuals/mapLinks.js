import * as T from "three";

// A narrow strip in projected space keeps fine lines legible at any zoom.
// Only the two endpoints change as the simulation settles.
export function positionLink(mesh, { start, end }) {
  // The graph assigns order 10 during creation. Place connections behind
  // translucent covers and labels once the graph has attached the object.
  mesh.renderOrder = -2;
  const u = mesh.material.uniforms;
  u.a.value.copy(start);
  u.b.value.copy(end);
  return true;
}

export function createLink(link, finish, focus, reduced) {
  const drafting = finish === "drafting" || finish === "vellum";
  const deep = finish === "deep";
  // A link that a person made looks like one that a note cites.
  const citation = link.kind === "citation" || Boolean(link.own);
  const from = link.source?.id ?? link.source,
    to = link.target?.id ?? link.target;
  const hash = Array.from(String(from) + String(to)).reduce(
    (n, c) => (n * 31 + c.charCodeAt(0)) >>> 0,
    7
  );
  const colors =
    finish === "vellum"
      ? ["#2b536e", "#007e74", "#ad4318"]
      : drafting
        ? ["#93b7d0", "#68ddc2", "#ffaf75"]
        : deep
          ? ["#93b7eb", "#f2bb86", "#c2e0ff"]
          : ["#e9b46b", "#62e8ce", "#ffe1a3"];
  const uniforms = {
    a: { value: new T.Vector3() },
    b: { value: new T.Vector3() },
    screenSize: { value: new T.Vector2() },
    base: { value: new T.Color(colors[citation ? 1 : 0]) },
    highlight: { value: new T.Color(colors[citation ? 1 : 2]) },
    time: { value: 0 },
    state: { value: 0 },
    mode: { value: drafting ? 2 : deep ? 1 : 0 },
    weight: { value: Math.max(0.15, Math.min(1, Number(link.weight) || 0.5)) },
    cite: { value: citation ? 1 : 0 },
    phase: { value: (hash % 997) / 997 },
    motion: { value: reduced ? 0 : 1 },
  };
  const material = new T.ShaderMaterial({
    uniforms,
    transparent: true,
    side: T.DoubleSide,
    depthWrite: false,
    depthTest: false,
    vertexShader: `
    uniform vec3 a,b;
    uniform vec2 screenSize;
    uniform float mode,phase,cite;
    varying vec2 coord;
    varying float span;
    void main(){
      vec4 p=projectionMatrix*modelViewMatrix*vec4(a,1.);
      vec4 q=projectionMatrix*modelViewMatrix*vec4(b,1.);
      if(min(p.w,q.w)<.01){gl_Position=vec4(2.,2.,2.,1.);return;}
      vec2 dir=(q.xy/q.w-p.xy/p.w)*screenSize*.5;
      span=max(.01,length(dir));
      vec2 along=dir/span, normal=vec2(-along.y,along.x);
      float t=uv.x;
      float side=uv.y*2.-1.;
      float bow=min(span,410.)*(phase>.5?1.:-1.)*(mode==1.?.036:.105+.045*cite);
      float offset=4.*t*(1.-t)*bow;
      vec4 pos=mix(p/p.w,q/q.w,t);
      if(mode==2.){
        // Parallel straight sections joined by a single 45-degree segment.
        float minor=min(abs(dir.x),abs(dir.y));
        vec2 diagonal=sign(dir)*minor;
        vec2 straight=dir-diagonal;
        float split=.38+.24*phase;
        vec2 path=straight*(min(4.*t,1.)*split+max(4.*t-3.,0.)*(1.-split))
                  +diagonal*clamp(t*2.-.5,0.,1.);
        pos.xy+=(path-t*dir+normal*side*9.)*2./screenSize;
      }else{
        pos.xy+=normal*2.*(offset+side*9.)/screenSize;
      }
      gl_Position=pos;
      coord=vec2(t,side*9.);
    }`,
    fragmentShader: `
    uniform float state,mode,cite,phase,time,weight,motion;
    uniform vec3 base,highlight;
    varying vec2 coord;
    varying float span;
    void main(){
      float t=coord.x, dist=abs(coord.y);
      float activePath=max(0.,state);
      float endDist=min(t,1.-t)*span;
      float edge=smoothstep(.0,min(span*.18,mode==1.?13.:26.),endDist);
      float w=.32+.27*weight+.29*activePath+.21*cite;
      float stroke=1.-smoothstep(w-.48,w+.48,dist);
      float dotPos=fract(time*.18+phase);
      float dx=(t-dotPos)*span;
      float alpha=.0;
      vec3 color=mix(base,highlight,activePath);
      if(mode==2.){
        float mark=abs(abs(t-.5)*span-.25*span);
        float collar=(1.-smoothstep(1.3,2.1,length(vec2(mark,dist))))*activePath;
        float focus=activePath*motion*step(abs(dx),4.);
        alpha=max(stroke*(.49+.21*weight+.3*activePath),max(focus*step(dist,1.5),collar));
        if(cite>.5 && activePath<.5)alpha*=mix(.32,1.,step(.22,fract(t*span/12.)));
      }else{
        float glow=exp(-dist*.56);
        float head=exp(-length(vec2(dx*.74,dist))*.41)*motion;
        float tail=exp(-abs(dx)*.038-dist*.92)*step(dx,0.)*motion;
        float hot=(head+tail*.47)*(.54+.46*activePath);
        if(mode==1.){
          alpha=stroke*(.25+.28*weight+.25*activePath)+glow*(.10+.18*activePath)+hot;
        }else{
          float tick=abs(fract(t*span/13.)-.5)*13.;
          float scale=step(dist,2.3)*step(tick,.64)*(.19+.34*activePath);
          float spark=exp(-abs(dx)*1.6-abs(dist)*.36)*motion;
          alpha=max(scale,stroke*(.41+.22*weight+.18*activePath))+glow*.21+hot+spark;
          color+=vec3(.23,.18,.09)*spark;
        }
        color=mix(color,vec3(1.,.98,.91),min(1.,hot));
      }
      gl_FragColor=vec4(color,clamp(alpha,0.,1.)*edge*(state<0.?(state< -1.5?.14:.54):1.));
      #include <colorspace_fragment>
    }`,
  });
  material.forceSinglePass = true;
  const mesh = new T.Mesh(
    new T.PlaneGeometry(1, 1, drafting ? 16 : 32, 1),
    material
  );
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  mesh.onBeforeRender = (renderer) => {
    renderer.getSize(uniforms.screenSize.value);
    const { selectedPairId } = focus.current;
    const id = focus.current.selectedNodeId || focus.current.hoveredNodeId;
    uniforms.state.value = selectedPairId
      ? selectedPairId === link.id
        ? 1
        : -1
      : !id
        ? focus.current.quietLinks
          ? -2
          : 0
        : id === from || id === to
          ? 1
          : -1;
    uniforms.time.value = reduced ? 0 : performance.now() / 1000;
  };
  return mesh;
}
