import { describe, expect, it } from 'vitest';
import { CAPTURE_LIMITS, parseCaptureRequest } from '@nocturne/domain';
import {
  IdempotencyKeys, changeCaptureProject, chooseProject, cleanQuote, deriveTitle, hasProblems, initialForm, isEdited, quoteProblem, signature, sourceKey, toRequest, validateForm,
  type CaptureSeed, type ReadingSelection
} from './captureLogic';

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const selection = (quote = 'The gate stood open. Nobody had opened it.'): ReadingSelection => ({
  bookTitle: 'The Lantern Orchard', locationLabel: 'Chapter One · 12%',
  reading: {
    bookId: U(1), bookRevision: 1,
    locator: { v: 1, kind: 'epub', sourceId: U(2), sourceRevision: 1, spineIndex: 1, spineId: 'c1', anchor: 3, offset: 4, progression: 0.12, quote: quote.slice(0, 60) },
    quote, prefix: 'before ', suffix: ' after'
  }
});
const reading = (quote?: string): CaptureSeed => ({ kind: 'reading', selection: selection(quote) });
const assistant = (text = 'The orchard is a metaphor for patience. It also hides a door.'): CaptureSeed => ({
  kind: 'assistant', messageId: U(5), answerText: text, citedChunkIds: [U(6)], assistantName: 'Helper', modelId: 'chat-m', placeTitle: 'The Lantern Orchard', selection: null, preferredProjectId: null
});

describe('deriveTitle', () => {
  it('uses the first sentence', () => expect(deriveTitle('The gate stood open. Nobody had opened it.')).toBe('The gate stood open'));
  it('cuts a long sentence at a word and says so', () => {
    const t = deriveTitle('word '.repeat(60));
    expect(t.length).toBeLessThanOrEqual(81);
    expect(t.endsWith('…')).toBe(true);
    expect(t).not.toMatch(/\swor…$/);
  });
  it('strips markdown marks and never returns empty', () => {
    expect(deriveTitle('## **Bold idea** here')).toBe('Bold idea here');
    expect(deriveTitle('   \n ')).toBe('Idea from my reading');
    expect(deriveTitle('***', 'x')).toBe('x');
  });
  it('is always short enough to be a valid title', () => {
    for (const s of ['a'.repeat(5000), 'é'.repeat(300) + '. next', '? ! .', 'x. '.repeat(100)]) expect(deriveTitle(s).length).toBeLessThanOrEqual(CAPTURE_LIMITS.maxTitle);
  });
});

describe('initial form', () => {
  it('a reading capture starts with the passage as the title and an empty body (the quote is kept as provenance)', () => {
    expect(initialForm(reading(), U(9))).toEqual({ projectId: U(9), title: 'The gate stood open', body: '', tags: '', purpose:'reference' });
  });
  it('an assistant capture starts with the answer as the editable body', () => {
    const f = initialForm(assistant(), U(9));
    expect(f.body).toBe('The orchard is a metaphor for patience. It also hides a door.');
    expect(f.title).toBe('The orchard is a metaphor for patience');
    expect(f.purpose).toBe('idea');
  });
});

describe('story destination and associations', () => {
  it('switches stories without carrying another story’s lore or manuscript destinations', () => {
    const form = {...initialForm(reading(),U(9)),body:'Keep the hesitation.',adaptation:'Use it at the sea gate.',
      loreIds:[U(11),U(12)],placements:[{kind:'document' as const,id:U(13)}]};
    const next = changeCaptureProject(form,U(20));
    expect(next).toMatchObject({projectId:U(20),body:form.body,adaptation:form.adaptation,purpose:'reference',loreIds:[],placements:[]});
    expect(next.title).toBe(form.title);
    expect(form.loreIds).toEqual([U(11),U(12)]);
    expect(changeCaptureProject(form,U(9))).toBe(form);
  });
  it('different purpose or lore associations require a new idempotency key; checkbox order does not', () => {
    const seed=reading(), form=initialForm(seed,U(9));
    expect(signature(seed,{...form,purpose:'idea'})).not.toBe(signature(seed,form));
    expect(isEdited(form,{...form,purpose:'idea'})).toBe(true);
    expect(signature(seed,{...form,loreIds:[U(11)]})).not.toBe(signature(seed,form));
    expect(isEdited(form,{...form,loreIds:[U(11)]})).toBe(true);
    expect(signature(seed,{...form,loreIds:[U(11),U(12),U(11)]})).toBe(signature(seed,{...form,loreIds:[U(12),U(11)]}));
  });
  it('keeps the reference source immutable when connecting existing lore in another story', () => {
    const seed=reading(), form={...initialForm(seed,U(30)),loreIds:[U(12),U(11),U(12)]};
    const request=parseCaptureRequest(toRequest(seed,form,U(52)));
    expect(request).toMatchObject({projectId:U(30),purpose:'reference',loreIds:[U(11),U(12)],body:''});
    expect(request.source.kind === 'reading' && request.source.quote).toBe(selection().reading.quote);
    expect(request.placements).toBeUndefined();
  });
  it('omits new optional fields for a legacy form and refuses too many associations', () => {
    const legacy={projectId:U(9),title:'Old note',body:'Own words',tags:''};
    const request=toRequest(reading(),legacy,U(53));
    expect(Object.hasOwn(request,'purpose')).toBe(false);
    expect(Object.hasOwn(request,'loreIds')).toBe(false);
    expect(validateForm({...legacy,loreIds:Array.from({length:51},(_,i)=>U(i+100))}).loreIds).toContain('50');
  });
});

