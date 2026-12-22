'use strict';
/* Движок сканера: поиск краёв листа, выравнивание перспективы, фильтры, сборка PDF и Word.
   Без зависимостей. Подключается и на странице, и как Web Worker (см. конец файла). */
(root=>{
const clamp=(v,a,b)=>v<a?a:v>b?b:v;

/* ---------- геометрия ---------- */
/* Гомография: единичный квадрат (u вправо, v вниз) -> четырёхугольник ЛВ, ПВ, ПН, ЛН */
function homography([p0,p1,p2,p3]){
 const dx1=p1[0]-p2[0],dx2=p3[0]-p2[0],sx=p0[0]-p1[0]+p2[0]-p3[0],dy1=p1[1]-p2[1],dy2=p3[1]-p2[1],sy=p0[1]-p1[1]+p2[1]-p3[1];
 const den=dx1*dy2-dx2*dy1||1e-9,g=(sx*dy2-dx2*sy)/den,h=(dx1*sy-sx*dy1)/den;
 return [p1[0]-p0[0]+g*p1[0],p3[0]-p0[0]+h*p3[0],p0[0],p1[1]-p0[1]+g*p1[1],p3[1]-p0[1]+h*p3[1],p0[1],g,h];
}
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
/* Настоящее отношение ширины к высоте листа, снятого под углом */
function aspect(q,w,h){
 const simple=(dist(q[0],q[1])+dist(q[3],q[2]))/Math.max(1,dist(q[0],q[3])+dist(q[1],q[2]));
 const c=q.map(p=>[p[0]-w/2,p[1]-h/2,1]),m1=c[0],m2=c[1],m4=c[2],m3=c[3];
 const X=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],D=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
 const k2=D(X(m1,m4),m3)/D(X(m2,m4),m3),k3=D(X(m1,m4),m2)/D(X(m3,m4),m2);
 const n2=m2.map((v,i)=>k2*v-m1[i]),n3=m3.map((v,i)=>k3*v-m1[i]),L=Math.max(w,h);
 let f2=-(n2[0]*n3[0]+n2[1]*n3[1])/(n2[2]*n3[2]);
 if(!(f2>(.5*L)**2&&f2<(2.5*L)**2))f2=(.78*L)**2; /* по снимку фокус не определить: берём типичный для телефона */
 const r=Math.sqrt(((n2[0]**2+n2[1]**2)/f2+n2[2]**2)/((n3[0]**2+n3[1]**2)/f2+n3[2]**2));
 let a=isFinite(r)&&r>0?clamp(r,simple*.7,simple*1.43):simple;
 for(const s of [Math.SQRT1_2,Math.SQRT2,1.586,1/1.586])if(Math.abs(a/s-1)<.04)a=s; /* A4 и пластиковая карта */
 return a;
}
function outSize(q,w,h,max){
 const a=aspect(q,w,h),W=Math.max(dist(q[0],q[1]),dist(q[3],q[2])),H=Math.max(dist(q[0],q[3]),dist(q[1],q[2]));
 let ow=Math.max(W,H*a),oh=ow/a;const k=Math.min(1,max/Math.max(ow,oh));
 return [Math.max(8,Math.round(ow*k)),Math.max(8,Math.round(oh*k))];
}
const isFull=q=>q.every((p,i)=>Math.abs(p[0]-[0,1,1,0][i])<.002&&Math.abs(p[1]-[0,0,1,1][i])<.002);
/* q в долях 0..1; rot — число поворотов на 90° по часовой */
function warp(img,qn,rot,max){
 const {data:s,width:w,height:h}=img,q=qn.map(p=>[p[0]*w,p[1]*h]);
 let W,H;
 if(isFull(qn)){const k=Math.min(1,max/Math.max(w,h));W=Math.round(w*k);H=Math.round(h*k)}else [W,H]=outSize(q,w,h,max);
 const ins=isFull(qn)?0:.003,m=homography(q),odd=rot&1,ow=odd?H:W,oh=odd?W:H,o=new Uint8ClampedArray(ow*oh*4);
 for(let y=0;y<H;y++)for(let x=0,v=ins+(1-2*ins)*(y+.5)/H;x<W;x++){
  const u=ins+(1-2*ins)*(x+.5)/W,d=m[6]*u+m[7]*v+1;
  let fx=(m[0]*u+m[1]*v+m[2])/d-.5,fy=(m[3]*u+m[4]*v+m[5])/d-.5;
  fx=fx<0?0:fx>w-1.001?w-1.001:fx;fy=fy<0?0:fy>h-1.001?h-1.001:fy;
  const x0=fx|0,y0=fy|0,ax=fx-x0,ay=fy-y0,i=(y0*w+x0)*4,j=i+w*4,a=(1-ax)*(1-ay),b=ax*(1-ay),c=(1-ax)*ay,e=ax*ay;
  let X=x,Y=y;if(rot===1){X=H-1-y;Y=x}else if(rot===2){X=W-1-x;Y=H-1-y}else if(rot===3){X=y;Y=W-1-x}
  const t=(Y*ow+X)*4;
  o[t]=s[i]*a+s[i+4]*b+s[j]*c+s[j+4]*e;o[t+1]=s[i+1]*a+s[i+5]*b+s[j+1]*c+s[j+5]*e;o[t+2]=s[i+2]*a+s[i+6]*b+s[j+2]*c+s[j+6]*e;o[t+3]=255;
 }
 return {data:o,width:ow,height:oh};
}

/* ---------- поиск листа ---------- */
function shrink(img,max){
 const {data:s,width:w,height:h}=img,k=Math.max(1,Math.max(w,h)/max),W=Math.max(1,Math.round(w/k)),H=Math.max(1,Math.round(h/k));
 const ch=[new Float32Array(W*H),new Float32Array(W*H),new Float32Array(W*H)];
 for(let y=0;y<H;y++){const y0=Math.floor(y*h/H),y1=Math.max(y0+1,Math.floor((y+1)*h/H));
  for(let x=0;x<W;x++){const x0=Math.floor(x*w/W),x1=Math.max(x0+1,Math.floor((x+1)*w/W));let r=0,g=0,b=0,n=0;
   for(let j=y0;j<y1;j++)for(let i=x0;i<x1;i++){const p=(j*w+i)*4;r+=s[p];g+=s[p+1];b+=s[p+2];n++}
   const t=y*W+x;ch[0][t]=r/n;ch[1][t]=g/n;ch[2][t]=b/n}}
 return {ch,W,H};
}
function line1(a,W,H,r,horiz,fn){ /* скользящий максимум/минимум/среднее */
 const o=new Float32Array(a.length),N=horiz?W:H,M=horiz?H:W,st=horiz?1:W,sm=horiz?W:1;
 for(let m=0;m<M;m++)for(let n=0;n<N;n++){let v=fn===2?0:a[m*sm+n*st],c=0;
  for(let k=Math.max(0,n-r),e=Math.min(N-1,n+r);k<=e;k++){const q=a[m*sm+k*st];if(fn===0){if(q>v)v=q}else if(fn===1){if(q<v)v=q}else{v+=q;c++}}
  o[m*sm+n*st]=fn===2?v/c:v}
 return o;
}
const both=(a,W,H,r,fn)=>line1(line1(a,W,H,r,true,fn),W,H,r,false,fn);
/* Градиент по самому контрастному каналу; close>0 сначала стирает тонкий тёмный текст */
function gradient({ch,W,H},close){
 const gx=new Float32Array(W*H),gy=new Float32Array(W*H),mg=new Float32Array(W*H);
 for(let a of ch){
  if(close)a=both(both(a,W,H,close,0),W,H,close,1);
  a=both(a,W,H,1,2);
  for(let y=1;y<H-1;y++)for(let x=1;x<W-1;x++){const i=y*W+x;
   const dx=a[i+1]*2+a[i+1-W]+a[i+1+W]-a[i-1]*2-a[i-1-W]-a[i-1+W],dy=a[i+W]*2+a[i+W-1]+a[i+W+1]-a[i-W]*2-a[i-W-1]-a[i-W+1],m=Math.hypot(dx,dy);
   if(m>mg[i]){mg[i]=m;gx[i]=dx;gy[i]=dy}}
 }
 return {gx,gy,mg,W,H};
}
const cross2=(a,b)=>{const d=a.c*b.s-a.s*b.c;return Math.abs(d)<1e-6?null:[(a.r*b.s-b.r*a.s)/d,(a.c*b.r-b.c*a.r)/d]};
function order(p){
 const cx=(p[0][0]+p[1][0]+p[2][0]+p[3][0])/4,cy=(p[0][1]+p[1][1]+p[2][1]+p[3][1])/4;
 const s=p.slice().sort((a,b)=>Math.atan2(a[1]-cy,a[0]-cx)-Math.atan2(b[1]-cy,b[0]-cx));
 let k=0;for(let i=1;i<4;i++)if(s[i][0]+s[i][1]<s[k][0]+s[k][1])k=i;
 return [0,1,2,3].map(i=>s[(k+i)%4]);
}
const area=q=>Math.abs(q.reduce((s,p,i)=>{const n=q[(i+1)%4];return s+p[0]*n[1]-n[0]*p[1]},0))/2;
const convex=q=>{let s=0;for(let i=0;i<4;i++){const a=q[i],b=q[(i+1)%4],c=q[(i+2)%4],z=(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]);if(!z||(s&&Math.sign(z)!==s))return false;s=Math.sign(z)}return true};

