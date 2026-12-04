// Conservative coarse-rig limits, NOT measured per-vertebra humpback limits.
// See docs/WHALE_SWIMMING_RESEARCH.md for evidence and deliberate game approximations.
const rad=degrees=>degrees*Math.PI/180;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
export const SPINE_LIMITS=Object.freeze({
 names:['DEF_spine_01','DEF_spine_02','DEF_spine_03','DEF_spine_04','DEF_spine_05',
  'DEF_tail_stock_01','DEF_tail_stock_02','DEF_tail_stock_03','DEF_tail_stock_04','DEF_fluke_center'],
 pitch:[3,4,5,6,7,8,9,9,9,12].map(rad),yaw:[2,2.5,3,3.5,4,4,4,3.5,3,3].map(rad),
 totalPitch:rad(35),totalYaw:rad(22),totalTwist:rad(6),head:rad(1.5)
});
const pitchWeights=[.045,.145,.24,.26,.18,.075,.035,.02,0,0];
const tailWeights=[0,0,0,0,0,0,.20,.30,.30,.20];
const weights=[.04,.06,.08,.10,.12,.13,.14,.12,.10,.11];
export function spinePose(state){
 const phase=state.strokePhase??0,effort=state.effort??.18;
 const bendYaw=clamp(state.bendYaw??0,-SPINE_LIMITS.totalYaw,SPINE_LIMITS.totalYaw);
 const bendPitch=clamp((state.bendPitch??0)+Math.abs(state.roll??0)*.14,-rad(18),rad(18));
 const tailLag=((state.bendPitch??0)-(state.tailFollowPitch??state.bendPitch??0))*.45;
 let previous=0;
 const joints=weights.map((weight,i)=>{
  // Increasing posterior excursion and a phase delay give a dorsoventral travelling wave.
  // Differences of adjacent tangent angles avoid stacking a full sine wave at every joint.
  const t=(i+1)/weights.length;
  const tangent=(.10+.16*effort)*t*t*Math.sin(phase-t*1.7);
  const pitch=clamp(tangent-previous+bendPitch*pitchWeights[i]+tailLag*tailWeights[i],-SPINE_LIMITS.pitch[i],SPINE_LIMITS.pitch[i]);
  previous=tangent;
  return {pitch,yaw:clamp(bendYaw*weight,-SPINE_LIMITS.yaw[i],SPINE_LIMITS.yaw[i]),
   twist:clamp((state.rollRate??0)*-.12,-SPINE_LIMITS.totalTwist,SPINE_LIMITS.totalTwist)*weight};
 });
 // Budget the absolute rotations, rather than only the net angle of an S-shaped chain.
 const pitchSum=joints.reduce((sum,j)=>sum+Math.abs(j.pitch),0),yawSum=joints.reduce((sum,j)=>sum+Math.abs(j.yaw),0);
 const pitchScale=Math.min(1,SPINE_LIMITS.totalPitch/Math.max(pitchSum,1e-9));
 const yawScale=Math.min(1,SPINE_LIMITS.totalYaw/Math.max(yawSum,1e-9));
 for(const j of joints){j.pitch*=pitchScale;j.yaw*=yawScale;}
 return {joints,headPitch:SPINE_LIMITS.head*.55*Math.sin(phase+Math.PI),
  pitchSum:pitchSum*pitchScale,yawSum:yawSum*yawScale};
}
