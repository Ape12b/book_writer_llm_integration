import {describe,it,expect} from 'vitest';
// @ts-expect-error The browser-only ES module intentionally has no runtime TypeScript dependency.
import {WhaleFlight,planTrip,orbit,FLIGHT,dot,unit,length,clearOfIsland} from '../public/whale/flight.mjs';

describe('forward-swimming whale paths',()=>{
 it('rejects reverse, island-interior and distant targets',()=>{
  const f=new WhaleFlight(),p=f.pose.p,t=f.pose.t;
  expect(f.target([p[0]-t[0]*2,p[1]-t[1]*2]).ok).toBe(false);
  expect(f.target([0,0]).ok).toBe(false);
  expect(f.target([9,9]).ok).toBe(false);
  expect(f.mode).toBe('orbit');
 });
 it('keeps orbit motion slow, finite and outside the island',()=>{
  const f=new WhaleFlight();let last=f.pose.p;
  for(let i=0;i<3200;i++){
   const p=f.update(.025);expect(p.p.every(Number.isFinite)).toBe(true);
   expect(clearOfIsland(p.p)).toBe(true);expect(length([p.p[0]-last[0],p.p[1]-last[1]])).toBeLessThan(.0122);last=p.p;
  }
  expect(f.theta).toBeGreaterThan(Math.PI*2);
 });
 it('passes through the chosen point and rejoins with continuous forward motion',()=>{
  const f=new WhaleFlight(),target:[number,number]=[-1,-3],start=f.pose,trip=planTrip({...start,theta:f.theta},target);
  expect(trip.ok).toBe(true);expect(dot(start.t,trip.outward.atDistance(0).t)).toBeCloseTo(1,8);
  expect(dot(trip.outward.atDistance(trip.outward.length).t,trip.back.atDistance(0).t)).toBeCloseTo(1,8);
  expect(dot(trip.back.atDistance(trip.back.length).t,orbit(trip.join).t)).toBeCloseTo(1,8);
  expect(f.target(target).ok).toBe(true);let last=f.pose,best=Infinity,returned=false;
  for(let i=0;i<2200;i++){
   const pose=f.update(.02),distance=length([pose.p[0]-last.p[0],pose.p[1]-last.p[1]]);
   expect(distance).toBeLessThan(.0098);expect(dot(pose.t,last.t)).toBeGreaterThan(.9998);
   expect(clearOfIsland(pose.p)).toBe(true);expect(length(pose.curvature)).toBeLessThan(1/FLIGHT.minRadius+.015);
   best=Math.min(best,length([pose.p[0]-target[0],pose.p[1]-target[1]]));last=pose;
   if(f.visits===1&&f.mode==='orbit'){returned=true;break;}
  }
  expect(best).toBeLessThan(.012);expect(returned).toBe(true);expect(f.lastVisit).toEqual(target);
 });
 it('retargets from the current pose without snapping or changing direction',()=>{
  const f=new WhaleFlight();expect(f.target([-1,-3.5]).ok).toBe(true);
  for(let i=0;i<70;i++)f.update(.02);
  const before={p:[...f.pose.p],t:[...f.pose.t]},t=f.pose.t;
  const point=[before.p[0]+t[0]*1.2,before.p[1]+t[1]*1.2];
  expect(f.target(point).ok).toBe(true);expect(f.pose.p).toEqual(before.p);expect(f.pose.t).toEqual(before.t);
  const after=f.update(.02);expect(dot(after.t,before.t)).toBeGreaterThan(.9998);
  expect(dot(unit([after.p[0]-before.p[0],after.p[1]-before.p[1]]),before.t)).toBeGreaterThan(.999);
 });
});