function findLines(g){
 const {gx,gy,mg,W,H}=g,R=Math.ceil(Math.hypot(W,H)),NT=180,NR=2*R+1,acc=new Float32Array(NT*NR);
 const v=[];for(let i=0;i<mg.length;i+=3)v.push(mg[i]);v.sort((a,b)=>a-b);
 const thr=Math.max(14,Math.min(60,v[v.length*.88|0]));
 const co=[],si=[];for(let t=0;t<NT;t++){co.push(Math.cos(t*2*Math.PI/NT));si.push(Math.sin(t*2*Math.PI/NT))}
 const ex=[];
 for(let y=2;y<H-2;y++)for(let x=2;x<W-2;x++){const i=y*W+x,m=mg[i];if(m<thr)continue;
  const ux=gx[i]/m,uy=gy[i]/m,ax=Math.round(ux),ay=Math.round(uy);
  if(mg[i+ax+ay*W]>m||mg[i-ax-ay*W]>m)continue; /* только гребни */
  ex.push(i);
  const t0=Math.round(Math.atan2(uy,ux)/(2*Math.PI)*NT),wt=Math.min(m,120)/120*.5+.5;
  for(let k=-3;k<=3;k++){const t=(t0+k+NT*2)%NT,r=x*co[t]+y*si[t]+R,r0=r|0,f=r-r0;acc[t*NR+r0]+=wt*(1-f);acc[t*NR+r0+1]+=wt*f}}
 const ls=[],minV=.14*Math.min(W,H);
 for(let n=0;n<26;n++){
  let b=0,bi=-1;for(let i=1;i<acc.length-1;i++){const q=acc[i]+.5*(acc[i-1]+acc[i+1]);if(q>b){b=q;bi=i}}
  if(b<minV)break;
  const t=Math.floor(bi/NR),r=bi-t*NR;ls.push({t,c:co[t],s:si[t],r:r-R,v:b});
  for(let k=-4;k<=4;k++){const tt=(t+k+NT)%NT;for(let j=Math.max(0,r-6);j<=Math.min(NR-1,r+6);j++)acc[tt*NR+j]=0}
 }
 /* вдоль каждой прямой: где под ней действительно есть край той же полярности */
 for(const l of ls){const p=l.p=new Float32Array(2*R+2);
  for(let k=-R;k<=R;k++){const x=l.r*l.c-k*l.s,y=l.r*l.s+k*l.c;let ok=0;
   if(x>=0&&y>=0&&x<W&&y<H)for(let d=-2;d<=2&&!ok;d++){const X=Math.round(x+d*l.c),Y=Math.round(y+d*l.s);
    if(X>0&&Y>0&&X<W-1&&Y<H-1){const i=Y*W+X;if(mg[i]>thr*.6&&gx[i]*l.c+gy[i]*l.s>.86*mg[i])ok=1}}
   p[k+R+1]=p[k+R]+ok}}
 return {ls,R,thr};
}
function support(l,a,b,R){let u=-a[0]*l.s+a[1]*l.c,v=-b[0]*l.s+b[1]*l.c;if(u>v)[u,v]=[v,u];const i=clamp(Math.round(u)+R,0,2*R),j=clamp(Math.round(v)+R,0,2*R);return (l.p[j+1]-l.p[i])/Math.max(1,j-i+1)}

