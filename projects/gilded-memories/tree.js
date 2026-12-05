"use strict";
// The model uses world-space branches, ornaments and mesh faces. The camera
// projects them into depth order; small needle sprays share raster textures.
const canvas = document.querySelector("#scene");
const ctx = canvas.getContext("2d", { alpha: false });
const TAU = Math.PI * 2;
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const byId = id => document.getElementById(id);
function generator(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
const random = generator(251206);
function surface(w, h = w) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}
function path(g, vertices, fill) {
  g.beginPath();
  g.moveTo(vertices[0][0], vertices[0][1]);
  for (let i = 1; i < vertices.length; i++) g.lineTo(vertices[i][0], vertices[i][1]);
  g.closePath();
  g.fillStyle = fill;
  g.fill();
}
function line(g, x, y, ex, ey, color, width) {
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(ex, ey);
  g.stroke();
}
function glow(g, x, y, radius, stops) {
  const gradient = g.createRadialGradient(x, y, 0, x, y, radius);
  for (const [offset, color] of stops) gradient.addColorStop(offset, color);
  g.fillStyle = gradient;
  g.fillRect(x-radius, y-radius, radius*2, radius*2);
}
const palettes = [
  {name:"经典鎏金", metals:[["#fff4cd","#dfae5a","#57340f"],["#f9dbbf","#ab302a","#330f17"],["#fdfcf2","#d5c8a3","#5e5845"]], wire:"#b29659", bulb:"255,196,96"},
  {name:"冰川银蓝", metals:[["#f3ffff","#99c5d8","#284e6b"],["#c9eafa","#50789e","#152a43"],["#ffffff","#cbd7d7","#54636a"]], wire:"#a0bfc9", bulb:"175,228,255"},
  {name:"玫瑰绯红", metals:[["#ffe9db","#cf8985","#65343c"],["#ffd9ce","#b6334c","#480f25"],["#fff5cc","#dab87f","#805039"]], wire:"#bc8d78", bulb:"255,179,148"}
];
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const state = { angle:.18, tilt:.12, zoom:1, spin:!reducedMotion, snow:!reducedMotion, theme:0 };
let width, height, density, cx, cy, unit, baseUnit, backdrop;
let ca, sa, ct, st, elapsed = 0, dirty = true;
const model = [];
const add = (kind, x, y, z, props) => model.push({kind,x,y,z,...props});
const v = (x,y,z) => ({x,y,z});
const radiusAt = y => 1.67 * Math.pow(clamp((4.72-y)/4.12,0,1),.82);
function polar(a, r, y) { return v(Math.cos(a)*r,y,Math.sin(a)*r); }
function spray(start, end, variety, shade, breadth) {
  add("spray",start.x,start.y,start.z,{
    dx:end.x-start.x,dy:end.y-start.y,dz:end.z-start.z,variety,shade,breadth
  });
}
function buildBranches() {
  for (let layer=0;layer<22;layer++) {
    const y=.53+layer*.193, radius=radiusAt(y);
    const count=Math.round(7+radius*8);
    const offset=random()*TAU;
    for (let j=0;j<count;j++) {
      const a=offset+(j+random()*.43)*TAU/count;
      const reach=radius*(.85+random()*.21), drop=.05+reach*(.16+random()*.13);
      const jitter=(random()-.5)*.14, tone=random()*.38;
      const branchPoint = t => polar(a+.07*Math.sin(t*3+j),reach*t,y+jitter-drop*t+.14*t*t*t);
      for(let k=0;k<7;k++) {
        const t=.10+k*.137, root=branchPoint(t);
        const length=(.14+reach*.26)*(1-.40*t)*(.85+random()*.35);
        for(const side of [-1,1]) {
          const heading=a+side*(.53+random()*.41);
          const end=v(root.x+Math.cos(heading)*length,root.y+length*(.09+random()*.46),root.z+Math.sin(heading)*length);
          spray(root,end,(j+k+(side+1))%5,tone+.12+.4*t,.17+length*.11);
        }
      }
      spray(branchPoint(.75),branchPoint(1.08),j%5,.63+tone,.17);
    }
  }
  for(let j=0;j<18;j++) {
    const y=4.47+random()*.25, a=random()*TAU;
    spray(polar(a,.01,y),polar(a,.045+random()*.09,y+.14+random()*.08),j%5,.75,.1);
  }
}
function needleTexture(variant, shade) {
  const c=surface(150,76), g=c.getContext("2d"), r=generator(6147+variant*733);
  const light=.43+shade*.17;
  function needle(x,y,ex,ey,level,thick) {
    const lum=(.48+r()*.71)*light*level;
    const base=[38+24*r(),74+26*r(),49+16*r()];
    const color="rgb("+base.map(n=>Math.round(n*lum)).join(",")+")";
    path(g,[[x,y-thick],[ex,ey],[x+1,y+thick]],color);
  }
  line(g,3,38,140,36,"#4b4932",1.8);
  for (let i=0;i<48;i++){
    const t=i/48, x=3+t*131;
    const spread=6+24*Math.sin((.13+t*.86)*Math.PI);
    for(const side of [-1,1]){
      const ex=x+(9+18*r())*(1-t*.65), ey=38+side*spread*(.55+r()*.51);
      needle(x,38,ex,ey,.91,1.65);
      // Secondary needles grow off each side shoot.
      for(let n=1;n<6;n++){
        const u=n/6, nx=x+(ex-x)*u,ny=38+(ey-38)*u;
        needle(nx,ny,nx+(5+r()*7)*(1-t*.34),ny+side*(1+r()*5),1.08,.76);
      }
    }
  }
  for(let i=0;i<38;i++){
    const x=5+r()*125;
    needle(x,37+(r()-.5)*6,x+8+r()*16,36+(r()-.5)*18,1.17,1);
  }
  return c;
}
const needles = Array.from({length:5},(_,i)=>Array.from({length:6},(_,j)=>needleTexture(i,j)));
function ballTexture(colors, ribbed) {
  const c=surface(96,114),g=c.getContext("2d"),x=48,y=62,r=44;
  const [hi,mid,dark]=colors;
  const grad=g.createRadialGradient(33,38,1,52,60,48);
  for(const [p,col] of [[0,hi],[.19,mid],[.48,mid],[.72,dark],[.86,dark],[1,mid]]) grad.addColorStop(p,col);
  g.fillStyle=grad;g.beginPath();g.arc(x,y,r,0,TAU);g.fill();
  g.save();g.clip();
  if (ribbed) {
    for(let k=-4;k<=4;k++){
      g.beginPath();g.moveTo(48,18);g.bezierCurveTo(48+k*14,40,48+k*14,84,48,106);
      g.strokeStyle="rgba(255,243,202,.22)";g.lineWidth=1.2;g.stroke();
    }
  }
  glow(g,32,38,15,[[0,"#ffffed"],[.18,hi],[1,"transparent"]]);
  g.fillStyle="#fffcdfd9";g.beginPath();g.ellipse(31,37,5.4,2.8,-.8,0,TAU);g.fill();
  g.restore();
  line(g,47,4,47,16,"#b5a27c",1.8);
  const cap=g.createLinearGradient(38,0,57,0);
  cap.addColorStop(0,"#785a32");cap.addColorStop(.37,"#f5df9a");cap.addColorStop(1,"#826341");
  g.fillStyle=cap;g.fillRect(39,13,18,8);
  return c;
}
const ornaments=palettes.map(p=>p.metals.map((m,i)=>ballTexture(m,i===0)));
const bulbs=palettes.map(p=>{
  const c=surface(60),g=c.getContext("2d");
  glow(g,30,30,30,[[0,"#fffde4"],[.09,"#fff8d5"],[.15,"rgba("+p.bulb+",.95)"],[.27,"rgba("+p.bulb+",.35)"],[.58,"rgba("+p.bulb+",.09)"],[1,"rgba("+p.bulb+",0)"]]);
  return c;
});
function decorations(){
  const steps=530;
  let previous;
  for(let i=0;i<=steps;i++){
    const t=i/steps, a=t*TAU*6.2+.6;
    const y=.64+3.95*t+.115*Math.cos(a*3+.4)*(1-.7*t);
    const p=polar(a,radiusAt(y)*1.055+.016,y);
    if(previous) add("wire",p.x,p.y,p.z,{end:previous});
    if(i%3===0) add("light",p.x,p.y,p.z,{size:.095+random()*.055,phase:random()*TAU});
    previous=p;
  }
  for(let row=0;row<9;row++) {
    const level=.69+row*.421, count=Math.round(3+radiusAt(level)*4.8), offset=random()*TAU;
    for(let i=0;i<count;i++){
      const a=offset+(i+random()*.42)*TAU/count, y=level+(random()-.5)*.21;
      const p=polar(a,radiusAt(y)*(.96+random()*.09),y);
      const n=random();
      add("ball",p.x,y,p.z,{size:(.059+random()*.054)*(1-.24*row/9),metal:n<.42?0:n<.81?1:2});
    }
  }
}
function face(points,material){
  const center=points.reduce((sum,p)=>v(sum.x+p.x,sum.y+p.y,sum.z+p.z),v(0,0,0));
  add("face",center.x/points.length,center.y/points.length,center.z/points.length,{points,material});
}
function topper(){
  const centerY=4.98,r=.315, points=[];
  for(let i=0;i<10;i++){
    const a=i*Math.PI/5, radius=i%2?r*.44:r;
    points.push(v(Math.sin(a)*radius,centerY+Math.cos(a)*radius,0));
  }
  for(const side of [-1,1]){
    const middle=v(0,centerY,side*.114);
    for(let i=0;i<10;i++)face([points[i],points[(i+1)%10],middle],["#e0ac55","#fff1b1","#a77232","#eacb7c","#ba873d","#f6db96","#94703b","#ffd98a","#b78643","#f6dda2"][(i+(side+1))%10]);
  }
}
// Gift wrapping is made from the same cuboids and ribbon faces as the boxes.
function present(x,z,w,d,h,turn,colors){
  const co=Math.cos(turn),si=Math.sin(turn), lift=.014;
  function point(u,y,b){return v(x+co*u-si*b,y+lift,z+si*u+co*b);}
  function box(w,d,h,base,shades){
    const corners=[[-w,-d],[w,-d],[w,d],[-w,d]].map(([a,b])=>[a/2,b/2]);
    const top=corners.map(([a,b])=>point(a,h+base,b));
    face(top,shades[0]);
    for(let i=0;i<4;i++){
      const j=(i+1)%4;
      face([point(corners[i][0],base,corners[i][1]),point(corners[j][0],base,corners[j][1]),top[j],top[i]],shades[1+i%2]);
    }
  }
  box(w,d,h,0,colors);
  box(w*1.035,d*1.035,.055,h-.05,colors);
  const band=["#e3c48a","#b69860","#9f7847"];
  box(w*.135,d*1.04,h+.008,0,band);box(w*1.04,d*.125,h+.012,0,band);
  for(const side of [-1,1]){
    let last;
    for(let i=0;i<=12;i++){
      const t=i/12,a=Math.PI*t;
      const u=side*(Math.sin(a)*w*.22),y=h+Math.sin(a)*.09+Math.sin(a*2)*.035;
      const curr=[point(u,y,-.017),point(u,y+.006,.017)];
      if(last)face([last[0],last[1],curr[1],curr[0]],i<7?"#e8c57f":"#a67c48");
      last=curr;
    }
  }
}
buildBranches();decorations();topper();
present(-1.1,.38,.57,.46,.34,-.19,["#a45244","#7c3934","#542a28"]);
present(-.83,.79,.37,.33,.48,.24,["#dfcaa1","#bfa780","#90785d"]);
present(.94,.68,.61,.44,.3,-.15,["#b98d66","#947052","#69503d"]);
present(1.25,.25,.34,.33,.47,.25,["#82605c","#683c3a","#4f2929"]);
present(.28,-1.04,.41,.42,.29,-.48,["#e1c5a0","#b39875","#ad8968"]);
const weather=Array.from({length:110},()=>({x:random(),y:random(),r:.4+random()**2*1.45,s:.014+random()*.038,phase:random()*TAU}));
// A loose second strand gives the garland a dusting of light between bulbs.
for (let i = 0; i < 930; i++) {
  const t = random(), angle = t * TAU * 6.2 + .6;
  const drift = (random() - .5) * (random() - .5);
  const y = .64 + 3.95*t + .115*Math.cos(angle*3+.4)*(1-.7*t) + drift*.55;
  const point = polar(angle, radiusAt(y)*1.09 + .045 + Math.abs(drift)*.32, y);
  add("spark", point.x, y, point.z, {size:.012+random()**3*.045, phase:random()*TAU});
}
const wishes = ["愿你所念，皆有回响。", "愿这个冬天，有人为你留一盏灯。", "愿平安与喜悦，常伴你左右。"];
const wishSparks = Array.from({length:150}, () => ({
  phase:random()*TAU, delay:random()*.48, reach:.65+random()*.78,
  size:.022+random()*.042
}));
let wishStart = -Infinity, wishIndex = 0, clearGreeting;
byId("wish").onclick = () => {
  wishStart = elapsed;
  byId("greeting").textContent = wishes[wishIndex++ % wishes.length];
  clearTimeout(clearGreeting);
  clearGreeting = setTimeout(() => { byId("greeting").textContent = ""; }, 6500);
  dirty = true;
};
function drawWish(age) {
  for (const spark of wishSparks) {
    const t = clamp((age-spark.delay)/2.5, 0, 1);
    if (t === 0 || t === 1) continue;
    const y = .35 + t*4.85, angle = spark.phase + t*4.9;
    const point = polar(angle, (1-t)**.76 * spark.reach * 1.75, y);
    const [x, screenY] = project(point.x, y, point.z);
    const size = Math.max(1, spark.size*unit);
    ctx.globalAlpha = Math.sin(t*Math.PI)**.55;
    ctx.drawImage(bulbs[state.theme], x-size, screenY-size, size*2, size*2);
  }
  ctx.globalAlpha = 1;
}
function paintBackdrop(){
  backdrop=surface(Math.round(width),Math.round(height));
  const g=backdrop.getContext("2d"),r=generator(86253);
  const halo=g.createRadialGradient(cx,height*.44,0,cx,height*.47,Math.max(width*.69,height*.84));
  halo.addColorStop(0,"#2c4939");halo.addColorStop(.32,"#19382d");halo.addColorStop(.72,"#0b211c");halo.addColorStop(1,"#061511");
  g.fillStyle=halo;g.fillRect(0,0,width,height);
  // Distant, layered fir silhouettes sit inside the mist.
  for(let band=0;band<3;band++){
    const floor=height*(.723+band*.077);
    for(let i=0;i<Math.ceil(width/10);i++){
      const x=r()*width,edge=Math.min(1,Math.abs(x/width-.55)*2.1+.23);
      const h=height*(.025+r()*.11)*edge*(1+band*.18),w=h*(.15+r()*.11);
      const y=floor+height*.025*Math.sin(x/width*11+band)+r()*height*.045;
      const points=[[x,y-h]];
      for(let side of [1,-1]){
        const branch=[];
        for(let k=1;k<12;k++){
          const t=k/11;
          branch.push([x+side*w*t*(.7+r()*.32),y-h+h*t],[x+side*w*t*.42,y-h+h*(t-.05)]);
        }
        points.push(...(side===1?branch:branch.reverse()));
      }
      path(g,points,["#1e372f","#172e27","#12271f"][band]);
    }
    const mist=g.createLinearGradient(0,floor-height*.032,0,floor+height*.095);
    mist.addColorStop(0,"#1b362b00");mist.addColorStop(.62,["#294236","#203a30","#193128"][band]);mist.addColorStop(1,"#172e26");
    g.fillStyle=mist;g.fillRect(0,floor-height*.032,width,height);
  }
  const lower=g.createLinearGradient(0,height*.77,0,height);
  lower.addColorStop(0,"#0b211800");lower.addColorStop(1,"#071710");
  g.fillStyle=lower;g.fillRect(0,0,width,height);
  for(let i=0;i<width*height*.00009;i++){
    const x=r()*width,y=r()*height*.72,sz=.35+r()*.66;
    g.fillStyle="rgba(240,225,187,"+(.12+r()*.45)+")";
    g.beginPath();g.arc(x,y,sz,0,TAU);g.fill();
    if(i%16===0){line(g,x-sz*3,y,x+sz*3,y,"#d6cda75c",.7);line(g,x,y-sz*3,x,y+sz*3,"#d6cda75c",.7);}
  }
}
function resize(){
  width=canvas.clientWidth;height=canvas.clientHeight;density=Math.min(devicePixelRatio||1,1.75);
  canvas.width=Math.round(width*density);canvas.height=Math.round(height*density);
  const portrait=width/height<=.8;
  const top=portrait?146:(height<530?53:89),bottom=portrait?138:(height<530?52:83);
  baseUnit=Math.min((height-top-bottom)/5.92,width*(portrait?.235:.145));
  cx=width*(portrait?.5:.655);
  cy=(top+height-bottom)/2+baseUnit*2.42;
  paintBackdrop();dirty=true;
}
function project(x,y,z){
  const side=x*ca+z*sa, depth=z*ca-x*sa;
  return [cx+side*unit,cy+(depth*st-y*ct)*unit];
}
function platform(){
  const radius=unit*1.91,ry=radius*st, floor=cy+unit*.10;
  ctx.save();ctx.translate(cx,floor+unit*.10);ctx.scale(1,.13);
  glow(ctx,0,0,radius*1.36,[[0,"#020d09dd"],[.75,"#04100ba6"],[1,"#04100b00"]]);ctx.restore();
  function disc(y,rx,ry,fill){ctx.fillStyle=fill;ctx.beginPath();ctx.ellipse(cx,y,rx,ry,0,0,TAU);ctx.fill();}
  const bronze=ctx.createLinearGradient(cx-radius,0,cx+radius,0);
  ["#403d2a","#a58b56","#ddc58e","#706142","#3f4030"].forEach((s,i)=>bronze.addColorStop(i/4,s));
  disc(floor+unit*.09,radius,ry,bronze);
  disc(floor+unit*.067,radius*1.006,ry,"#15261e");
  disc(floor+unit*.026,radius*1.008,ry,bronze);
  disc(floor+.1,radius*1.012,ry,"#324237");
  const snow=ctx.createRadialGradient(cx-unit*.6,cy-unit*.1,0,cx,cy,radius*1.2);
  snow.addColorStop(0,"#b1b4a0");snow.addColorStop(.61,"#8c9e8c");snow.addColorStop(1,"#566f61");
  disc(cy,radius*1.013,ry,snow);
  const dust=generator(7448);
  for(let i=0;i<240;i++){
    const a=dust()*TAU,r=Math.sqrt(dust())*radius;
    ctx.fillStyle=i%3?"#cfd0b62f":"#40564944";
    ctx.fillRect(cx+r*Math.cos(a),cy+st*r*Math.sin(a),.6+dust()*1.5,.65);
  }
  ctx.save();ctx.translate(cx,cy);ctx.scale(1,st);
  glow(ctx,0,0,radius*.91,[[0,"#14251cef"],[.65,"#203a2ba1"],[1,"#34443700"]]);ctx.restore();
  const trunk=ctx.createLinearGradient(cx-unit*.12,0,cx+unit*.12,0);
  trunk.addColorStop(0,"#574735");trunk.addColorStop(.44,"#69543c");trunk.addColorStop(1,"#2c2a20");
  ctx.fillStyle=trunk;ctx.fillRect(cx-unit*.107,cy-unit*.71,unit*.214,unit*.71);
}
function render(){
  ctx.setTransform(density,0,0,density,0,0);
  ctx.drawImage(backdrop,0,0,width,height);
  unit=baseUnit*state.zoom;ca=Math.cos(state.angle);sa=Math.sin(state.angle);
  ct=Math.cos(state.tilt);st=Math.sin(state.tilt);
  platform();
  const star=project(0,4.98,0), bloom=unit*.58;
  glow(ctx,star[0],star[1],bloom,[[0,"#ffe4a33b"],[.35,"#ffc56b17"],[1,"#ffb95700"]]);
  for (const m of model){
    const depth=m.z*ca-m.x*sa;
    m.sx=cx+(m.x*ca+m.z*sa)*unit;
    m.sy=cy+(depth*st-m.y*ct)*unit;
    m.depth=depth*ct+m.y*st;
    if(m.kind==="spray") m.depth+=(m.dz*ca-m.dx*sa)*.35;
  }
  model.sort((a,b)=>a.depth-b.depth);
  for(const m of model){
    const x=m.sx,y=m.sy;
    switch(m.kind){
      case "spray":{
        const dx=m.dx*ca+m.dz*sa,dz=m.dz*ca-m.dx*sa,dy=dz*st-m.dy*ct;
        const length=Math.max(.015,Math.hypot(dx,dy));
        const a=dx/length,b=dy/length;
        const shade=clamp(Math.round((m.shade+.15*m.z-.13*m.x)*4.6),0,5);
        const span=(length+Math.abs(dz)*.17)*unit, thick=(m.breadth+.22*Math.abs(dz))*unit;
        ctx.setTransform(a*density,b*density,-b*density,a*density,x*density,y*density);
        ctx.drawImage(needles[m.variety][shade],-span*.05,-thick*.5,span*1.1,thick);
        ctx.setTransform(density,0,0,density,0,0);
        break;
      }
      case "face":path(ctx,m.points.map(p=>project(p.x,p.y,p.z)),m.material);break;
      case "ball":{
        const r=m.size*unit;
        ctx.drawImage(ornaments[state.theme][m.metal],x-r*1.09,y-r*1.41,r*2.18,r*2.59);
        break;
      }
      case "wire":{
        const end=project(m.end.x,m.end.y,m.end.z);
        line(ctx,x,y,end[0],end[1],palettes[state.theme].wire,Math.max(.63,unit*.008));
        break;
      }
      case "light":{
        const radius=m.size*unit*(.92+.08*Math.sin(elapsed*.95+m.phase));
        ctx.drawImage(bulbs[state.theme],x-radius,y-radius,radius*2,radius*2);
        break;
      }
      case "spark":{
        const radius = Math.max(.85,unit*m.size*(.8+.2*Math.sin(elapsed+m.phase)));
        ctx.drawImage(bulbs[state.theme],x-radius,y-radius,radius*2,radius*2);
        break;
      }
    }
  }
  if(!reducedMotion && elapsed-wishStart<3) drawWish(elapsed-wishStart);
  if(state.snow){
    for(const f of weather){
      const x=((f.x+Math.sin(elapsed*.18+f.phase)*.015+elapsed*f.s*.12)%1+1)%1*width;
      const y=(f.y+elapsed*f.s*.43)%1*height;
      ctx.fillStyle="rgba(233,239,219,"+(.2+f.r*.19)+")";
      ctx.beginPath();ctx.arc(x,y,f.r,0,TAU);ctx.fill();
    }
  }
}
function pressed(id, active){byId(id).setAttribute("aria-pressed",String(active));}
for(const [id,key] of [["spin","spin"],["flakes","snow"]]){
  pressed(id,state[key]);
  byId(id).onclick=()=>{state[key]=!state[key];pressed(id,state[key]);dirty=true;};
}
for(const button of document.querySelectorAll(".swatch")){
  button.onclick=()=>{
    state.theme=Number(button.dataset.theme);byId("palette-name").textContent=palettes[state.theme].name;
    for(const b of document.querySelectorAll(".swatch")) b.setAttribute("aria-pressed",String(b===button));
    dirty=true;
  };
}
function zoomTo(value){
  state.zoom=clamp(value,.72,1.65);byId("scale").textContent=Math.round(state.zoom*100)+"%";
  byId("out").disabled=state.zoom<=.72;byId("in").disabled=state.zoom>=1.65;dirty=true;
}
byId("in").onclick=()=>zoomTo(state.zoom+.1);
byId("out").onclick=()=>zoomTo(state.zoom-.1);
canvas.addEventListener("wheel",e=>{e.preventDefault();zoomTo(state.zoom*Math.exp(-e.deltaY*.001));},{passive:false});
const fingers=new Map();
function separation(){const [p,q]=fingers.values();return Math.hypot(p.x-q.x,p.y-q.y);}
canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});};
canvas.onpointermove=e=>{
  const previous=fingers.get(e.pointerId);if(!previous)return;
  const oldDistance=fingers.size===2?separation():0;
  fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(oldDistance>0)zoomTo(state.zoom*separation()/oldDistance);
  else if(fingers.size===1){
    state.angle+=(e.clientX-previous.x)*.009;
    state.tilt=clamp(state.tilt+(e.clientY-previous.y)*.002,.08,.39);
  }
  dirty=true;
};
canvas.onlostpointercapture=canvas.onpointercancel=canvas.onpointerup=e=>fingers.delete(e.pointerId);
canvas.onkeydown=e=>{
  switch(e.key){
    case "ArrowLeft":state.angle-=.13;break;case "ArrowRight":state.angle+=.13;break;
    case "ArrowUp":state.tilt=clamp(state.tilt+.025,.08,.39);break;
    case "ArrowDown":state.tilt=clamp(state.tilt-.025,.08,.39);break;
    case "+":case "=":zoomTo(state.zoom+.1);break;case "-":zoomTo(state.zoom-.1);break;
    default:return;
  }
  e.preventDefault();dirty=true;
};
byId("full").hidden=!document.fullscreenEnabled;
byId("full").onclick=async()=>{
  try{
    if(document.fullscreenElement)await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  }catch{byId("full").title="当前浏览器限制了全屏，可使用 F11";}
};
document.addEventListener("fullscreenchange",()=>{
  byId("full").querySelector("span").textContent=document.fullscreenElement?"退出全屏":"全屏欣赏";
});
window.addEventListener("resize",resize);resize();
let lastFrame=0;
function animate(now){
  requestAnimationFrame(animate);
  if(document.hidden||now-lastFrame<30)return;
  const delta=Math.min((now-lastFrame)/1000,.085);lastFrame=now;
  if(!dirty&&!state.spin&&!state.snow&&(reducedMotion||elapsed-wishStart>=3))return;
  elapsed+=delta;
  if(state.spin&&!fingers.size)state.angle+=delta*.075;
  render();dirty=false;
}
render();requestAnimationFrame(animate);

