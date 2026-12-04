import { AppError } from './errors';
import { isUuid } from './settings';
import type { BrainstormNote, LoreEntry, NotePlacementTarget } from './lore';

export type JournalTarget = {kind:'all'} | {kind:'unassigned'} | {kind:'act';id:string} | {kind:'document';id:string} | {kind:'lore';id:string} | {kind:'section';id:string;blockId:string};
export type JournalSummaryTarget = {kind:'act'|'document';id:string};
export type JournalSubjectType = 'note'|'lore';
export interface JournalAssignment {
  id:string; projectId:string; subjectType:JournalSubjectType; subjectId:string;
  target:NotePlacementTarget; targetTitle:string; state:'ok'|'deleted'|'missing'; createdAt:string;
}
export interface JournalContext {projectId:string;target:JournalTarget;notes:BrainstormNote[];lore:LoreEntry[];assignments:JournalAssignment[];truncated?:boolean}
export interface CachedJournalSummary {text:string;generatedAt:string;profileId:string;modelId:string;profileRevision?:number;connectionRevision?:number;fingerprint:string;documentCount:number;rulesVersion:1}
export interface JournalSummaryView {projectId:string;target:JournalSummaryTarget;state:'missing'|'fresh'|'stale';summary:CachedJournalSummary|null;reason:string|null}
export interface JournalSummaryRun {runId:string;projectId:string;target:JournalSummaryTarget;phase:'queued'|'running'|'done'|'cancelled'|'failed';completed:number;total:number;message:string;error:string|null}
export const JOURNAL_SUMMARY_LIMITS = {maxDocuments:500,maxSourceChars:2_000_000,batchChars:12_000,maxCalls:100,maxJobMs:300_000,maxOutputChars:1200,maxConcurrentJobs:1,promptVersion:1} as const;
export function parseJournalTarget(raw:unknown):JournalTarget {
  const v=raw as Record<string,unknown> | null;
  if (v?.kind==='all'||v?.kind==='unassigned') return {kind:v.kind};
  if (!v || !isUuid(v.id)) throw new AppError('VALIDATION','Choose a journal context');
  if (v.kind==='act'||v.kind==='document'||v.kind==='lore') return {kind:v.kind,id:v.id};
  if (v.kind==='section'&&typeof v.blockId==='string'&&/^[A-Za-z0-9_.-]{1,100}$/.test(v.blockId)) return {kind:'section',id:v.id,blockId:v.blockId};
  throw new AppError('VALIDATION','Choose a valid journal context');
}
export function parseJournalSummaryTarget(raw:unknown):JournalSummaryTarget {
  const v=parseJournalTarget(raw);
  if (v.kind!=='act'&&v.kind!=='document') throw new AppError('VALIDATION','Choose an act, chapter or scene to summarize');
  return v;
}
export function parseJournalSubject(raw:unknown):JournalSubjectType {
  if (raw!=='note'&&raw!=='lore') throw new AppError('VALIDATION','Choose an idea or lore entry');
  return raw;
}