/* edges: лист не влез в кадр — недостающие стороны (не больше двух) берём по границе кадра */
function bestQuad(g,edges){
 const {W,H}=g,{ls,R}=findLines(g),pairs=[];
 if(edges)for(const [c,s,r] of [[1,0,1],[-1,0,2-W],[0,1,1],[0,-1,2-H]])ls.push({c,s,r,b:1,p:Float32Array.from({length:2*R+2},(_,k)=>k*.55)});
 for(let i=0;i<ls.length;i++)for(let j=i+1;j<ls.length;j++)if(Math.abs(ls[i].c*ls[j].c+ls[i].s*ls[j].s)>.8)pairs.push([ls[i],ls[j]]);
 let best=null,bs=0;const mx=W*.04,my=H*.04,S=W*H;
 for(let i=0;i<pairs.length;i++)for(let j=i+1;j<pairs.length;j++){
  const [a,b]=pairs[i],[c,d]=pairs[j];if(a===c||a===d||b===c||b===d)continue;
  if((a.b||0)+(b.b||0)+(c.b||0)+(d.b||0)>2)continue;
  if(Math.abs(a.c*c.c+a.s*c.s)>.72||Math.abs(b.c*d.c+b.s*d.s)>.72)continue;
  const P=[cross2(a,c),cross2(c,b),cross2(b,d),cross2(d,a)];
  if(P.some(p=>!p||p[0]<-mx||p[1]<-my||p[0]>W+mx||p[1]>H+my)||!convex(P))continue;
  const A=area(P)/S;if(A<.08)continue;
  const L=[a,c,b,d],cx=(P[0][0]+P[1][0]+P[2][0]+P[3][0])/4,cy=(P[0][1]+P[1][1]+P[2][1]+P[3][1])/4;
  /* сторона a лежит между P[3] и P[0], c — P[0]..P[1], b — P[1]..P[2], d — P[2]..P[3] */
  let sum=0,mn=1,inw=0;
  for(let k=0;k<4;k++){const e=support(L[k],P[(k+3)%4],P[k],R);sum+=e;if(e<mn)mn=e;if(cx*L[k].c+cy*L[k].s>L[k].r)inw++}
  if(mn<.3)continue;
  const sc=(sum/4*.6+mn*.4)*Math.pow(A,.35)*(inw===4?1:inw===0?.96:.78);
  if(sc>bs){bs=sc;best={P,L,conf:sum/4*.6+mn*.4,cut:L.some(l=>l.b)}}
 }
 return best;
}
/* Уточнение сторон на более крупной картинке */
function refine(best,sm,big){
 const k=big.W/sm.W,r=Math.ceil(k*2.2)+1,{gx,gy,mg,W,H}=big,ls=[];
 for(let i=0;i<4;i++){const l=best.L[i],a=best.P[(i+3)%4],b=best.P[i],pts=[];
  for(let n=0;n<70;n++){const t=.05+.9*n/69,x=(a[0]+(b[0]-a[0])*t+.5)*k-.5,y=(a[1]+(b[1]-a[1])*t+.5)*k-.5;let bv=0,bx,by;
   for(let d=-r;d<=r;d++){const X=x+d*l.c,Y=y+d*l.s,xi=Math.round(X),yi=Math.round(Y);if(xi<1||yi<1||xi>=W-1||yi>=H-1)continue;const j=yi*W+xi,v=(gx[j]*l.c+gy[j]*l.s)*(1-.3*Math.abs(d)/r);if(v>bv&&v>mg[j]*.6){bv=v;bx=X;by=Y}}
   if(bv>10)pts.push([bx,by])}
  let fit=null,use=l.b?[]:pts;
  for(let it=0;it<4&&use.length>=12;it++){let mx=0,my=0;for(const p of use){mx+=p[0];my+=p[1]}mx/=use.length;my/=use.length;let xx=0,xy=0,yy=0;for(const p of use){const u=p[0]-mx,v=p[1]-my;xx+=u*u;xy+=u*v;yy+=v*v}
   const th=.5*Math.atan2(2*xy,xx-yy);fit={c:-Math.sin(th),s:Math.cos(th)};fit.r=mx*fit.c+my*fit.s;
   const e=pts.map(p=>Math.abs(p[0]*fit.c+p[1]*fit.s-fit.r)),so=e.slice().sort((x,y)=>x-y),lim=Math.max(1,so[so.length>>1]*2);use=pts.filter((_,q)=>e[q]<=lim)}
  if(!fit||Math.abs(fit.c*l.c+fit.s*l.s)<.985)fit={c:l.c,s:l.s,r:l.r*k+(k-1)/2*(l.c+l.s)};
  /* помятый край идёт волной: сдвигаем прямую внутрь листа, чтобы в скан не попала полоска стола */
  if(!l.b){const cx=(best.P[0][0]+best.P[1][0]+best.P[2][0]+best.P[3][0])/4*k,cy=(best.P[0][1]+best.P[1][1]+best.P[2][1]+best.P[3][1])/4*k,sg=cx*fit.c+cy*fit.s>fit.r?1:-1,lim=.012*Math.max(W,H);
   const e=pts.map(p=>(p[0]*fit.c+p[1]*fit.s-fit.r)*sg).filter(v=>Math.abs(v)<lim).sort((x,y)=>x-y);if(e.length>20)fit.r+=sg*Math.max(0,e[e.length*.92|0])}
  ls.push(fit);
 }
 return [0,1,2,3].map(i=>{const o=[(best.P[i][0]+.5)*k-.5,(best.P[i][1]+.5)*k-.5],p=cross2(ls[i],ls[(i+1)%4]);return p&&dist(p,o)<r*3?p:o});
}
/* -> {quad:[ЛВ,ПВ,ПН,ЛН] в долях, conf:0..1}; если лист не найден — весь кадр и conf 0 */
function detect(img,fast){
 const none={quad:[[0,0],[1,0],[1,1],[0,1]],conf:0};
 if(img.width<40||img.height<40)return none;
 const sm=shrink(img,fast?220:320),cl=fast?2:3;
 let g=gradient(sm,cl),b=bestQuad(g);
 /* если уверенности мало: без стирания текста, затем с более сильным стиранием линий бланка, затем лист, выходящий за кадр */
 if(!b||b.conf<.6){const g2=gradient(sm,0),b2=bestQuad(g2);if(b2&&(!b||b2.conf>b.conf+.1))b=b2;
  if(!fast&&(!b||b.conf<.6)){const b3=bestQuad(gradient(sm,6));if(b3&&(!b||b3.conf>b.conf+.1))b=b3}
  if(!b||b.conf<.6){const b4=bestQuad(g,true);if(b4&&b4.cut&&b4.conf>.6&&(!b||b4.conf>b.conf+.1))b=b4}}
 if(!b||b.conf<.45)return none;
 let P=b.P,W=sm.W,H=sm.H;
 if(!fast&&Math.max(img.width,img.height)>400){const bg=gradient(shrink(img,1000),0);P=refine(b,sm,bg);W=bg.W;H=bg.H}
 const q=order(P).map(p=>[clamp((p[0]+.5)/W,0,1),clamp((p[1]+.5)/H,0,1)]);
 return convex(q)?{quad:q,conf:b.conf,cut:!!b.cut}:none;
}

