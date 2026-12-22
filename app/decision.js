// AI Konsylium PWA J · decision.js (Claude, 22.12.2026)
// Wierny port providers/decision.py z B1 rev2 (SHA-256 4abc9ff12219fb052287cdd5eb85275ca99d61b9fb977b1c09aa7a29c4889753):
// R-1 (dokładnie dwie formy), U-1 (NFC kluczy i wartości wyliczeniowych), U-2 (bez zmian swobodnego tekstu),
// BI-02 (pusta lista sprawdzone_zrodla jest formatem poprawnym). Te same kody i komunikaty co w Pythonie.
// Analiza JSON emuluje json.loads(object_pairs_hook, parse_constant) z CPython (canon.js::_scanPython):
// duplikaty zdekodowanych kluczy na każdym poziomie, NaN/Infinity, ścisłe teksty, punkty kodowe Pythona.
// Parser nie rozstrzyga stanu (status, zgoda, tożsamość zadania należą do council.js).
// Jawna różnica zakresu: version > 2^53-1 Python przyjmuje, JS odrzuca kodem 'type' (brak bezpiecznej liczby).

'use strict';
import { _scanPython, StrictJSONError, PyNum, PyBadStr, PyObj } from './canon.js';
import { pyIsBlank } from './compose.js';

export const DECISIONS = Object.freeze(['akceptuję', 'odrzucam']);
export const DECLARATIONS = Object.freeze(['popieram']);
export const SCOPES = Object.freeze(['coherence', 'sources']);
const K_ZASTRZEZENIA = 'zastrzeżenia';
const K_ZRODLA = 'sprawdzone_zrodla';
export const FORMAT_HELP = 'Dozwolone są dwie formy: sam obiekt JSON albo jeden blok kodu otwarty ``` lub ```json '
  + 'w osobnym wierszu, z jednym obiektem JSON i zamknięciem ``` w osobnym wierszu. '
  + 'Bez innego tekstu przed i po.';
const FENCE = /^```(?:json)?\r?\n([\s\S]*)\r?\n```$/;
const SHA_RE = /^[0-9a-f]{64}$/;

export class DecisionFormatError extends Error {
  constructor(code, message) {
    super(code.startsWith('form') ? `${message} ${FORMAT_HELP}` : message);
    this.name = 'DecisionFormatError';
    this.code = code;
  }
}
const fail = (code, message) => { throw new DecisionFormatError(code, message); };

function stripJsonWs(s) {
  const ws = c => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
  let a = 0, b = s.length;
  while (a < b && ws(s.charCodeAt(a))) a++;
  while (b > a && ws(s.charCodeAt(b - 1))) b--;
  return s.slice(a, b);
}

function loadsObject(body) {
  let obj;
  try { obj = _scanPython(body); } catch (e) {
    if (!(e instanceof StrictJSONError)) throw e;
    if (e.code === 'duplicate_key') fail('duplicate_key', 'Powtórzony klucz JSON.');
    if (e.code === 'constant') fail('json_constant', 'Stała JSON spoza standardu.');
    fail('form_json', 'Niepoprawny, ucięty albo wielokrotny JSON.');   // składnia, głębokość, limit cyfr int
  }
  if (!(obj instanceof PyObj)) fail('form_not_object', 'Oczekiwany jeden obiekt JSON.');
  return obj;
}

function extract(text) {
  if (typeof text !== 'string') throw new TypeError('text musi być str.');
  const core = stripJsonWs(text);
  if (core === '') fail('form_empty', 'Pusta odpowiedź.');
  if (core.startsWith('{')) return loadsObject(core);
  if (core.startsWith('```')) {
    const m = FENCE.exec(core);
    if (m === null) fail('form_fence', 'Niepoprawny blok kodu (język, otwarcie, zamknięcie lub tekst obok).');
    const inner = m[1];
    if (!stripJsonWs(inner).startsWith('{')) fail('form_not_object', 'Blok kodu musi zawierać wyłącznie jeden obiekt JSON.');
    return loadsObject(inner);
  }
  fail('form_prose', 'Tekst poza obiektem JSON lub blokiem kodu.');
}

// --- typy Pythona po json.loads
const isStr = v => typeof v === 'string' || v instanceof PyBadStr;
const strOf = v => typeof v === 'string' ? v : v.s;
const utf8 = v => typeof v === 'string';                   // PyBadStr = str z surogatem
const nfc = s => s.normalize('NFC') === s;
const text = v => isStr(v) && !pyIsBlank(strOf(v)) && utf8(v);
const isList = v => Array.isArray(v);

function isPositiveInt(v) {
  if (!(v instanceof PyNum) || !v.isInt) return false;     // bool, float, str → nie
  const b = BigInt(v.lex);
  if (b <= 0n) return false;
  if (b > BigInt(Number.MAX_SAFE_INTEGER)) return false;   // różnica zakresu: Python przyjąłby
  return true;
}

