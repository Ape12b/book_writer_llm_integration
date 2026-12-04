// Reduced-order swimming dynamics. Fin forces and moment arms drive all three angular axes.
// Metres / seconds / effective kilograms; see docs/WHALE_SWIMMING_RESEARCH.md.
// Effective masses and foil coefficients are artistic game parameters, not measured humpback data.
export const WATER = Object.freeze({duration:60,step:1/120,density:1000,mass:2500,gravity:9.81,displacedVolume:2.5,
 addedMassForward:1.15,addedMassSide:1.7,addedMassVertical:1.7,yawInertia:2100,pitchInertia:2400,rollInertia:1500,
 dragForward:95,dragSide:850,dragVertical:850,crossflowDamping:1100,yawDamping:2700,pitchDamping:2800,rollDamping:2200,
 rollRestoring:350,bankTarget:35*Math.PI/180,bankLiftArea:1.6,bankLiftCoefficient:1.5,bankLiftLimit:4200,cruiseThrust:280,tailImpulse:1400,strokeDuration:.62,strokeInterval:1.05,
 finSpan:.67,finForward:.80,finArea:.48,finLiftSlope:2.8,finSideCoefficient:.16,finForceLimit:1300,
 maxPitch:Math.PI*.24,maxRoll:42*Math.PI/180,depthSoftLimit:10,ringRadius:1.75,nose:1.80,tail:2.0});
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x)),dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const add=(a,b)=>({x:a.x+b.x,y:a.y+b.y,z:a.z+b.z}),sub=(a,b)=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const scale=(p,s)=>({x:p.x*s,y:p.y*s,z:p.z*s});
const magnitude=p=>Math.hypot(p.x,p.y,p.z);
const normalized=p=>scale(p,1/Math.max(magnitude(p),1e-9));
const cross=(a,b)=>({x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x});
export const heading=(yaw,pitch=0)=>({x:Math.sin(yaw)*Math.cos(pitch),y:Math.sin(pitch),z:-Math.cos(yaw)*Math.cos(pitch)});
export function bodyAxes(yaw,pitch=0,roll=0){
 const f=heading(yaw,pitch),r=right(yaw),u=cross(r,f);
 return {f,r:add(scale(r,Math.cos(roll)),scale(u,-Math.sin(roll))),u:add(scale(u,Math.cos(roll)),scale(r,Math.sin(roll)))};
}
const right=yaw=>({x:Math.cos(yaw),y:0,z:Math.sin(yaw)});
const zero=()=>({x:0,y:0,z:0});
const foilLimit=f=>WATER.finForceLimit*Math.tanh(f/WATER.finForceLimit);
export function planeCrossing(before,after,gate){
 const a=dot(sub(before,gate.center),gate.normal),b=dot(sub(after,gate.center),gate.normal);
 if(a>0||b<0||b-a<1e-9)return null;
 const fraction=-a/(b-a),point=add(before,scale(sub(after,before),fraction));
 const offset=sub(point,gate.center),along=dot(offset,gate.normal);
 return {point,radius:magnitude(sub(offset,scale(gate.normal,along)))};
}
export class SwimRound{
 constructor(){this.reset();}
 reset(){this.phase='ready';this.elapsed=0;this.position=zero();this.velocity={x:0,y:0,z:-1.8};this.yaw=0;this.yawRate=0;this.pitch=0;this.pitchRate=0;this.roll=0;this.rollRate=0;
  this.bankTarget=0;this.rollDemand=0;this.steer=0;this.elevator=0;this.bendYaw=0;this.bendPitch=0;this.tailFollowPitch=0;this.strokePhase=0;this.effort=.18;this.tailQueued=false;
  this.score=0;this.missed=0;this.streak=0;this.bestStreak=0;this.strokes=0;this.strokeAge=10;this.lastStroke=-10;
  this.finLeft=0;this.finRight=0;this.controls={left:false,right:false,up:false,down:false,tail:false};this.gateIndex=0;this.gates=[];
  this.lastForces={thrust:0,dragForward:0,dragSide:0,yawTorque:0,pitchTorque:0,rollTorque:0,vertical:0,bankTurnForce:0,bankLift:0};this.spawnGate();}
 start(){this.reset();this.phase='running';}
 pause(){if(this.phase==='running'){this.phase='paused';this.setControls({left:false,right:false,up:false,down:false,tail:false});this.tailQueued=false;}}
 resume(){if(this.phase==='paused')this.phase='running';}
 setControls(value){if(value.tail&&!this.controls.tail)this.tailQueued=true;for(const key of ['left','right','up','down','tail'])if(key in value)this.controls[key]=Boolean(value[key]);}
 nose(position=this.position,yaw=this.yaw,pitch=this.pitch){return add(position,scale(heading(yaw,pitch),WATER.nose));}
 tail(position=this.position,yaw=this.yaw,pitch=this.pitch){return add(position,scale(heading(yaw,pitch),-WATER.tail));}
 spawnGate(){
  const f=heading(this.yaw,this.pitch*.5),r=right(this.yaw),offset=this.gateIndex===0?0:Math.sin(this.gateIndex*1.73)*2.3;
  const center=add(this.nose(),add(scale(f,11),scale(r,offset)));
  center.y=clamp(center.y+(this.gateIndex===0?0:Math.sin(this.gateIndex*1.37)*2.2),-7.5,7.5);
  const normal=normalized(sub(center,this.nose()));
  this.gates.push({id:++this.gateIndex,center,normal,radius:WATER.ringRadius,status:'ahead',born:this.elapsed,ended:null});
 }
 finishGate(gate,hit){gate.status=hit?'hit':'miss';gate.ended=this.elapsed;
  if(hit){this.score++;this.streak++;this.bestStreak=Math.max(this.bestStreak,this.streak);}else{this.missed++;this.streak=0;}
  this.spawnGate();}
 integrate(dt){
  const oldPosition={...this.position},oldYaw=this.yaw,oldPitch=this.pitch;
  const {f,r,u}=bodyAxes(this.yaw,this.pitch,this.roll);
  const horizontalRight=right(this.yaw);
  const response=1-Math.exp(-dt*9);
  this.finLeft+=(Number(this.controls.left)-this.finLeft)*response;
  this.finRight+=(Number(this.controls.right)-this.finRight)*response;
  this.steer+=(Number(this.controls.right)-Number(this.controls.left)-this.steer)*response;
  const elevatorInput=Number(this.controls.up)-Number(this.controls.down);
  this.elevator+=(elevatorInput-this.elevator)*response;
  this.strokeAge+=dt;
  // A short tap queues one stroke; holding repeats at a sustainable cadence, not key-repeat rate.
  if((this.controls.tail||this.tailQueued)&&this.elapsed-this.lastStroke>=WATER.strokeInterval){
   this.lastStroke=this.elapsed;this.strokeAge=0;this.strokes++;this.tailQueued=false;
  }
  const powered=this.strokeAge<WATER.strokeDuration;
  this.effort+=((powered?1:.18)-this.effort)*(1-Math.exp(-dt*3));
  const frequency=clamp(.36+magnitude(this.velocity)*.045+this.effort*.16,.36,.8);
  this.strokePhase=(this.strokePhase+Math.PI*2*frequency*dt)%(Math.PI*2);
  const thrust=WATER.cruiseThrust+(powered?
   WATER.tailImpulse*Math.PI/(2*WATER.strokeDuration)*Math.sin(Math.PI*this.strokeAge/WATER.strokeDuration):0);
  const vf=dot(this.velocity,f),vs=dot(this.velocity,r),vu=dot(this.velocity,u);
  const dragF=-WATER.dragForward*vf*Math.abs(vf);
  const dragS=-WATER.dragSide*vs*Math.abs(vs)-WATER.crossflowDamping*vs;
  const dragU=-WATER.dragVertical*vu*Math.abs(vu)-WATER.crossflowDamping*vu;
  let total=add(add(scale(f,thrust+dragF),scale(r,dragS)),scale(u,dragU)),torque=zero();
  const pressure=.5*WATER.density*vf*vf;
  // Common incidence pitches/climbs; differential lift banks, and side force + drag turn.
  // The quiet stabilizing incidence levels the attitude on release without restoring altitude.
  const incidence=clamp(this.elevator*.36-this.pitch*.48-this.pitchRate*.20,-.48,.48);
  // Differential flipper lift rolls the body toward a command, through torque and inertia.
  // Bank is a control target, never an assigned transform; still water gives no fin authority.
  this.bankTarget=this.steer*WATER.bankTarget;
  this.rollDemand=clamp((this.bankTarget-this.roll)*3.5-this.rollRate*.70,-.9,.9);
  for(const side of [-1,1]){
   const lift=foilLimit(pressure*WATER.finArea*(WATER.finLiftSlope*incidence-side*this.rollDemand));
   const sideLift=foilLimit(pressure*WATER.finArea*WATER.finSideCoefficient*this.steer);
   const drag=pressure*WATER.finArea*(.035+.12*Math.abs(incidence)+.08*Math.max(0,side*this.steer));
   const force=add(add(scale(u,lift),scale(r,sideLift)),scale(f,-Math.sign(vf||1)*drag));
   const lever=add(scale(r,side*WATER.finSpan),scale(f,WATER.finForward));
   total=add(total,force);torque=add(torque,cross(lever,force));
  }
  // Inward lift depends on ACTUAL bank, not input. Trim cancels this extra lift's
  // vertical component for a level game turn; W/S still controls ascent/descent independently.
  // This is a reduced-order resultant of flipper/body lift, not a CFD solution.
  const bankLift=WATER.bankLiftLimit*Math.tanh(pressure*WATER.bankLiftArea*WATER.bankLiftCoefficient*Math.abs(Math.sin(this.roll))/WATER.bankLiftLimit);
  const bankTurnForce=bankLift*Math.sin(this.roll);
  total=add(total,scale(horizontalRight,bankTurnForce));
  // Aft hull crossflow provides passive weathercock stability in yaw AND pitch.
  torque=add(torque,cross(scale(f,-.40),add(scale(r,dragS),scale(u,dragU))));
  const buoyancy=WATER.density*WATER.gravity*WATER.displacedVolume;
  total.y+=buoyancy-WATER.mass*WATER.gravity;
  // Soft game-world boundary only; neutral buoyancy does not spring a climbing whale to Y=0.
  if(Math.abs(this.position.y)>WATER.depthSoftLimit)
   total.y-=Math.sign(this.position.y)*5000*(Math.abs(this.position.y)-WATER.depthSoftLimit)+1800*this.velocity.y;
  const acceleration=add(add(scale(f,dot(total,f)/(WATER.mass*WATER.addedMassForward)),
   scale(r,dot(total,r)/(WATER.mass*WATER.addedMassSide))),scale(u,dot(total,u)/(WATER.mass*WATER.addedMassVertical)));
  this.velocity=add(this.velocity,scale(acceleration,dt));this.position=add(this.position,scale(this.velocity,dt));
  const yawTorque=-dot(torque,{x:0,y:1,z:0})-WATER.yawDamping*this.yawRate-1000*this.yawRate*Math.abs(this.yawRate);
  const pitchTorque=dot(torque,horizontalRight)-WATER.pitchDamping*this.pitchRate;
  const rollTorque=dot(torque,f)-WATER.rollRestoring*this.roll-WATER.rollDamping*this.rollRate;
  this.yawRate+=yawTorque/WATER.yawInertia*dt;this.yaw+=this.yawRate*dt;
  this.pitchRate+=pitchTorque/WATER.pitchInertia*dt;this.pitch+=this.pitchRate*dt;
  this.rollRate+=rollTorque/WATER.rollInertia*dt;this.roll+=this.rollRate*dt;
  // Prevent inverted game attitudes. Momentum is retained inside these explicit accessibility limits.
  if(Math.abs(this.pitch)>WATER.maxPitch){this.pitch=clamp(this.pitch,-WATER.maxPitch,WATER.maxPitch);if(this.pitchRate*this.pitch>0)this.pitchRate=0;}
  if(Math.abs(this.roll)>WATER.maxRoll){this.roll=clamp(this.roll,-WATER.maxRoll,WATER.maxRoll);if(this.rollRate*this.roll>0)this.rollRate=0;}
  const yawCurvature=this.yawRate/Math.max(magnitude(this.velocity),.8);
  const pitchCurvature=this.pitchRate/Math.max(magnitude(this.velocity),.8);
  this.bendYaw+=(clamp(yawCurvature*3.0,-.38,.38)-this.bendYaw)*(1-Math.exp(-dt*4));
  this.bendPitch+=(clamp(-pitchCurvature*2.4-this.elevator*.25,-Math.PI/10,Math.PI/10)-this.bendPitch)*(1-Math.exp(-dt*4));
  this.tailFollowPitch+=(this.bendPitch-this.tailFollowPitch)*(1-Math.exp(-dt*2.8));
  this.lastForces={thrust,dragForward:dragF,dragSide:dragS,yawTorque,pitchTorque,rollTorque,vertical:total.y,bankTurnForce,bankLift};
  this.elapsed+=dt;
  const gate=this.gates.find(g=>g.status==='ahead'||g.status==='entering');
  if(gate){
   if(gate.status==='ahead'){
    const hit=planeCrossing(this.nose(oldPosition,oldYaw,oldPitch),this.nose(),gate);
    if(hit){if(hit.radius<=gate.radius-.32)gate.status='entering';else this.finishGate(gate,false);}
    else if(this.elapsed-gate.born>14||(this.elapsed-gate.born>3&&dot(normalized(sub(gate.center,this.nose())),heading(this.yaw,this.pitch))<-.15))this.finishGate(gate,false);
   }
   if(gate.status==='entering'){
    const hit=planeCrossing(this.tail(oldPosition,oldYaw,oldPitch),this.tail(),gate);
    if(hit)this.finishGate(gate,hit.radius<=gate.radius-.25);
    else if(this.elapsed-gate.born>18)this.finishGate(gate,false);
   }
  }
  this.gates=this.gates.filter(g=>g.ended===null||this.elapsed-g.ended<1.3);
 }
 tick(dt){
  if(this.phase!=='running'||!Number.isFinite(dt)||dt<=0)return;
  let remaining=Math.min(dt,WATER.duration-this.elapsed);
  while(remaining>1e-9){const step=Math.min(WATER.step,remaining);this.integrate(step);remaining-=step;}
  if(this.elapsed>=WATER.duration-1e-7){this.elapsed=WATER.duration;this.phase='finished';this.setControls({left:false,right:false,up:false,down:false,tail:false});this.tailQueued=false;}
 }
 snapshot(){return {phase:this.phase,elapsed:this.elapsed,remaining:Math.max(0,WATER.duration-this.elapsed),score:this.score,missed:this.missed,
  streak:this.streak,bestStreak:this.bestStreak,strokes:this.strokes,speed:magnitude(this.velocity),position:{...this.position},velocity:{...this.velocity},
  controls:{...this.controls},yaw:this.yaw,yawRate:this.yawRate,pitch:this.pitch,pitchRate:this.pitchRate,roll:this.roll,rollRate:this.rollRate,
  steer:this.steer,elevator:this.elevator,bankTarget:this.bankTarget,rollDemand:this.rollDemand,bendYaw:this.bendYaw,bendPitch:this.bendPitch,tailFollowPitch:this.tailFollowPitch,strokePhase:this.strokePhase,effort:this.effort,finLeft:this.finLeft,finRight:this.finRight,
  strokeAge:this.strokeAge,tailPulse:this.strokeAge<WATER.strokeDuration?Math.sin(Math.PI*this.strokeAge/WATER.strokeDuration):0,
  forces:{...this.lastForces},gates:this.gates.map(g=>({...g,center:{...g.center},normal:{...g.normal}}))};}
}