describe('chooseProject', () => {
  const ids = [U(1), U(2), U(3)];
  it('prefers the page project, then the last choice, then the active project', () => {
    expect(chooseProject(ids, { preferred: U(3), last: U(2), active: U(1) })).toBe(U(3));
    expect(chooseProject(ids, { last: U(2), active: U(1) })).toBe(U(2));
    expect(chooseProject(ids, { active: U(1) })).toBe(U(1));
  });
  it('ignores a remembered project that no longer exists', () => {
    expect(chooseProject(ids, { last: U(9), active: U(2) })).toBe(U(2));
    expect(chooseProject(ids, { last: U(9) })).toBe('');
  });
  it('picks the only project, and nothing when there is none', () => {
    expect(chooseProject([U(7)], {})).toBe(U(7));
    expect(chooseProject([], { last: U(7) })).toBe('');
  });
});

describe('edited and valid', () => {
  const f = initialForm(reading(), U(1));
  it('detects an edit in any field and nothing otherwise', () => {
    expect(isEdited(f, { ...f })).toBe(false);
    for (const k of ['projectId', 'title', 'body', 'tags'] as const) expect(isEdited(f, { ...f, [k]: f[k] + 'x' })).toBe(true);
  });
  it('requires a project and a title, and reports size limits', () => {
    expect(validateForm({ ...f, projectId: '' }).project).toBeTruthy();
    expect(validateForm({ ...f, title: '   ' }).title).toBeTruthy();
    expect(validateForm({ ...f, body: 'x'.repeat(CAPTURE_LIMITS.maxBody + 1) }).body).toBeTruthy();
    expect(validateForm({ ...f, tags: 'a'.repeat(CAPTURE_LIMITS.maxTagLength + 1) }).tags).toBeTruthy();
    expect(hasProblems(validateForm(f))).toBe(false);
  });
});

describe('idempotency keys', () => {
  const seed = reading();
  const form = initialForm(seed, U(1));
  const counter = () => { let n = 0; return () => U(100 + ++n); };

  it('the same content keeps its key (a double click or a retry cannot make a second note)', () => {
    const keys = new IdempotencyKeys(counter());
    const a = keys.keyFor(signature(seed, form));
    expect(keys.keyFor(signature(seed, { ...form }))).toBe(a);
  });
  it('changed content gets a new key, because the same key with other content is refused as a conflict', () => {
    const keys = new IdempotencyKeys(counter());
    const a = keys.keyFor(signature(seed, form));
    const b = keys.keyFor(signature(seed, { ...form, body: 'my thought' }));
    expect(b).not.toBe(a);
    expect(keys.keyFor(signature(seed, { ...form, body: 'my thought' }))).toBe(b);
  });
  it('every field that changes the request changes the signature; irrelevant spacing does not', () => {
    const base = signature(seed, form);
    expect(signature(seed, { ...form, title: form.title + '!' })).not.toBe(base);
    expect(signature(seed, { ...form, body: 'x' })).not.toBe(base);
    expect(signature(seed, { ...form, tags: 'a' })).not.toBe(base);
    expect(signature(seed, { ...form, projectId: U(2) })).not.toBe(base);
    expect(signature(reading('Another passage.'), form)).not.toBe(base);
    expect(signature(seed, { ...form, title: ` ${form.title} ` })).toBe(base);
    expect(signature(seed, { ...form, tags: 'a,  b' })).toBe(signature(seed, { ...form, tags: 'a;b' }));
  });
  it('going back to earlier content after an edit is a new save with a new key (never reuses a key for content it was not used with)', () => {
    const keys = new IdempotencyKeys(counter());
    const a = keys.keyFor(signature(seed, form));
    keys.keyFor(signature(seed, { ...form, body: 'x' }));
    expect(keys.keyFor(signature(seed, form))).not.toBe(a);
  });
});