/* ---------- фильтры ---------- */
/* Карта освещённости: цвет «бумаги» в каждой клетке */
function paper(d,w,h){
 const cs=Math.max(8,Math.round(Math.max(w,h)/44)),gw=Math.ceil(w/cs),gh=Math.ceil(h/cs),st=Math.max(1,cs>>4);
 let G=[0,1,2,3].map(()=>new Float32Array(gw*gh));
 for(let gy=0;gy<gh;gy++)for(let gx=0;gx<gw;gx++){
  const hs=new Uint32Array(64),x1=Math.min(w,(gx+1)*cs),y1=Math.min(h,(gy+1)*cs);let n=0;
  for(let y=gy*cs;y<y1;y+=st)for(let x=gx*cs;x<x1;x+=st){const i=(y*w+x)*4;hs[(d[i]*77+d[i+1]*150+d[i+2]*29)>>10]++;n++}
  let c=0,t=63;for(;t>0;t--){c+=hs[t];if(c>=n*.25)break}
  let r=0,g=0,b=0,m=0;
  for(let y=gy*cs;y<y1;y+=st)for(let x=gx*cs;x<x1;x+=st){const i=(y*w+x)*4;if((d[i]*77+d[i+1]*150+d[i+2]*29)>>10>=t){r+=d[i];g+=d[i+1];b+=d[i+2];m++}}
  const k=gy*gw+gx;G[0][k]=r/m;G[1][k]=g/m;G[2][k]=b/m;G[3][k]=(r*.3+g*.59+b*.11)/m;
 }
 const so=Array.from(G[3]).sort((a,b)=>a-b),pl=Math.max(40,so[so.length*.85|0]);
 /* тёмные клетки (фото, плашки, крупный текст) берут свет у соседей, чтобы не выцветать */
 for(let it=0;it<10;it++){const N=G.map(a=>a.slice());
  for(let y=0;y<gh;y++)for(let x=0;x<gw;x++){const k=y*gw+x;let bk=k;
   for(let j=Math.max(0,y-1);j<=Math.min(gh-1,y+1);j++)for(let i=Math.max(0,x-1);i<=Math.min(gw-1,x+1);i++){const q=j*gw+i;if(G[3][q]>G[3][bk])bk=q}
   if(G[3][k]<.6*G[3][bk])for(let c=0;c<4;c++)N[c][k]=G[c][bk]}
  G=N}
 for(let k=0;k<gw*gh;k++)if(G[3][k]<.45*pl){const f=.45*pl/Math.max(1,G[3][k]);for(let c=0;c<4;c++)G[c][k]*=f}
 G=G.map(a=>both(a,gw,gh,1,2));
 return {G,gw,gh,cs};
}
function flatten(img,lut,sat){
 const {data:d,width:w,height:h}=img,{G,gw,gh,cs}=paper(d,w,h),o=new Uint8ClampedArray(d.length),X=new Int32Array(w),F=new Float32Array(w);
 for(let x=0;x<w;x++){const f=clamp((x+.5)/cs-.5,0,gw-1);X[x]=Math.min(f|0,Math.max(0,gw-2));F[x]=gw>1?f-X[x]:0}
 const dx=gw>1?1:0,dy=gh>1?gw:0;
 for(let y=0;y<h;y++){const f=clamp((y+.5)/cs-.5,0,gh-1),Y=Math.min(f|0,Math.max(0,gh-2)),ay=gh>1?f-Y:0;
  for(let x=0;x<w;x++){const k=Y*gw+X[x],ax=F[x],i=(y*w+x)*4;let c0=0,c1=0,c2=0;
   for(let c=0;c<3;c++){const g=G[c],b=(g[k]*(1-ax)+g[k+dx]*ax)*(1-ay)+(g[k+dy]*(1-ax)+g[k+dy+dx]*ax)*ay;let v=d[i+c]*255/(b||1);v=lut[v>255?255:v|0];if(c===0)c0=v;else if(c===1)c1=v;else c2=v}
   if(sat!==1){const l=c0*.3+c1*.59+c2*.11;c0=l+(c0-l)*sat;c1=l+(c1-l)*sat;c2=l+(c2-l)*sat}
   o[i]=c0;o[i+1]=c1;o[i+2]=c2;o[i+3]=255}}
 return {data:o,width:w,height:h};
}
const curve=(lo,hi,g)=>Uint8ClampedArray.from({length:256},(_,i)=>255*Math.pow(clamp((i/255-lo)/(hi-lo),0,1),g));
function bw(img){
 const f=flatten(img,curve(0,1,1),0),{data:d,width:w,height:h}=f,I=new Uint32Array((w+1)*(h+1)),r=Math.max(6,Math.round(Math.max(w,h)/70));
 for(let y=0;y<h;y++){let s=0;for(let x=0;x<w;x++){s+=d[(y*w+x)*4];I[(y+1)*(w+1)+x+1]=I[y*(w+1)+x+1]+s}}
 for(let y=0;y<h;y++){const y0=Math.max(0,y-r),y1=Math.min(h,y+r+1);for(let x=0;x<w;x++){const x0=Math.max(0,x-r),x1=Math.min(w,x+r+1);
  const m=(I[y1*(w+1)+x1]-I[y0*(w+1)+x1]-I[y1*(w+1)+x0]+I[y0*(w+1)+x0])/((y1-y0)*(x1-x0)),i=(y*w+x)*4,t=Math.max(m*.86,95);
  d[i]=d[i+1]=d[i+2]=(d[i]-t)*7+128}}
 return f;
}
/* Лёгкая резкость по яркости: буквы чётче, цвет не меняется; порог не даёт усилить шум бумаги */
function sharp(img,k){
 const {data:d,width:w,height:h}=img;let a=new Float32Array(w),b=new Float32Array(w),c=new Float32Array(w);
 const row=(o,y)=>{for(let x=0,i=y*w*4;x<w;x++,i+=4)o[x]=d[i]*.3+d[i+1]*.59+d[i+2]*.11;return o};
 row(a,0);row(b,0);
 for(let y=0;y<h;y++){row(c,Math.min(h-1,y+1));
  for(let x=1;x<w-1;x++){const v=b[x]*4-a[x]-c[x]-b[x-1]-b[x+1];if(v>12||v<-12){const i=(y*w+x)*4,e=v*k*.5;d[i]+=e;d[i+1]+=e;d[i+2]+=e}}
  const t=a;a=b;b=c;c=t}
 return img;
}
/* «Чёткий»: сам измеряет шум бумаги и густоту чернил. Бледный текст становится тёмным,
   рябь и цветные пятна уходят в белый, печати и подписи остаются цветными. */
