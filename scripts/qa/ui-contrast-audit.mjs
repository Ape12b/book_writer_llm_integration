// Codex-assisted UI refinement: audit actual shared token pairs, without dependencies.
import { readFileSync, writeFileSync } from 'node:fs';
const source=readFileSync(new URL('../../apps/desktop/src/ui/theme/tokens.css',import.meta.url),'utf8');
const tokens=new Map([...source.matchAll(/--(pp-[\w-]+)\s*:\s*(#[0-9a-f]{6}|var\(--[\w-]+\))/gi)].map(m=>[m[1],m[2]]));
function resolve(name,seen=new Set()){
  if(seen.has(name))throw Error(`Cyclic token ${name}`);
  seen.add(name);const value=tokens.get(name);if(!value)throw Error(`Missing color ${name}`);
  return value.startsWith('#')?value:resolve(value.slice(6,-1),seen);
}
function luminance(hex){const c=hex.slice(1).match(/../g).map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return c[0]*.2126+c[1]*.7152+c[2]*.0722;}
const cases=[
  ['Primary text','pp-ivory','pp-panel',4.5],['Raised primary text','pp-ivory','pp-panel-2',4.5],
  ['Secondary text','pp-ivory-muted','pp-panel-2',4.5],['Metadata','pp-metadata','pp-panel-2',4.5],
  ['Inactive controls','pp-ivory-muted','pp-input',4.5],['Selected tab text','pp-ivory','pp-selected',4.5],
  ['Gold label','pp-brass','pp-panel-2',4.5],['Teal label','pp-teal','pp-panel-2',4.5],
  ['Primary action text','pp-abyss','pp-brass',4.5],['Document text','pp-ink','pp-parchment',4.5],
  ['Input boundary','pp-line','pp-input',3],['Raised control boundary','pp-line','pp-panel-2',3],
  ['Keyboard focus','pp-focus','pp-panel-2',3],['Chart encoding','pp-teal','pp-panel',3]
];
const checks=cases.map(([label,foreground,background,minimum])=>{const fg=resolve(foreground),bg=resolve(background),a=luminance(fg),b=luminance(bg),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);return {label,foreground:fg,background:bg,ratio:Number(ratio.toFixed(2)),minimum,pass:ratio>=minimum};});
const pageSource=readFileSync(new URL('../../apps/desktop/src/ui/reader/page-tone.css',import.meta.url),'utf8');
for(const match of pageSource.matchAll(/\.pp-page-tone(?:\[data-page-tone='([^']+)'\])?\s*\{([^}]+)\}/g)){
  const mode=match[1]??'dark';
  const colors=new Map([...match[2].matchAll(/--(page-[\w-]+)\s*:\s*(#[0-9a-f]{6})/gi)].map(pair=>[pair[1],pair[2]]));
  for(const key of ['page-fg','page-muted']){
    const foreground=colors.get(key),background=colors.get('page-bg');
    const a=luminance(foreground),b=luminance(background),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    checks.push({label:`${mode} document ${key==='page-fg'?'text':'metadata'}`,foreground,background,ratio:Number(ratio.toFixed(2)),minimum:4.5,pass:ratio>=4.5});
  }
}
const report={method:'WCAG sRGB relative luminance, opaque shared-token pairs. Rendered artwork and local overrides require separate visual review.',checks};
writeFileSync(new URL('../../design/plunder_and_prose/hold/preview/lookout-refinement/contrast.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
for(const check of checks)console.log(`${check.pass?'PASS':'FAIL'} ${check.label}: ${check.ratio}:1 (minimum ${check.minimum}:1)`);
if(checks.some(c=>!c.pass))process.exitCode=1;
