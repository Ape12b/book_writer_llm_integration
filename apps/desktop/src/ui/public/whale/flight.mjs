// Kinematic, forward-only steering in the tilted orbit plane. No Three.js dependency.
export const FLIGHT = Object.freeze({ rx: 4.0, rz: 3.2, speed: .48, minRadius: 1.25,
  maxDistance: 5.2, forwardCos: Math.cos(Math.PI / 4), islandX: 3.0, islandZ: 2.05 });
const TAU = Math.PI * 2;
const add = (a,b) => [a[0]+b[0],a[1]+b[1]], sub=(a,b)=>[a[0]-b[0],a[1]-b[1]], mul=(a,s)=>[a[0]*s,a[1]*s];
export const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
export const length=a=>Math.hypot(...a);
export const unit=a=>mul(a,1/Math.max(length(a),1e-9));
export const angleDelta=(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
const norm2=(v,a)=>{const t=unit(v);return mul(sub(a,mul(t,dot(a,t))),1/Math.max(dot(v,v),1e-9));};
export function orbit(theta){
 const p=[FLIGHT.rx*Math.cos(theta),FLIGHT.rz*Math.sin(theta)];
 const v=[-FLIGHT.rx*Math.sin(theta),FLIGHT.rz*Math.cos(theta)],a=mul(p,-1);
 return {p,t:unit(v),curvature:norm2(v,a),theta};
}
export function clearOfIsland(p){return (p[0]/FLIGHT.islandX)**2+(p[1]/FLIGHT.islandZ)**2>1.08;}
export function inBounds(p){return Math.abs(p[0])<5.8&&Math.abs(p[1])<4.8;}
function quintic(start,end,handle){
 const d=sub(end.p,start.p),v0=mul(start.t,handle),v1=mul(end.t,handle);
 const a0=mul(start.curvature,handle*handle),a1=mul(end.curvature,handle*handle);
 const c=[start.p,v0,mul(a0,.5),add(add(mul(d,10),mul(v0,-6)),add(mul(v1,-4),add(mul(a0,-1.5),mul(a1,.5)))),
  add(add(mul(d,-15),mul(v0,8)),add(mul(v1,7),add(mul(a0,1.5),mul(a1,-1)))),
  add(add(mul(d,6),mul(v0,-3)),add(mul(v1,-3),add(mul(a0,-.5),mul(a1,.5))))];
 const at=u=>{
  let p=[0,0],v=[0,0],a=[0,0];
  for(let i=0;i<6;i++){p=add(p,mul(c[i],u**i));if(i)v=add(v,mul(c[i],i*u**(i-1)));if(i>1)a=add(a,mul(c[i],i*(i-1)*u**(i-2)));}
  return {p,t:unit(v),curvature:norm2(v,a)};
 };
 const table=[{u:0,s:0}],steps=160;let previous=at(0).p,s=0,maxCurvature=0;
 for(let i=1;i<=steps;i++){
  const pose=at(i/steps);s+=length(sub(pose.p,previous));previous=pose.p;
  if(!clearOfIsland(pose.p)||!inBounds(pose.p))return null;
  maxCurvature=Math.max(maxCurvature,length(pose.curvature));
  if(maxCurvature>1/FLIGHT.minRadius)return null;
  table.push({u:i/steps,s});
 }
 if(s<.05)return null;
 return {length:s,maxCurvature,atDistance(distance){
  const wanted=Math.max(0,Math.min(s,distance));let lo=0,hi=steps;
  while(hi-lo>1){const mid=(lo+hi)>>1;if(table[mid].s<wanted)lo=mid;else hi=mid;}
  const f=(wanted-table[lo].s)/Math.max(1e-8,table[hi].s-table[lo].s);
  return at(table[lo].u+(table[hi].u-table[lo].u)*f);
 }};
}
export function planTrip(start,target){
 const delta=sub(target,start.p),distance=length(delta);
 if(!inBounds(target)||!clearOfIsland(target))return {ok:false,reason:'Choose a point in the open space around the island.'};
 if(distance<.8||distance>FLIGHT.maxDistance||dot(unit(delta),start.t)<FLIGHT.forwardCos)
  return {ok:false,reason:'Choose a nearby point ahead of the whale.'};
 const arrival={p:[...target],t:unit(add(mul(start.t,.35),unit(delta))),curvature:[0,0]};
 let outward=null;
 for(const ratio of [.9,1.1,1.35,1.6]){
  const candidate=quintic(start,arrival,distance*ratio);
  // Departures must keep moving into the initial forward half-plane.
  if(candidate&&Array.from({length:24},(_,i)=>candidate.atDistance(candidate.length*i/23)).every(p=>dot(p.t,start.t)>.08)){outward=candidate;break;}
 }
 if(!outward)return {ok:false,reason:'That point needs too tight a turn. Choose a point farther ahead.'};
 const bearing=Math.atan2(target[1]/FLIGHT.rz,target[0]/FLIGHT.rx);
 const base=start.theta+angleDelta(bearing,start.theta);
 let best=null;
 for(let advance=.55;advance<5.6;advance+=.16){
  const end=orbit(base+advance),d=length(sub(end.p,arrival.p));if(d<.9)continue;
  for(const ratio of [.85,1.1,1.4,1.7,2.0]){
   const back=quintic(arrival,end,d*ratio);if(!back)continue;
   const score=back.length+advance*.12;
   if(!best||score<best.score)best={back,join:end.theta,score};
  }
 }
 if(!best)return {ok:false,reason:'There is no gentle way back from there. Choose another point ahead.'};
 return {ok:true,outward,back:best.back,join:best.join,target:[...target]};
}
export class WhaleFlight{
 constructor(){this.theta=4.12;this.pose=orbit(this.theta);this.mode='orbit';this.route=null;this.distance=0;this.visits=0;this.lastVisit=null;this.totalDistance=0;}
 target(point){
  const trip=planTrip({...this.pose,theta:this.theta},point);if(!trip.ok)return trip;
  this.route=trip;this.distance=0;this.mode='outbound';return {ok:true,target:trip.target};
 }
 update(dt){
  let remaining=Math.max(0,Math.min(dt,.1))*FLIGHT.speed;this.totalDistance+=remaining;
  if(!this.route){this.theta+=remaining/Math.hypot(FLIGHT.rx*Math.sin(this.theta),FLIGHT.rz*Math.cos(this.theta));this.pose=orbit(this.theta);return this.pose;}
  while(remaining>1e-9&&this.route){
   const path=this.mode==='outbound'?this.route.outward:this.route.back;
   const step=Math.min(remaining,path.length-this.distance);this.distance+=step;remaining-=step;
   this.pose=path.atDistance(this.distance);
   const bearing=Math.atan2(this.pose.p[1]/FLIGHT.rz,this.pose.p[0]/FLIGHT.rx);this.theta+=angleDelta(bearing,this.theta);
   if(this.distance>=path.length-1e-8){
    this.distance=0;
    if(this.mode==='outbound'){this.visits++;this.lastVisit=[...this.route.target];this.mode='returning';}
    else{this.theta=this.route.join;this.route=null;this.mode='orbit';this.pose=orbit(this.theta);}
   }
  }
  if(remaining>0){this.theta+=remaining/Math.hypot(FLIGHT.rx*Math.sin(this.theta),FLIGHT.rz*Math.cos(this.theta));this.pose=orbit(this.theta);}
  return this.pose;
 }
 snapshot(){return {mode:this.mode,position:[...this.pose.p],tangent:[...this.pose.t],curvature:[...this.pose.curvature],theta:this.theta,
  target:this.route?.target??null,visits:this.visits,totalDistance:this.totalDistance,lastVisit:this.lastVisit};}
}
