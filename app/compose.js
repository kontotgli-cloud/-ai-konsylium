// AI Konsylium PWA J · compose.js (Claude, 22.12.2026)
// Wierny port providers/base.py::compose_manual_text, _compose i check_stage_input z B1 rev2
// (base.py SHA-256 31cd7e844701c90ee76b485dcfcbafb921cba52e91321d9d7896c4c924b7ad75).
// Te same reguły, kolejność kontroli i komunikaty. Błąd wejścia → LocalRefusal (jak w Pythonie).
// Przypadki, w których Python zgłasza inny wyjątek, odwzorowano nazwą klasy:
//   TypeError("unhashable type: 'list'|'dict'") dla etapu/zakresu będącego tablicą lub obiektem;
//   UnicodeEncodeError, gdy identyfikator recenzji ma samotny surogat (Python nie sprawdza go wcześniej).
// Jawne różnice zakresu: JS nie odróżnia 1 od 1.0 (Python odrzuca float jako version) i nie ma
// bezpiecznych liczb całkowitych > 2^53-1 (Python je przyjmuje). Silnik podaje wersje jako małe int.

'use strict';
import { canonical, shaTextSync, compareCodePoints } from './canon.js';

export const STAGES = Object.freeze(['analysis', 'review', 'synthesis', 'acceptance']);
export const NEW_STAGES = Object.freeze(['synthesis', 'acceptance']);
export const SCOPES = Object.freeze(['coherence', 'sources']);

export class LocalRefusal extends Error {
  constructor(message) { super(message); this.name = 'LocalRefusal'; }
}

// str.isspace() w CPython 3.13 (Unicode 15.1): str.strip() bez argumentu usuwa dokładnie te znaki
export const PY_WHITESPACE = new Set([0x9, 0xa, 0xb, 0xc, 0xd, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029,
  0x202f, 0x205f, 0x3000]);
export function pyIsBlank(s) { for (let i = 0; i < s.length; i++) if (!PY_WHITESPACE.has(s.charCodeAt(i))) return false; return true; }