function enhance(img,sat){
 const {data:d,width:w,height:h}=img,{G,gw,gh,cs}=paper(d,w,h),o=new Uint8ClampedArray(d.length),X=new Int32Array(w),F=new Float32Array(w),P=230;
 for(let x=0;x<w;x++){const f=clamp((x+.5)/cs-.5,0,gw-1);X[x]=Math.min(f|0,Math.max(0,gw-2));F[x]=gw>1?f-X[x]:0}
 const dx=gw>1?1:0,dy=gh>1?gw:0;
 /* 1. выравниваем свет: бумага везде около 230, запас сверху — чтобы видеть шум целиком */
 for(let y=0;y<h;y++){const f=clamp((y+.5)/cs-.5,0,gh-1),Y=Math.min(f|0,Math.max(0,gh-2)),ay=gh>1?f-Y:0;
  for(let x=0,i=y*w*4;x<w;x++,i+=4){const k=Y*gw+X[x],ax=F[x];
   for(let c=0;c<3;c++){const g=G[c];o[i+c]=d[i+c]*P/(((g[k]*(1-ax)+g[k+dx]*ax)*(1-ay)+(g[k+dy]*(1-ax)+g[k+dy+dx]*ax)*ay)||1)}o[i+3]=255}}
 /* 2. яркость l и она же сглаженная g: по g видно, где чистая бумага, а где буквы */
 const N=w*h,l=new Float32Array(N),g=new Float32Array(N);for(let i=0,j=0;i<N;i++,j+=4)l[i]=o[j]*.3+o[j+1]*.59+o[j+2]*.11;
 {const t=new Float32Array(N);for(let y=0;y<h;y++){const z=y*w;for(let x=0;x<w;x++){const a=x>1?x-2:0,b=x?x-1:0,c=x<w-1?x+1:x,e=x<w-2?x+2:w-1;t[z+x]=(l[z+a]+l[z+e]+4*(l[z+b]+l[z+c])+6*l[z+x])/16}}
  for(let y=0;y<h;y++){const z=y*w,a=Math.max(0,y-2)*w,b=Math.max(0,y-1)*w,c=Math.min(h-1,y+1)*w,e=Math.min(h-1,y+2)*w;for(let x=0;x<w;x++)g[z+x]=(t[a+x]+t[e+x]+4*(t[b+x]+t[c+x])+6*t[z+x])/16}}
 /* середина бумаги m и разброс шума sd (верхняя половина пика: снизу мешают буквы) */
 const st=Math.max(1,Math.round(Math.sqrt(N/6e5))),hist=A=>{const H=new Float64Array(256);for(let y=0;y<h;y+=st)for(let x=0;x<w;x+=st)H[clamp(A[y*w+x],0,255)|0]++;return H};
 const peak=H=>{let m=P,bs=-1;for(let v=150;v<252;v++){const q=H[v-2]+H[v-1]+H[v]+H[v+1]+H[v+2];if(q>bs){bs=q;m=v}}let up=0,c=0,sd=1;for(let v=m;v<256;v++)up+=H[v];for(let v=m;v<255;v++){c+=H[v];if(c>=up*.68){sd=Math.max(1,v-m);break}}return [m,sd]};
 const H=hist(l),[m,sd]=peak(H),[mg,sg]=peak(hist(g));
 const top=Math.min(m-4*sd,m*.82);let n=0,all=0;for(let v=0;v<256;v++){all+=H[v];if(v<top)n+=H[v]}
 let ink=m*.12;if(n>all*.0008){let c=0;for(let v=0;v<256;v++){c+=H[v];if(c>=n*.2){ink=v;break}}}
 const lo=clamp(ink,.1*m,.6*m),s=clamp((sd-3)/7,0,1),hi=Math.max(lo+.22*m,Math.min(.95*m,mg-2.6*sg)),lc=.1*m;
 /* 3. цвет берём крупными клетками: рябь и пятна гаснут, у печати и подписи цвет остаётся */
 const b=Math.max(2,Math.round(Math.max(w,h)/1300)),cw=Math.ceil(w/b),ch=Math.ceil(h/b);let U=new Float32Array(cw*ch),V=new Float32Array(cw*ch);
 if(sat){
  for(let y=0;y<ch;y++)for(let x=0;x<cw;x++){let u=0,v=0,q=0;for(let j=y*b,e=Math.min(h,j+b);j<e;j++)for(let i=j*w+x*b,z=j*w+Math.min(w,x*b+b);i<z;i++){u+=o[i*4]-l[i];v+=o[i*4+2]-l[i];q++}U[y*cw+x]=u/q;V[y*cw+x]=v/q}
  U=both(U,cw,ch,1,2);V=both(V,cw,ch,1,2);
  const C=[];for(let i=0;i<U.length;i+=7)C.push(Math.hypot(U[i],V[i]));C.sort((x,y)=>x-y);const th=clamp(3*C[C.length>>1],7,30);
  for(let i=0;i<U.length;i++){const a=Math.hypot(U[i],V[i]),k=a>th?sat*Math.min(1,(a-th)/(.7*th)):0;U[i]*=k;V[i]*=k}}
 /* 4. бумага — в белый, буквы — в чёрный; цветное не затемняем, чтобы синее осталось синим */
 for(let y=0;y<h;y++){const fy=clamp((y+.5)/b-.5,0,ch-1),cy=Math.min(fy|0,Math.max(0,ch-2)),v=ch>1?fy-cy:0,dn=ch>1?cw:0;
  for(let x=0,j=y*w,i=j*4;x<w;x++,j++,i+=4){let r=0,e=0;
   if(sat){const fx=clamp((x+.5)/b-.5,0,cw-1),cx=Math.min(fx|0,Math.max(0,cw-2)),t=cw>1?fx-cx:0,rt=cw>1?1:0,k=cy*cw+cx,a0=(1-t)*(1-v),a1=t*(1-v),a2=(1-t)*v,a3=t*v;r=U[k]*a0+U[k+rt]*a1+U[k+dn]*a2+U[k+dn+rt]*a3;e=V[k]*a0+V[k+rt]*a1+V[k+dn]*a2+V[k+dn+rt]*a3}
   const f=clamp((mg-g[j]-2*sg)/(4*sg+4),0,1),q=clamp((Math.abs(r)+Math.abs(e)-12)/50,0,1),L=lo+(lc-lo)*q,z=g[j]+(l[j]-g[j])*f*(1-.45*s);
   let Y=clamp((z-L)/(hi-L),0,1);Y=255*(q<1?Y*(1-.1*(1-Y)):Y);
   o[i]=Y+r;o[i+1]=Y-(r*.3+e*.11)/.59;o[i+2]=Y+e}}
 return sharp({data:o,width:w,height:h},.6-.35*s);
}
/* Кусочек стола у самого угла или полоска вдоль края (лист загнут, помят) закрашиваются цветом бумаги.
   Рисунки, заходящие глубже, не трогаем. */