describe('requests', () => {
  it('a reading request passes the server validation', () => {
    const f = { ...initialForm(reading(), U(1)), tags: 'idea, Idea, door' };
    const r = parseCaptureRequest(toRequest(reading(), f, U(50)));
    expect(r.tags).toEqual(['idea', 'door']);
    expect(r.source.kind).toBe('reading');
  });
  it('an assistant request names the stored answer and, when known, the book selection', () => {
    const s: CaptureSeed = { ...(assistant() as Extract<CaptureSeed, { kind: 'assistant' }>), selection: selection() };
    const r = parseCaptureRequest(toRequest(s, initialForm(s, U(1)), U(51)));
    expect(r.source.kind === 'assistant' && r.source.messageId === U(5) && r.source.reading?.bookId === U(1) && r.source.citedChunkIds[0] === U(6)).toBe(true);
    expect(sourceKey(s)).toContain(U(5));
  });
  it('keeps personal adaptation and chosen placements separate from the original passage', () => {
    const seed = reading();
    const originalQuote = seed.kind === 'reading' ? seed.selection.reading.quote : '';
    const form = { ...initialForm(seed, U(9)), body:'A moment of hesitation.', adaptation:'Use the open gate as a false invitation.', placements:[{kind:'act' as const,id:U(12)}] };
    const request = parseCaptureRequest(toRequest(seed, form, U(55)));
    expect(request.projectId).toBe(U(9));
    expect(request.adaptation).toBe(form.adaptation);
    expect(request.placements).toEqual(form.placements);
    expect(request.source.kind === 'reading' && request.source.quote).toBe(originalQuote);
    expect(signature(seed, form)).not.toBe(signature(seed, { ...form, adaptation:'' }));
    expect(signature(seed, form)).not.toBe(signature(seed, { ...form, placements:[] }));
    expect(isEdited(initialForm(seed, U(9)), form)).toBe(true);
  });
  it('keeps a manuscript source attached when the destination is a different project', () => {
    const seed:CaptureSeed = { kind:'manuscript', sourceTitle:'The original chapter', locationLabel:'Paragraph 2',
      source:{kind:'manuscript',documentId:U(20),documentRevision:4,blockId:'paragraph-two',quote:'She chose the sea.',prefix:'',suffix:''} };
    const request = parseCaptureRequest(toRequest(seed, initialForm(seed, U(30)), U(56)));
    expect(request.projectId).toBe(U(30));
    expect(request.source).toEqual(seed.source);
    expect(initialForm(seed, U(30)).body).toBe('');
  });
  it('allows an image-only PDF capture to stay unassigned and preserves its original crop', () => {
    const seed:CaptureSeed = { kind:'pdf-region', sourceTitle:'Scanned letters', locationLabel:'Page 1', source:{
      kind:'pdf-region',bookId:U(1),bookRevision:1,
      locator:{v:1,kind:'pdf',sourceId:U(2),sourceRevision:1,pageIndex:0,pageCount:3,offset:0,quote:''},
      rect:{x:.1,y:.2,width:.4,height:.3},rotation:0,
      imageDataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cL1sAAAAASUVORK5CYII=',
      extraction:{status:'pending',rawText:'',correctedText:'',engine:null,language:null}
    }};
    const form = initialForm(seed, U(9));
    expect(form.title).toBe('Reference from a selected region');
    expect(form.purpose).toBe('reference');
    const request = parseCaptureRequest(toRequest(seed, form, U(57)));
    expect(request.source).toEqual(seed.source);
    expect(request.placements).toBeUndefined();
    expect(request.body).toBe('');
  });
  it('validates adaptation length without silently trimming the user’s intended use', () => {
    const form = { ...initialForm(reading(), U(9)), adaptation:'a'.repeat(CAPTURE_LIMITS.maxBody + 1) };
    expect(validateForm(form).adaptation).toContain('at most');
  });
});

describe('quotes', () => {
  it('collapses whitespace and removes control characters', () => expect(cleanQuote(' a\u0000 b\n\n c\u0007 ')).toBe('a b c'));
  it('refuses an empty or too long passage instead of cutting it', () => {
    expect(quoteProblem('')).toBeTruthy();
    expect(quoteProblem('x'.repeat(CAPTURE_LIMITS.maxQuote))).toBeNull();
    expect(quoteProblem('x'.repeat(CAPTURE_LIMITS.maxQuote + 1))).toContain('Select at most');
  });
});