function enumField(obj, key, allowed) {
  const v = obj.get(key);
  if (!isStr(v)) fail('type', `Pole ${key} musi być tekstem.`);
  if (!nfc(strOf(v))) fail('nfd_value', `Wartość pola ${key} nie jest w formie Unicode NFC.`);
  if (!(typeof v === 'string' && allowed.includes(v))) fail('enum', `Niedozwolona wartość pola ${key}.`);
}

function expectedKeys(stage, combinedReview, scope, declared) {
  let keys;
  if (stage === 'acceptance') keys = ['decyzja', 'participant_id', 'scope', 'session_id', 'sha256', 'version', K_ZASTRZEZENIA];
  else if (declared) { keys = ['deklaracja', 'raport', K_ZASTRZEZENIA]; if (combinedReview) keys.push('recenzja'); }
  else keys = ['raport', K_ZASTRZEZENIA];
  if (scope === 'sources') keys.push(K_ZRODLA);
  return keys;
}

const cpId = s => [...s].map(c => c.codePointAt(0)).join(',');

function toJs(v) {                                          // wynik: zwykłe wartości JS
  if (v instanceof PyNum) return Number(v.lex);
  if (v instanceof PyBadStr) return v.s;
  if (Array.isArray(v)) return v.map(toJs);
  if (v instanceof PyObj) { const o = {}; for (const p of v.pairs) Object.defineProperty(o, p.key, {value: toJs(p.value), enumerable: true, writable: true, configurable: true}); return o; }
  return v;
}

export function parseDecision(textIn, {stage, combined_review = false, scope = 'coherence', declared = true} = {}) {
  if (!(stage === 'synthesis' || stage === 'acceptance')) throw new TypeError('stage musi być synthesis albo acceptance.');
  if (scope !== null && typeof scope === 'object') throw new TypeError(`unhashable type: '${Array.isArray(scope) ? 'list' : 'dict'}'`);
  if (!SCOPES.includes(scope) || typeof combined_review !== 'boolean' || typeof declared !== 'boolean') {
    throw new TypeError('Niepoprawne argumenty parse_decision.');
  }
  if (stage === 'acceptance' && (combined_review || !declared)) throw new TypeError('combined_review i declared dotyczą wyłącznie syntezy.');
  if (combined_review && !declared) throw new TypeError('Redakcja bez deklaracji nie zawiera recenzji.');

  const pobj = extract(textIn);
  for (const p of pobj.pairs) if (!nfc(p.key)) fail('nfd_key', 'Klucz obiektu nie jest w formie Unicode NFC.');
  const expected = expectedKeys(stage, combined_review, scope, declared);
  const have = new Set(pobj.pairs.map(p => p.keyId));
  if (have.size !== expected.length || !expected.every(k => have.has(cpId(k)))) fail('fields', 'Niezgodny zestaw pól (brak lub nadmiar).');
  const obj = new Map(pobj.pairs.map(p => [p.key, p.value]));

  const z = obj.get(K_ZASTRZEZENIA);
  if (!isList(z) || !z.every(text)) fail('type', 'Zastrzeżenia muszą być listą niepustych tekstów.');
  if (scope === 'sources') {
    const v = obj.get(K_ZRODLA);
    if (!isList(v) || !v.every(text) || new Set(v).size !== v.length) fail('type', 'sprawdzone_zrodla musi być listą różnych identyfikatorów.');
  }
  if (stage === 'acceptance') {
    enumField(obj, 'decyzja', DECISIONS);
    enumField(obj, 'scope', SCOPES);
    if (obj.get('scope') !== scope) fail('scope_mismatch', 'Zakres decyzji niezgodny z oczekiwanym schematem.');
    if (!isPositiveInt(obj.get('version'))) fail('type', 'version musi być dodatnią liczbą całkowitą.');
    const sha = obj.get('sha256');
    if (!(isStr(sha) && SHA_RE.test(strOf(sha)))) fail('type', 'sha256 musi mieć 64 małe cyfry szesnastkowe.');
    for (const k of ['participant_id', 'session_id']) {
      const v = obj.get(k);
      if (!isStr(v) || strOf(v) === '' || !utf8(v)) fail('type', `Pole ${k} musi być niepustym tekstem.`);
    }
  } else {
    if (declared) enumField(obj, 'deklaracja', DECLARATIONS);
    if (!text(obj.get('raport'))) fail('type', 'raport musi być niepustym tekstem.');
    if (combined_review && !text(obj.get('recenzja'))) fail('type', 'recenzja musi być niepustym tekstem.');
  }
  const out = {};
  for (const p of pobj.pairs) Object.defineProperty(out, p.key, {value: toJs(p.value), enumerable: true, writable: true, configurable: true});
  return out;
}