const isDict = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const pyTypeName = v => Array.isArray(v) ? 'list' : 'dict';
function pyIn(v, items) {                       // `v in frozenset(...)` z wyjątkiem dla typów niehashowalnych
  if (v !== null && typeof v === 'object') throw new TypeError(`unhashable type: '${pyTypeName(v)}'`);
  return items.includes(v);
}
const isId = v => typeof v === 'string' && v !== '';
const isPositiveInt = v => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const SHA_RE = /^[0-9a-f]{64}$/;
const isSha = v => typeof v === 'string' && SHA_RE.test(v);
const nonblank = v => typeof v === 'string' && !pyIsBlank(v);
function utf8Ok(o) {
  if (typeof o === 'string') return o.isWellFormed();
  if (Array.isArray(o)) return o.every(utf8Ok);
  if (isDict(o)) return Object.keys(o).every(k => k.isWellFormed() && utf8Ok(o[k]));
  return true;
}
function thaw(o) {                              // głęboka kopia (Python: freeze → thaw)
  if (Array.isArray(o)) return o.map(thaw);
  if (isDict(o)) { const r = {}; for (const k of Object.keys(o)) Object.defineProperty(r, k, {value: thaw(o[k]), enumerable: true, writable: true, configurable: true}); return r; }
  return o;
}
const sameKeys = (o, keys) => { const k = Object.keys(o); return k.length === keys.length && keys.every(x => Object.prototype.hasOwnProperty.call(o, x)); };
const get = (o, k) => Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null;   // dict.get → None
// Python zgłasza UnicodeEncodeError dopiero przy kodowaniu gotowego JSON (ensure_ascii=False zostawia surogat).
// Odtwarzamy dokładny komunikat CPython: pozycja w punktach kodowych, ciąg kolejnych surogatów jako zakres.
function pyQuote(s) {
  let o = '"';
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (ch === '"') o += '\\"'; else if (ch === '\\') o += '\\\\';
    else if (c === 8) o += '\\b'; else if (c === 12) o += '\\f'; else if (c === 10) o += '\\n'; else if (c === 13) o += '\\r'; else if (c === 9) o += '\\t';
    else if (c < 0x20) o += '\\u' + c.toString(16).padStart(4, '0');
    else o += ch;
  }
  return o + '"';
}
function pyDumpsLoose(v) {                       // tylko do komunikatu błędu: kolejność kluczy jak canonical
  if (typeof v === 'string') return pyQuote(v);
  if (Array.isArray(v)) return '[' + v.map(pyDumpsLoose).join(',') + ']';
  if (isDict(v)) return '{' + Object.keys(v).sort(compareCodePoints).map(k => pyQuote(k) + ':' + pyDumpsLoose(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
function canonicalPy(v) {
  try { return canonical(v); } catch (e) {
    const cps = [...pyDumpsLoose(v)];
    const isSur = x => x.length === 1 && x.charCodeAt(0) >= 0xd800 && x.charCodeAt(0) <= 0xdfff;
    const a = cps.findIndex(isSur);
    if (a < 0) throw e;
    let b = a + 1; while (b < cps.length && isSur(cps[b])) b++;
    const what = b - a === 1 ? `character '\\u${cps[a].charCodeAt(0).toString(16).padStart(4, '0')}' in position ${a}` : `characters in position ${a}-${b - 1}`;
    const err = new Error(`'utf-8' codec can't encode ${what}: surrogates not allowed`); err.name = 'UnicodeEncodeError'; throw err;
  }
}

const PAIR_KEYS = ['participant_id', 'text'];
const SYN_KEYS = ['analyses', 'reviews', 'scope', 'session_id', 'version'];
const PREV_KEYS = ['raport', 'sha256', 'uwagi'];
const ACC_KEYS = ['participant_id', 'raport', 'scope', 'session_id', 'sha256', 'version'];

function pairs(v, what) {
  if (!Array.isArray(v) || v.length === 0) throw new LocalRefusal(`${what}: niepusta lista par.`);
  for (const x of v) {
    if (!isDict(x) || !sameKeys(x, PAIR_KEYS) || !isId(x.participant_id) || typeof x.text !== 'string') {
      throw new LocalRefusal(`${what}: element musi mieć dokładnie participant_id i text.`);
    }
  }
  const ids = v.map(x => x.participant_id);
  if (new Set(ids).size !== ids.length) throw new LocalRefusal(`${what}: powtórzony participant_id.`);
  return ids;
}

export function checkStageInput(stage, stageInput) {
  if (!pyIn(stage, NEW_STAGES)) throw new LocalRefusal('stage_input tylko dla synthesis i acceptance.');
  if (!isDict(stageInput)) throw new LocalRefusal('Nowy etap wymaga stage_input.');
  const si = thaw(stageInput);
  if (!utf8Ok(si)) throw new LocalRefusal('stage_input zawiera tekst spoza UTF-8.');
  if (Object.prototype.hasOwnProperty.call(si, 'common_input')) throw new LocalRefusal('Kolizja klucza common_input w stage_input.');
  if (!pyIn(get(si, 'scope'), SCOPES) || !isId(get(si, 'session_id')) || !isPositiveInt(get(si, 'version'))) {
    throw new LocalRefusal('Niepoprawny scope, session_id lub version.');
  }
  if (stage === 'synthesis') {
    const keys = Object.keys(si).filter(k => k !== 'previous');
    if (keys.length !== SYN_KEYS.length || !SYN_KEYS.every(k => keys.includes(k))) {
      throw new LocalRefusal('stage_input syntezy ma niezgodne pola.');
    }
    const aIds = pairs(si.analyses, 'analyses');
    const rIds = pairs(si.reviews, 'reviews');
    if (aIds.length < 2) throw new LocalRefusal('Synteza wymaga co najmniej dwóch analiz.');
    const ordered = aIds.filter(a => rIds.includes(a));
    if (rIds.some(r => !aIds.includes(r)) || ordered.length !== rIds.length || ordered.some((a, i) => a !== rIds[i])) {
      throw new LocalRefusal('Autorzy recenzji muszą być uczestnikami, w porządku analiz.');
    }
    const prev = get(si, 'previous');
    if ((prev !== null) !== (si.version > 1)) throw new LocalRefusal('previous wymagane wyłącznie przy poprawce (version > 1).');
    if (prev !== null) {
      if (!isDict(prev) || !sameKeys(prev, PREV_KEYS) || !nonblank(prev.raport) || !isSha(prev.sha256)
          || !Array.isArray(prev.uwagi) || !prev.uwagi.every(nonblank)) {
        throw new LocalRefusal('previous: raport, sha256 i uwagi (lista niepustych tekstów).');
      }
      if (shaTextSync(prev.raport) !== prev.sha256) throw new LocalRefusal('previous.sha256 niezgodny z bajtami raportu.');
    }
  } else {
    if (!sameKeys(si, ACC_KEYS)) throw new LocalRefusal('stage_input akceptacji ma niezgodne pola.');
    if (!isId(si.participant_id) || !nonblank(si.raport) || !isSha(si.sha256)) {
      throw new LocalRefusal('Niepoprawny participant_id, raport lub sha256.');
    }
    if (shaTextSync(si.raport) !== si.sha256) throw new LocalRefusal('sha256 niezgodny z bajtami raportu.');
  }
  return si;
}

function compose(stage, commonInput, reviewersInput, stageInput) {
  if (stage === 'analysis') return commonInput;
  if (stage === 'review') {
    return canonicalPy({common_input: commonInput, responses: reviewersInput.map(([pid, text]) => ({participant_id: pid, text}))});
  }
  const si = checkStageInput(stage, stageInput);
  si.common_input = commonInput;
  return canonical(si);
}

export function composeManualText({stage, common_input, reviewers_input = [], stage_input = null} = {}) {
  if (stage_input === undefined) stage_input = null;
  if (!pyIn(stage, STAGES)) throw new LocalRefusal('Nieznany etap.');
  if (typeof common_input !== 'string' || !common_input.isWellFormed()) throw new LocalRefusal('common_input musi być tekstem UTF-8.');
  const ri = reviewers_input;
  if (!Array.isArray(ri) || ri.some(p => !(Array.isArray(p) && p.length === 2 && isId(p[0]) && typeof p[1] === 'string' && p[1].isWellFormed()))) {
    throw new LocalRefusal('reviewers_input musi być sekwencją par (participant_id, tekst).');
  }
  const ids = ri.map(p => p[0]);
  if (new Set(ids).size !== ids.length) throw new LocalRefusal('Powtórzony participant_id w reviewers_input.');
  if (stage === 'analysis' && (ids.length || stage_input !== null)) throw new LocalRefusal('Analiza nie zawiera odpowiedzi innych ani stage_input.');
  if (stage === 'review' && (!ids.length || stage_input !== null)) throw new LocalRefusal('Recenzja wymaga odpowiedzi pozostałych i nie ma stage_input.');
  if (NEW_STAGES.includes(stage) && ids.length) throw new LocalRefusal('Nowe etapy mają puste reviewers_input.');
  return compose(stage, common_input, ri.map(p => [p[0], p[1]]), isDict(stage_input) ? thaw(stage_input) : stage_input);
}