function tidy(img){
 const {data:d,width:w,height:h}=img,{ch,W,H}=shrink(img,600),N=W*H,k=w/W,ky=h/H,L=new Float32Array(N);
 for(let i=0;i<N;i++)L[i]=ch[0][i]*.3+ch[1][i]*.59+ch[2][i]*.11;
 const so=L.slice().sort(),pl=so[N*.7|0];if(pl<50)return img;
 const gx=8,gy=8,pc=[];/* местный цвет бумаги: светлая четверть каждой из 64 клеток */
 for(let y=0;y<gy;y++)for(let x=0;x<gx;x++){const c=[];for(let j=y*H/gy|0;j<((y+1)*H/gy|0);j+=2)for(let i=x*W/gx|0;i<((x+1)*W/gx|0);i+=2)c.push(j*W+i);c.sort((a,b)=>L[a]-L[b]);const t=c.slice(c.length*.6|0,c.length*.9|0),q=[0,1,2].map(z=>t.reduce((s,i)=>s+ch[z][i],0)/Math.max(1,t.length));pc.push(q)}
 const pap=(x,y)=>pc[Math.min(gy-1,y*gy/H|0)*gx+Math.min(gx-1,x*gx/W|0)],bad=new Uint8Array(N),mask=new Uint8Array(N),D=Math.min(W,H);
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){const i=y*W+x,p=pap(x,y),l=p[0]*.3+p[1]*.59+p[2]*.11;if(l<.55*pl)continue;const e=Math.abs(ch[0][i]-p[0])*.3+Math.abs(ch[1][i]-p[1])*.59+Math.abs(ch[2][i]-p[2])*.11;if(e>.24*l&&L[i]<l)bad[i]=1}
 let any=0;const seen=new Uint8Array(N);
 const run=s=>{const q=[s];seen[s]=1;let x0=W,x1=0,y0=H,y1=0;for(let n=0;n<q.length;n++){const i=q[n],x=i%W,y=i/W|0;if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
   for(const [a,b] of [[1,0],[-1,0],[0,1],[0,-1]]){const X=x+a,Y=y+b;if(X<0||Y<0||X>=W||Y>=H)continue;const j=Y*W+X;if(bad[j]&&!seen[j]){seen[j]=1;q.push(j)}}}
  const bw=x1-x0+1,bh=y1-y0+1,z=.012*D+1,cor=(x0<z||x1>W-1-z)&&(y0<z||y1>H-1-z),lim=.075*D,thin=.018*D+1;
  const ok=cor&&(bw<=lim&&bh<=lim||Math.min(bw,bh)<=thin)||(Math.max(bw,bh)>=.08*D&&Math.min(bw,bh)<=thin);
  if(ok&&q.length>3){any=1;for(const i of q)mask[i]=1}};
 for(let x=0;x<W;x++)for(const y of [0,1,H-2,H-1]){const i=y*W+x;if(bad[i]&&!seen[i])run(i)}
 for(let y=0;y<H;y++)for(const x of [0,1,W-2,W-1]){const i=y*W+x;if(bad[i]&&!seen[i])run(i)}
 if(!any)return img;
 const M=both(Float32Array.from(mask),W,H,3,0); /* с запасом на тень и размытую границу */
 for(let y=0;y<H;y++)for(let x=0;x<W;x++)if(M[y*W+x]){const p=pap(x,y);
  for(let j=Math.round(y*ky),e=Math.min(h,Math.round((y+1)*ky));j<e;j++)for(let i=Math.round(x*k),z=Math.min(w,Math.round((x+1)*k));i<z;i++){const t=(j*w+i)*4;d[t]=p[0];d[t+1]=p[1];d[t+2]=p[2]}}
 return img;
}
const FILTERS={
 orig:i=>i,
 magic:i=>enhance(i,1.6),
 light:i=>flatten(i,curve(0,.97,1),1.05),
 gray:i=>enhance(i,0),
 bw
};
function adjust(img,br,ct){
 if(!br&&!ct)return img;const k=ct>=0?1+ct/50:1+ct/125,l=Uint8ClampedArray.from({length:256},(_,i)=>(i-128)*k+128+br*1.2),d=img.data;
 for(let i=0;i<d.length;i+=4){d[i]=l[d[i]];d[i+1]=l[d[i+1]];d[i+2]=l[d[i+2]]}return img;
}
const warped=(img,o)=>{const r=warp(img,o.quad,o.rot||0,o.max||3000);return o.tidy?tidy(r):r};
const render=(img,o)=>adjust((FILTERS[o.filter]||FILTERS.orig)(warped(img,o)),o.br||0,o.ct||0);