// Package the same world coordinates for glTF editors. Needles use crossed
// textured planes and all baubles share a smooth sphere mesh per finish.
async function makeGlb(theme) {
  const palette=palettes[theme];
  const doc={asset:{version:"2.0",generator:"Noël Atelier"},scene:0,scenes:[{nodes:[0]}],
    nodes:[{name:"Silent Night",children:[]}],meshes:[],materials:[],accessors:[],bufferViews:[],buffers:[]};
  const chunks=[];
  let length=0;
  function view(data,target){
    const bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
    const index=doc.bufferViews.push({buffer:0,byteOffset:length,byteLength:bytes.length,...(target?{target}:{})})-1;
    const aligned=new Uint8Array((bytes.length+3)&~3);aligned.set(bytes);
    chunks.push(aligned);length+=aligned.length;return index;
  }
  function attribute(values,size){
    const data=new Float32Array(values), min=Array(size).fill(Infinity), max=Array(size).fill(-Infinity);
    data.forEach((value,i)=>{const j=i%size;min[j]=Math.min(min[j],value);max[j]=Math.max(max[j],value);});
    return doc.accessors.push({bufferView:view(data,34962),componentType:5126,count:data.length/size,type:"VEC"+size,min,max})-1;
  }
  const mats=new Map();
  function material(name,hex,metallic=0,extra={}){
    if(mats.has(name))return mats.get(name);
    const rgb=[1,3,5].map(i=>(parseInt(hex.slice(i,i+2),16)/255)**2.2);
    const idx=doc.materials.push({name,doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[...rgb,1],metallicFactor:metallic,roughnessFactor:metallic>.4?.27:.72},...extra})-1;
    mats.set(name,idx);return idx;
  }
  function node(data){doc.nodes[0].children.push(doc.nodes.push(data)-1);}
  const groups=new Map();
  function geometry(id){
    if(!groups.has(id))groups.set(id,{pos:[],normal:[],uv:[]});
    return groups.get(id);
  }
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const normalized=a=>a.map(n=>n/(Math.hypot(...a)||1));
  const difference=(a,b)=>a.map((n,i)=>n-b[i]);
  function polygon(id,pts,uv){
    const group=geometry(id),normal=normalized(cross(difference(pts[1],pts[0]),difference(pts[2],pts[0])));
    for(let i=2;i<pts.length;i++)for(const j of [0,i-1,i]){
      group.pos.push(...pts[j]);group.normal.push(...normal);
      if(uv)group.uv.push(...uv[j]);
    }
  }
  function cylinder(id,start,end,radius,n){
    const axis=normalized(difference(end,start));
    const side=normalized(cross(axis,Math.abs(axis[1])>.9?[0,0,1]:[0,1,0]));
    const up=cross(axis,side);
    const ring=p=>Array.from({length:n},(_,j)=>p.map((k,i)=>k+radius*(Math.cos(j*TAU/n)*side[i]+Math.sin(j*TAU/n)*up[i])));
    const bottom=ring(start),top=ring(end);
    polygon(id,top);polygon(id,[...bottom].reverse());
    for(let i=0;i<n;i++){const j=(i+1)%n;polygon(id,[bottom[i],bottom[j],top[j],top[i]]);}
  }
  function mesh(id,g){
    const attributes={POSITION:attribute(g.pos,3),NORMAL:attribute(g.normal,3)};
    if(g.uv.length)attributes.TEXCOORD_0=attribute(g.uv,2);
    return doc.meshes.push({name:doc.materials[id].name,primitives:[{attributes,material:id}]})-1;
  }
  const spheres=new Map();
  function sphere(id,m,r){
    if(!spheres.has(id)){
      const g={pos:[],normal:[],uv:[]};
      const point=(a,b)=>[Math.sin(b)*Math.cos(a),Math.cos(b),Math.sin(b)*Math.sin(a)];
      for(let j=0;j<12;j++)for(let i=0;i<20;i++){
        const a=i*TAU/20,b=j*Math.PI/12;
        const p=point(a,b),q=point(a+TAU/20,b),s=point(a,b+Math.PI/12),t=point(a+TAU/20,b+Math.PI/12);
        const triangle=[];
        if(j>0)triangle.push(p,q,s);if(j<11)triangle.push(s,q,t);
        for(const vertex of triangle){g.pos.push(...vertex);g.normal.push(...vertex);}
      }
      spheres.set(id,mesh(id,g));
    }
    node({name:doc.materials[id].name,mesh:spheres.get(id),translation:[m.x,m.y,m.z],scale:[r,r,r]});
  }
  const tex=await new Promise(resolve=>needles[2][5].toBlob(resolve,"image/png"));
  doc.images=[{bufferView:view(new Uint8Array(await tex.arrayBuffer())),mimeType:"image/png"}];
  doc.textures=[{source:0}];
  const foliage=material("Fir needles","#ffffff",0,{alphaMode:"MASK",alphaCutoff:.22});
  doc.materials[foliage].pbrMetallicRoughness.baseColorTexture={index:0};
  const wire=material("Garland",palette.wire,.65),cap=material("Brass","#cfaa6b",.73);
  const light=material("Fairy lights","#fff3ce",0,{emissiveFactor:palette.bulb.split(",").map(n=>Number(n)/255)});
  const metal=palette.metals.map((m,i)=>material("Bauble "+(i+1),m[1],.67));
  for(const m of model){
    const p=[m.x,m.y,m.z];
    if(m.kind==="spray"){
      const d=[m.dx,m.dy,m.dz], side=normalized(cross(d,[0,1,0]));
      for(const axis of [side,normalized(cross(side,d))]){
        const w=m.breadth*.55;
        const points=[[0,-1],[1,-1],[1,1],[0,1]].map(([t,s])=>p.map((n,i)=>n+d[i]*t+s*w*axis[i]));
        polygon(foliage,points,[[0,0],[1,0],[1,1],[0,1]]);
      }
    }else if(m.kind==="wire"){
      cylinder(wire,p,[m.end.x,m.end.y,m.end.z],.004,4);
    }else if(m.kind==="face"){
      polygon(material("Finish "+m.material,m.material,m.y>4.6?.65:.16),m.points.map(q=>[q.x,q.y,q.z]));
    }else if(m.kind==="ball"){
      sphere(metal[m.metal],m,m.size);
      cylinder(cap,[m.x,m.y+m.size*.95,m.z],[m.x,m.y+m.size*1.14,m.z],m.size*.20,8);
    }else if(m.kind==="light")sphere(light,m,.018);
  }
  cylinder(material("Trunk","#5d4631"),[0,0,0],[0,4.65,0],.097,12);
  cylinder(material("Snow","#c3cbbd"),[0,-.032,0],[0,0,0],1.929,96);
  cylinder(cap,[0,-.18,0],[0,-.03,0],1.91,96);
  cylinder(material("Plinth","#22382c"),[0,-.155,0],[0,-.058,0],1.915,96);
  for(const [id,g] of groups)node({name:doc.materials[id].name,mesh:mesh(id,g)});
  doc.buffers.push({byteLength:length});
  const json=new TextEncoder().encode(JSON.stringify(doc));
  const padded=new Uint8Array((json.length+3)&~3);padded.fill(32);padded.set(json);
  const total=28+padded.length+length;
  return new Blob([new Uint32Array([0x46546c67,2,total,padded.length,0x4e4f534a]),padded,
    new Uint32Array([length,0x004e4942]),...chunks],{type:"model/gltf-binary"});
}
byId("download").onclick=async()=>{
  const button=byId("download"),theme=state.theme;
  button.disabled=true;
  try{
    const url=URL.createObjectURL(await makeGlb(theme)),a=document.createElement("a");
    a.href=url;a.download="Silent Night - "+palettes[theme].name+".glb";a.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }finally{button.disabled=false;}
};
