import {describe,it,expect} from 'vitest';
// @ts-expect-error Browser physics is a standalone ES module with no runtime TypeScript dependency.
import {SwimRound,WATER,planeCrossing} from '../public/whale/swim-physics.mjs';
// @ts-expect-error Shared browser articulation is a standalone ES module.
import {SPINE_LIMITS,spinePose} from '../public/whale/swim-articulation.mjs';

describe('whale swimming forces and round rules',()=>{
 it('tail impulse accelerates a massive body and drag slows it after release',()=>{
  const a=new SwimRound(),b=new SwimRound();a.start();b.start();a.setControls({tail:true});a.tick(5);b.tick(5);
  expect(a.strokes).toBeGreaterThan(0);expect(a.snapshot().speed).toBeGreaterThan(b.snapshot().speed+1);
  const speed=a.snapshot().speed;a.setControls({tail:false});a.tick(5);expect(a.snapshot().speed).toBeLessThan(speed);
  expect(a.snapshot().forces.dragForward).toBeLessThan(0);
 });
 it('asymmetric fin forces produce opposite torques and curved paths',()=>{
  const left=new SwimRound(),right=new SwimRound();left.start();right.start();left.setControls({left:true});right.setControls({right:true});
  left.tick(5);right.tick(5);expect(left.yaw).toBeLessThan(-.1);expect(right.yaw).toBeGreaterThan(.1);
  expect(left.position.x).toBeLessThan(0);expect(right.position.x).toBeGreaterThan(0);
  expect(left.position.x).toBeCloseTo(-right.position.x,7);expect(Math.abs(left.position.y)).toBeLessThan(.5);
  expect(left.roll).toBeLessThan(0);expect(right.roll).toBeGreaterThan(0);
 });
 it('uses a fixed integration step independent of render frame rate',()=>{
  const slow=new SwimRound(),fast=new SwimRound();slow.start();fast.start();slow.setControls({tail:true,right:true});fast.setControls({tail:true,right:true});
  slow.setControls({up:true});fast.setControls({up:true});
  for(let i=0;i<120;i++)slow.tick(1/30);for(let i=0;i<480;i++)fast.tick(1/120);
  expect(slow.position.x).toBeCloseTo(fast.position.x,6);expect(slow.velocity.z).toBeCloseTo(fast.velocity.z,6);expect(slow.yaw).toBeCloseTo(fast.yaw,6);
  expect(slow.position.y).toBeCloseTo(fast.position.y,6);expect(slow.pitch).toBeCloseTo(fast.pitch,6);
 });
 it('pauses active time and ends at exactly 60 active seconds',()=>{
  const r=new SwimRound();r.start();r.tick(8);r.pause();const held={...r.position};r.tick(100);
  expect(r.elapsed).toBeCloseTo(8,8);expect(r.position).toEqual(held);r.resume();r.tick(70);
  expect(r.phase).toBe('finished');expect(r.elapsed).toBe(WATER.duration);const end={...r.position};r.tick(2);expect(r.position).toEqual(end);
 });
 it('scores a cleared gate only once and waits for the tail to cross',()=>{
  const r=new SwimRound();r.start();
  while(r.gates[0].status==='ahead')r.tick(.01);
  expect(r.score).toBe(0);
  expect(r.gates[0].status).toBe('entering');r.tick(3);expect(r.score).toBe(1);r.tick(.2);expect(r.score).toBe(1);
 });
 it('requires an actual forward plane crossing inside the aperture',()=>{
  const gate={center:{x:0,y:0,z:0},normal:{x:0,y:0,z:-1}};
  expect(planeCrossing({x:0,y:0,z:1},{x:0,y:0,z:-1},gate).radius).toBeCloseTo(0);
  expect(planeCrossing({x:3,y:0,z:1},{x:3,y:0,z:-1},gate).radius).toBeGreaterThan(WATER.ringRadius);
  expect(planeCrossing({x:0,y:0,z:-1},{x:0,y:0,z:1},gate)).toBeNull();
 });
 it('climbs and dives through lift and pitching, without an altitude reset',()=>{
  const up=new SwimRound(),down=new SwimRound();up.start();down.start();
  up.setControls({up:true});down.setControls({down:true});up.tick(5);down.tick(5);
  expect(up.pitch).toBeGreaterThan(.25);expect(up.position.y).toBeGreaterThan(1);
  expect(down.pitch).toBeLessThan(-.25);expect(down.position.y).toBeCloseTo(-up.position.y,7);
  const height=up.position.y,pitch=up.pitch;up.setControls({up:false});up.tick(8);
  expect(up.position.y).toBeGreaterThan(height);expect(Math.abs(up.pitch)).toBeLessThan(pitch*.25);
 });
 it('opposing steering/pitch commands cancel and neutral buoyancy holds a level glide',()=>{
  const r=new SwimRound();r.start();r.setControls({left:true,right:true,up:true,down:true});r.tick(5);
  expect(r.yaw).toBeCloseTo(0,9);expect(r.pitch).toBeCloseTo(0,9);expect(r.position.y).toBeCloseTo(0,9);
 });
 it('a short tail tap queues one stroke and holding respects the stroke cadence',()=>{
  const r=new SwimRound();r.start();r.setControls({tail:true});r.setControls({tail:false});r.tick(.1);
  expect(r.strokes).toBe(1);r.tick(2);expect(r.strokes).toBe(1);
  r.setControls({tail:true});r.tick(5);expect(r.strokes).toBeLessThanOrEqual(1+Math.ceil(5/WATER.strokeInterval));
 });
 it('fin authority depends on forward water flow rather than rotating at rest',()=>{
  const still=new SwimRound(),moving=new SwimRound();still.start();moving.start();still.velocity={x:0,y:0,z:0};
  still.setControls({right:true,up:true});moving.setControls({right:true,up:true});still.tick(.3);moving.tick(.3);
  expect(Math.abs(still.yaw)).toBeLessThan(Math.abs(moving.yaw)*.05);
  expect(Math.abs(still.pitch)).toBeLessThan(Math.abs(moving.pitch)*.05);
 });
 it('three-dimensional gates include climb and dive and reject vertical aperture misses',()=>{
  const r=new SwimRound();r.start();r.finishGate(r.gates[0],true);
  const gate=r.gates.find((g: {status:string})=>g.status==='ahead');
  expect(Math.abs(gate.center.y)).toBeGreaterThan(1);expect(Math.abs(gate.normal.y)).toBeGreaterThan(.05);
  expect(planeCrossing({x:0,y:3,z:1},{x:0,y:3,z:-1},{center:{x:0,y:0,z:0},normal:{x:0,y:0,z:-1}}).radius).toBe(3);
 });
 it('keeps long combined steering finite with bounded pitch, bank and soft altitude boundary',()=>{
  const r=new SwimRound();r.start();r.setControls({tail:true,right:true,up:true});r.tick(60);
  expect(Object.values(r.position).every(Number.isFinite)).toBe(true);
  expect(Math.abs(r.pitch)).toBeLessThanOrEqual(WATER.maxPitch);expect(Math.abs(r.roll)).toBeLessThanOrEqual(WATER.maxRoll);
  expect(Math.abs(r.position.y)).toBeLessThan(WATER.depthSoftLimit+3);
 });
 it('bounds each coarse spinal joint and the whole chain even at extreme inputs',()=>{
  for(let i=0;i<200;i++){
   const pose=spinePose({strokePhase:i*.11,effort:1,bendYaw:100,bendPitch:-100,rollRate:100});
   let pitch=0,yaw=0,twist=0;
   pose.joints.forEach((j: {pitch:number;yaw:number;twist:number},index:number)=>{
    expect(Math.abs(j.pitch)).toBeLessThanOrEqual(SPINE_LIMITS.pitch[index]+1e-12);
    expect(Math.abs(j.yaw)).toBeLessThanOrEqual(SPINE_LIMITS.yaw[index]+1e-12);
    pitch+=Math.abs(j.pitch);yaw+=Math.abs(j.yaw);twist+=Math.abs(j.twist);
   });
   expect(pitch).toBeLessThanOrEqual(SPINE_LIMITS.totalPitch+1e-12);
   expect(yaw).toBeLessThanOrEqual(SPINE_LIMITS.totalYaw+1e-12);
   expect(twist).toBeLessThanOrEqual(SPINE_LIMITS.totalTwist+1e-12);
   expect(Math.abs(pose.headPitch)).toBeLessThanOrEqual(SPINE_LIMITS.head);
  }
 });
 it('grows propulsion motion toward the tail and curves continuously with physical turn rate',()=>{
  const straight=spinePose({strokePhase:1,effort:.2,bendYaw:0}),turn=spinePose({strokePhase:1,effort:.2,bendYaw:.2});
  expect(straight.yawSum).toBe(0);expect(turn.joints.every((j: {yaw:number})=>j.yaw>0)).toBe(true);
  expect(turn.joints[0].yaw).toBeLessThan(turn.joints[6].yaw);
  const next=spinePose({strokePhase:1.001,effort:.2,bendYaw:.2001});
  expect(Math.abs(next.joints[9].pitch-turn.joints[9].pitch)).toBeLessThan(.001);
 });
 it('flipper torque rolls into the turn before substantial heading change',()=>{
  for(const direction of [-1,1]){
   const r=new SwimRound();r.start();r.setControls({left:direction<0,right:direction>0});r.tick(.75);
   expect(r.roll*direction).toBeGreaterThan(.10);
   expect(Math.abs(r.roll)).toBeGreaterThan(Math.abs(r.yaw)*2);
   r.tick(2.25);expect(r.roll*direction).toBeGreaterThan(20*Math.PI/180);
   expect(r.yaw*direction).toBeGreaterThan(.10);expect(r.position.x*direction).toBeGreaterThan(.2);
   expect(r.snapshot().forces.bankTurnForce*direction).toBeGreaterThan(100);
  }
 });
 it('bank-induced inward force follows actual body roll when counter-steering',()=>{
  const r=new SwimRound();r.start();r.setControls({right:true});r.tick(3);
  r.setControls({right:false,left:true});r.tick(.1);
  expect(r.roll).toBeGreaterThan(.2);expect(r.snapshot().forces.bankTurnForce).toBeGreaterThan(0);
  r.tick(3);expect(r.roll).toBeLessThan(-.2);expect(r.snapshot().forces.bankTurnForce).toBeLessThan(0);
 });
 it('release levels the bank through force and damping without snapping upright',()=>{
  const r=new SwimRound();r.start();r.setControls({right:true,tail:true});r.tick(3);
  const bank=r.roll;r.setControls({right:false,tail:false});r.tick(.05);
  expect(r.roll).toBeGreaterThan(bank*.9);r.tick(5);
  expect(Math.abs(r.roll)).toBeLessThan(.05);expect(Math.abs(r.yawRate)).toBeLessThan(.02);
 });
 it('climb/dive visibly flexes the middle torso in opposite directions',()=>{
  for(const direction of [-1,1]){
   const r=new SwimRound();r.start();r.setControls({up:direction>0,down:direction<0});r.tick(3);
   const pose=spinePose({...r.snapshot(),strokePhase:0,effort:0});
   const middle=pose.joints.slice(1,5).reduce((sum:number,j:{pitch:number})=>sum+j.pitch,0);
   expect(middle*direction).toBeLessThan(-.15);
   expect(Math.abs(pose.joints[3].pitch)).toBeGreaterThan(Math.abs(pose.joints[0].pitch)*2);
   const bend=Math.abs(r.bendPitch);r.setControls({up:false,down:false});r.tick(5);
   expect(Math.abs(r.bendPitch)).toBeLessThan(bend*.5);
  }
 });
 it('the tail follows a new torso bend after a delay and all rotations remain bounded',()=>{
  const r=new SwimRound();r.start();r.setControls({up:true});r.tick(.3);
  expect(Math.abs(r.tailFollowPitch)).toBeLessThan(Math.abs(r.bendPitch));
  const pose=spinePose(r.snapshot());
  expect(pose.pitchSum).toBeLessThanOrEqual(SPINE_LIMITS.totalPitch+1e-9);
  expect(pose.joints.every((j:{pitch:number},i:number)=>Math.abs(j.pitch)<=SPINE_LIMITS.pitch[i]+1e-9)).toBe(true);
 });
});