/* ---------- файлы ---------- */
const enc=new TextEncoder();
function join(parts){let n=0;parts=parts.map(p=>typeof p==='string'?enc.encode(p):p);for(const p of parts)n+=p.length;const o=new Uint8Array(n);n=0;for(const p of parts){o.set(p,n);n+=p.length}return o}
const CRC=Uint32Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xEDB88320^(n>>>1):n>>>1;return n>>>0});
const crc=b=>{let c=~0;for(let i=0;i<b.length;i++)c=CRC[(c^b[i])&255]^(c>>>8);return ~c>>>0};
/* ZIP без сжатия (внутри и так JPEG) */
function zip(files){
 const u=(v,n)=>{const a=new Uint8Array(n);for(let i=0;i<n;i++){a[i]=v&255;v=Math.floor(v/256)}return a};
 const t=new Date(),dt=(t.getFullYear()-1980)<<9|(t.getMonth()+1)<<5|t.getDate(),tm=t.getHours()<<11|t.getMinutes()<<5|t.getSeconds()>>1,out=[],cd=[];let off=0,cl=0;
 for(const [name,body] of files){const b=typeof body==='string'?enc.encode(body):body,n=enc.encode(name),c=u(crc(b),4),L=u(b.length,4);
  const hd=join([u(20,2),u(0x800,2),u(0,2),u(tm,2),u(dt,2),c,L,L,u(n.length,2),u(0,2)]);
  out.push(u(0x04034b50,4),hd,n,b);const e=join([u(0x02014b50,4),u(20,2),hd,u(0,2),u(0,2),u(0,2),u(0,4),u(off,4),n]);cd.push(e);cl+=e.length;off+=4+hd.length+n.length+b.length}
 return join([...out,...cd,u(0x06054b50,4),u(0,4),u(files.length,2),u(files.length,2),u(cl,4),u(off,4),u(0,2)]);
}
/* sheets: [{w,h, items:[{jpeg,iw,ih,x,y,w,h}]}], размеры в мм, y сверху */
function pdf(sheets,title){
 const MM=72/25.4,f=v=>(v*MM).toFixed(2),obj=[],add=(...p)=>{obj.push(p);return obj.length};
 add('');add('');const kids=[];
 for(const s of sheets){let xo='',ct='';
  s.items.forEach((it,i)=>{const n=add(`<</Type/XObject/Subtype/Image/Width ${it.iw}/Height ${it.ih}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${it.jpeg.length}>>\nstream\n`,it.jpeg,'\nendstream');
   xo+=`/I${i} ${n} 0 R`;ct+=`q ${f(it.w)} 0 0 ${f(it.h)} ${f(it.x)} ${f(s.h-it.y-it.h)} cm /I${i} Do Q\n`});
  const c=add(`<</Length ${ct.length}>>\nstream\n${ct}\nendstream`);
  kids.push(add(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${f(s.w)} ${f(s.h)}]/Resources<</XObject<<${xo}>>>>/Contents ${c} 0 R>>`)+' 0 R')}
 obj[0]=['<</Type/Catalog/Pages 2 0 R>>'];obj[1]=[`<</Type/Pages/Kids[${kids.join(' ')}]/Count ${kids.length}>>`];
 const hex=[...'\ufeff'+title].flatMap(ch=>ch.split('')).map(ch=>ch.charCodeAt(0).toString(16).padStart(4,'0')).join(''),info=add(`<</Title<${hex}>/Producer(Skaner)>>`);
 const parts=[Uint8Array.from([37,80,68,70,45,49,46,52,10,37,226,227,207,211,10])],at=[];let n=parts[0].length;const put=p=>{p=typeof p==='string'?enc.encode(p):p;parts.push(p);n+=p.length};
 obj.forEach((p,i)=>{at.push(n);put(`${i+1} 0 obj\n`);p.forEach(put);put('\nendobj\n')});
 const x=n;put(`xref\n0 ${obj.length+1}\n0000000000 65535 f \n`+at.map(a=>String(a).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<</Size ${obj.length+1}/Root 1 0 R/Info ${info} 0 R>>\nstartxref\n${x}\n%%EOF\n`);
 return join(parts);
}
const xml=s=>String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
/* sheets: [{landscape, margin(мм), rows:[[{jpeg,w,h}]]}] — картинки, либо [{text}] — распознанный текст */
function docx(sheets,title){
 const EMU=36000,TW=1440/25.4,media=[],rel=[];let id=0,body='';
 const pic=it=>{const n=++id;media.push([`word/media/image${n}.jpeg`,it.jpeg]);rel.push(`<Relationship Id="rIdI${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${n}.jpeg"/>`);
  const cx=Math.round(it.w*EMU),cy=Math.round(it.h*EMU);
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Скан ${n}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="image${n}.jpeg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdI${n}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`};
 sheets.forEach((s,i)=>{
  const m=Math.round((s.margin??20)*TW),W=s.landscape?16838:11906,H=s.landscape?11906:16838;
  const sect=`<w:sectPr><w:pgSz w:w="${W}" w:h="${H}"${s.landscape?' w:orient="landscape"':''}/><w:pgMar w:top="${m}" w:right="${m}" w:bottom="${m}" w:left="${m}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`,last=i===sheets.length-1;
  const P=[];
  if(s.rows)s.rows.forEach((r,k)=>P.push([`<w:spacing w:before="${k?Math.round(8*TW):0}" w:after="0"/><w:jc w:val="center"/>`,r.map(pic).join('<w:r><w:t xml:space="preserve">   </w:t></w:r>')]));
  else for(const t of paragraphs(s.text))P.push(['<w:spacing w:after="120"/>',`<w:r><w:t xml:space="preserve">${xml(t)}</w:t></w:r>`]);
  if(!P.length)P.push(['','']);
  P.forEach(([pp,rn],k)=>{body+=`<w:p><w:pPr>${pp}${!last&&k===P.length-1?sect:''}</w:pPr>${rn}</w:p>`});
  if(last)body+=sect});
 const H='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n',R='http://schemas.openxmlformats.org/package/2006/relationships';
 return zip([
  ['[Content_Types].xml',H+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>'],
  ['_rels/.rels',H+`<Relationships xmlns="${R}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`],
  ['docProps/core.xml',H+`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title></cp:coreProperties>`],
  ['word/styles.xml',H+'<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>'],
  ['word/_rels/document.xml.rels',H+`<Relationships xmlns="${R}"><Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rel.join('')}</Relationships>`],
  ['word/document.xml',H+`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}</w:body></w:document>`],
  ...media]);
}
/* Строки распознанного текста -> абзацы; переносы слов склеиваются */
const paragraphs=t=>String(t||'').replace(/\r/g,'').split(/\n\s*\n/).map(p=>p.replace(/(\p{L})[-\u00ad]\n(?=\p{Ll})/gu,'$1').replace(/\s*\n\s*/g,' ').trim()).filter(Boolean);

/* Раскладка нескольких снимков (паспорт, карта) на один лист A4; мм */
function layout(sizes,W=210,H=297,m=12,gap=8){
 let best=null;
 for(let cols=1;cols<=Math.min(4,sizes.length);cols++){
  const rows=[];for(let i=0;i<sizes.length;i+=cols)rows.push(sizes.slice(i,i+cols));
  const cw=(W-2*m-gap*(cols-1))/cols,rh=(H-2*m-gap*(rows.length-1))/rows.length;
  let sum=0;const R=rows.map(r=>r.map(([w,h])=>{let k=Math.min(cw/w,rh/h);const a=Math.max(w,h)/Math.min(w,h);if(Math.abs(a/1.586-1)<.08)k=Math.min(k,85.6/Math.max(w,h)); /* карта — в натуральную величину */sum+=k*w*k*h;return {w:w*k,h:h*k}}));
  if(!best||sum>best.sum*1.02)best={sum,R}}
 const hs=best.R.map(r=>Math.max(...r.map(i=>i.h))),tot=hs.reduce((a,b)=>a+b,0)+gap*(hs.length-1);let y=Math.max(m,Math.min((H-tot)/2,m+20)),n=0;
 best.R.forEach((r,i)=>{const tw=r.reduce((a,b)=>a+b.w,0)+gap*(r.length-1);let x=(W-tw)/2;for(const c of r){c.x=x;c.y=y+(hs[i]-c.h)/2;c.i=n++;x+=c.w+gap}y+=hs[i]+gap});
 return best.R;
}
root.Engine={detect,render,warp,warped,shrink,FILTERS,pdf,docx,zip,layout,paragraphs,isFull,homography};

if(typeof WorkerGlobalScope!=='undefined'&&root instanceof WorkerGlobalScope)root.onmessage=e=>{
 const {id,op,img,opt}=e.data;
 try{
  if(op==='detect')return root.postMessage({id,res:detect(img,opt&&opt.fast)});
  if(op==='render'){const r=render(img,opt);return root.postMessage({id,res:r},[r.data.buffer])}
  if(op==='previews'){const base=warped(img,opt),res={};for(const k in FILTERS){const r=FILTERS[k](base);res[k]={data:k==='orig'?r.data.slice():r.data,width:r.width,height:r.height}}return root.postMessage({id,res})}
  throw new Error('op');
 }catch(x){root.postMessage({id,err:String(x&&x.message||x)})}
};
})(typeof self!=='undefined'?self:globalThis);
