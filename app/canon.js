// AI Konsylium PWA J · canon.js (Claude, 22.12.2026)
// Wzorzec: B1 rev2 9d946e4e9120c1f99c907d0df343e7660af9b4c0e4a729e83e569128f398020e
//   execution.canonical / providers.base.canonical_json = json.dumps(ensure_ascii=False, sort_keys=True,
//   separators=(',', ':'), allow_nan=False); providers.decision._loads_object (json.loads + haki).
// Interfejs: PWA_J_interfejs_i_zadanie_Claude_2026-12-22.md (421d05b8…). Czyste funkcje: bez DOM,
// storage, fetch i wywołań modeli. Bez zewnętrznych bibliotek.
//
// Jawne różnice zakresu względem Pythona (odnotowane, nie „naprawiane”):
//  - JS ma jeden typ liczbowy: canonical() przyjmuje tylko bezpieczne liczby całkowite; Python przyjmuje
//    też duże int i float. parseStrict() odrzuca ułamki, wykładniki i |n| > 2^53-1 na podstawie postaci
//    leksykalnej, zanim nastąpi zaokrąglenie. -0 jest liczbą całkowitą 0 (jak int('-0') w Pythonie).
//  - Limit zagnieżdżenia 9998 odpowiada CPython 3.13.18 (json, C); inne wersje Pythona mogą się różnić.

'use strict';

export const MAX_SAFE = Number.MAX_SAFE_INTEGER;
export const MAX_DEPTH = 9998;
const PY_INT_MAX_STR_DIGITS = 4300; // sys.int_max_str_digits w CPython 3.11+

export class StrictJSONError extends Error {
  constructor(code, message) { super(message); this.name = 'StrictJSONError'; this.code = code; }
}

// --- porządek kluczy: punkty kodowe (Python str), nie jednostki UTF-16 ani kolejność obiektu JS
export function compareCodePoints(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i), y = b.charCodeAt(i);
    if (x === y) continue;
    const xs = x >= 0xd800 && x <= 0xdfff, ys = y >= 0xd800 && y <= 0xdfff;
    if (xs === ys) return x - y;           // obie z tej samej klasy: porządek jednostek = porządek punktów
    return xs ? 1 : -1;                    // surogat (≥ U+10000 w parze) jest po całym BMP
  }
  return a.length - b.length;
}

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

function quote(s) {
  // Zgodne z json.dumps(ensure_ascii=False) dla poprawnych napisów; samotne surogaty odrzucamy wcześniej.
  return JSON.stringify(s);
}

export function canonical(value) {
  // iteracyjnie (głębokie zagnieżdżenie nie wyczerpie stosu); kontrole typów jak niżej
  const out = [];
  const path = new Set();                // obiekty na bieżącej ścieżce (wykrywanie cykli)
  const work = [{v: value, depth: 0}];   // elementy: wartość do zapisania albo token tekstowy / zamknięcie
  while (work.length) {
    const w = work.pop();
    if (w.text !== undefined) { out.push(w.text); continue; }
    if (w.close !== undefined) { out.push(w.close); path.delete(w.obj); continue; }
    const v = w.v, depth = w.depth;
    if (depth > MAX_DEPTH) throw new TypeError('canonical: zbyt głębokie zagnieżdżenie');
    if (v === null) { out.push('null'); continue; }
    switch (typeof v) {
      case 'boolean': out.push(v ? 'true' : 'false'); continue;
      case 'number':
        if (!Number.isSafeInteger(v)) throw new TypeError('canonical: dozwolone tylko bezpieczne liczby całkowite');
        out.push(Object.is(v, -0) ? '0' : String(v)); continue;
      case 'string':
        if (!v.isWellFormed()) throw new TypeError('canonical: samotny surogat w tekście');
        out.push(quote(v)); continue;
      case 'object': break;
      default: throw new TypeError(`canonical: niedozwolony typ ${typeof v}`);
    }
    if (path.has(v)) throw new TypeError('canonical: cykl');
    path.add(v);
    const items = [];                      // kolejność zapisu; odkładane na stos w odwrotnej kolejności
    if (Array.isArray(v)) {
      if (Object.getPrototypeOf(v) !== Array.prototype) throw new TypeError('canonical: niedozwolony prototyp tablicy');
      out.push('[');
      for (let i = 0; i < v.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(v, i)) throw new TypeError('canonical: tablica z lukami');
        if (i) items.push({text: ','});
        items.push({v: v[i], depth: depth + 1});
      }
      items.push({close: ']', obj: v});
    } else {
      if (!isPlainObject(v)) throw new TypeError('canonical: dozwolone tylko zwykłe obiekty JSON');
      if (Object.getOwnPropertySymbols(v).length) throw new TypeError('canonical: klucze Symbol');
      const keys = Object.keys(v);
      for (const k of keys) if (!k.isWellFormed()) throw new TypeError('canonical: samotny surogat w kluczu');
      keys.sort(compareCodePoints);
      out.push('{');
      keys.forEach((k, i) => {
        const d = Object.getOwnPropertyDescriptor(v, k);
        if (!('value' in d)) throw new TypeError('canonical: akcesor zamiast wartości');
        items.push({text: (i ? ',' : '') + quote(k) + ':'});
        items.push({v: d.value, depth: depth + 1});
      });
      items.push({close: '}', obj: v});
    }
    for (let i = items.length - 1; i >= 0; i--) work.push(items[i]);
  }
  return out.join('');
}

// --- wspólny analizator leksykalny JSON (RFC 8259, zachowanie CPython json.loads w trybie ścisłym)
// mode 'strict' → wartości JS; mode 'python' → reprezentacja do emulacji parse_decision (wewnętrzna).
export class PyNum { constructor(lex, isInt) { this.lex = lex; this.isInt = isInt; } }
export class PyBadStr { constructor(s) { this.s = s; } }          // str Pythona z surogatem (nie da się zakodować w UTF-8)
export class PyObj { constructor(pairs) { this.pairs = pairs; } }  // [{key, keyId, value}] w kolejności tekstu

const WS = c => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isHex = c => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);

function scan(text, mode) {
  if (typeof text !== 'string') throw new TypeError('text musi być str.');
  const py = mode === 'python';
  let i = 0;
  const n = text.length;
  let sawSurrogate = false;
  const fail = (code, msg) => { throw new StrictJSONError(code, msg); };
  const skip = () => { while (i < n && WS(text.charCodeAt(i))) i++; };

  function readString() { // i wskazuje na '"'
    i++;
    const cps = [];
    for (;;) {
      if (i >= n) fail('syntax', 'Niezakończony tekst JSON.');
      const c = text.charCodeAt(i);
      if (c === 0x22) { i++; break; }
      if (c < 0x20) fail('syntax', 'Niedozwolony znak sterujący w tekście JSON.');
      if (c === 0x5c) {
        const e = text.charCodeAt(i + 1);
        const simple = {0x22: 0x22, 0x5c: 0x5c, 0x2f: 0x2f, 0x62: 8, 0x66: 12, 0x6e: 10, 0x72: 13, 0x74: 9}[e];
        if (simple !== undefined) { cps.push(simple); i += 2; continue; }
        if (e !== 0x75) fail('syntax', 'Niepoprawna sekwencja ucieczki.');
        const hex = text.slice(i + 2, i + 6);
        if (hex.length < 4 || ![...hex].every(h => isHex(h.charCodeAt(0)))) fail('syntax', 'Niepoprawna ucieczka \\u.');
        let u = parseInt(hex, 16);
        i += 6;
        // CPython: wysoki surogat z ucieczki łączy się wyłącznie z bezpośrednio następującą ucieczką niskiego
        if (u >= 0xd800 && u <= 0xdbff && text.charCodeAt(i) === 0x5c && text.charCodeAt(i + 1) === 0x75) {
          const h2 = text.slice(i + 2, i + 6);
          if (h2.length === 4 && [...h2].every(h => isHex(h.charCodeAt(0)))) {
            const l = parseInt(h2, 16);
            if (l >= 0xdc00 && l <= 0xdfff) { u = 0x10000 + ((u - 0xd800) << 10) + (l - 0xdc00); i += 6; }
          }
        }
        cps.push(u); continue;
      }
      const cp = text.codePointAt(i); // para w tekście = jeden punkt kodowy (jak str Pythona z tego tekstu)
      cps.push(cp); i += cp > 0xffff ? 2 : 1;
    }
    let bad = false, s = '';
    for (const cp of cps) {
      if (cp >= 0xd800 && cp <= 0xdfff) { bad = true; s += String.fromCharCode(cp); }
      else s += String.fromCodePoint(cp);
    }
    if (bad) sawSurrogate = true;
    return {s, bad, id: cps.join(',')};
  }

  function readNumber() {
    const m = /-?(?:0|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?/y;
    m.lastIndex = i;
    const r = m.exec(text);
    if (!r || r[0] === '-' ) fail('syntax', 'Niepoprawna liczba JSON.');
    const lex = r[0];
    i += lex.length;
    const isInt = r[1] === undefined && r[2] === undefined;
    if (isInt && lex.replace('-', '').length > PY_INT_MAX_STR_DIGITS) {
      fail(py ? 'syntax' : 'number', 'Liczba całkowita przekracza limit cyfr Pythona.');
    }
    if (py) return new PyNum(lex, isInt);
    if (!isInt) fail('number', 'Dozwolone tylko liczby całkowite (bez ułamka i wykładnika).');
    const big = BigInt(lex);
    if (big > BigInt(MAX_SAFE) || big < -BigInt(MAX_SAFE)) fail('number', 'Liczba poza bezpiecznym zakresem całkowitym.');
    return Number(big); // -0 → 0
  }

  function readLiteral() {
    for (const [w, v] of [['true', true], ['false', false], ['null', null]]) {
      if (text.startsWith(w, i)) { i += w.length; return v; }
    }
    for (const w of ['NaN', 'Infinity', '-Infinity']) {
      if (text.startsWith(w, i)) fail('constant', 'Stała JSON spoza standardu.');
    }
    fail('syntax', 'Niepoprawny token JSON.');
  }

  function makeObject(pairs) {
    const seen = new Set();
    for (const p of pairs) {
      if (seen.has(p.keyId)) fail('duplicate_key', 'Powtórzony klucz JSON.');
      seen.add(p.keyId);
    }
    if (py) return new PyObj(pairs);
    const o = {};
    for (const p of pairs) Object.defineProperty(o, p.key, {value: p.value, enumerable: true, writable: true, configurable: true});
    return o;
  }

  // iteracyjnie (bez rekursji) — głębokie zagnieżdżenie nie wyczerpie stosu przeglądarki
  const stack = [];
  let value, have = false;
  skip();
  for (;;) {
    if (!have) {
      if (i >= n) fail('syntax', 'Nieoczekiwany koniec JSON.');
      const c = text.charCodeAt(i);
      if (c === 0x7b || c === 0x5b) {
        if (stack.length + 1 > MAX_DEPTH) fail('depth', 'Zbyt głębokie zagnieżdżenie JSON.');
        i++; skip();
        if (c === 0x7b) {
          const fr = {t: 'o', pairs: [], key: null};
          if (text.charCodeAt(i) === 0x7d) { i++; value = makeObject([]); have = true; continue; }
          if (text.charCodeAt(i) !== 0x22) fail('syntax', 'Oczekiwany klucz w cudzysłowie.');
          fr.key = readString(); skip();
          if (text.charCodeAt(i) !== 0x3a) fail('syntax', 'Oczekiwany dwukropek.');
          i++; skip(); stack.push(fr); continue;
        }
        if (text.charCodeAt(i) === 0x5d) { i++; value = []; have = true; continue; }
        stack.push({t: 'a', items: []}); continue;
      }
      if (c === 0x22) { const r = readString(); value = py && r.bad ? new PyBadStr(r.s) : r.s; have = true; }
      else if (c === 0x2d || (c >= 48 && c <= 57)) {
        if (c === 0x2d && text.startsWith('-Infinity', i)) fail('constant', 'Stała JSON spoza standardu.');
        value = readNumber(); have = true;
      }
      else { value = readLiteral(); have = true; }
    }
    // mamy wartość: dołącz do ramki
    if (!stack.length) break;
    const fr = stack[stack.length - 1];
    skip();
    const c = text.charCodeAt(i);
    if (fr.t === 'a') {
      fr.items.push(value); have = false;
      if (c === 0x2c) { i++; skip(); continue; }
      if (c === 0x5d) { i++; stack.pop(); value = fr.items; have = true; continue; }
      fail('syntax', 'Oczekiwany przecinek lub ].');
    } else {
      fr.pairs.push({key: fr.key.s, keyId: fr.key.id, value}); have = false;
      if (c === 0x2c) {
        i++; skip();
        if (text.charCodeAt(i) !== 0x22) fail('syntax', 'Oczekiwany klucz w cudzysłowie.');
        fr.key = readString(); skip();
        if (text.charCodeAt(i) !== 0x3a) fail('syntax', 'Oczekiwany dwukropek.');
        i++; skip(); continue;
      }
      if (c === 0x7d) { i++; stack.pop(); value = makeObject(fr.pairs); have = true; continue; }
      fail('syntax', 'Oczekiwany przecinek lub }.');
    }
  }
  skip();
  if (i !== n) fail('syntax', 'Dodatkowe dane po JSON.');
  if (!py && sawSurrogate) fail('surrogate', 'Samotny surogat w tekście lub kluczu JSON.');
  return value;
}

// Ścisły JSON dla danych aplikacji (kopie, wektory): odrzuca duplikaty zdekodowanych kluczy na każdym
// poziomie, samotne surogaty (klucze i wartości), liczby niecałkowite i niebezpieczne, NaN/Infinity, błędny
// JSON. Obiekty wynikowe mają Object.prototype; każdy klucz (także "__proto__") jest własną daną.
export function parseStrict(text) { return scan(text, 'strict'); }

// Wewnętrzne (dla decision.js): emulacja json.loads(object_pairs_hook, parse_constant) z CPython.
export function _scanPython(text) { return scan(text, 'python'); }

// --- SHA-256
export async function shaText(text) {
  if (typeof text !== 'string') throw new TypeError('shaText: wymagany tekst');
  if (!text.isWellFormed()) throw new TypeError('shaText: samotny surogat — tekst nie ma poprawnego UTF-8');
  const h = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return hex(new Uint8Array(h));
}
export async function digest(value) { return shaText(canonical(value)); }

function hex(bytes) { let s = ''; for (const b of bytes) s += b.toString(16).padStart(2, '0'); return s; }

// Synchroniczny SHA-256 (FIPS 180-4) — potrzebny w składaczu, który według interfejsu zwraca string,
// a Python sprawdza tam zgodność sha256 z bajtami raportu. Wynik weryfikowany w testach z WebCrypto.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
export function shaTextSync(text) {
  if (typeof text !== 'string') throw new TypeError('shaTextSync: wymagany tekst');
  if (!text.isWellFormed()) throw new TypeError('shaTextSync: samotny surogat — tekst nie ma poprawnego UTF-8');
  const m = new TextEncoder().encode(text);
  const l = m.length, nb = ((l + 9 + 63) >> 6) << 6;
  const b = new Uint8Array(nb); b.set(m); b[l] = 0x80;
  const bits = l * 8; const dv = new DataView(b.buffer);
  dv.setUint32(nb - 8, Math.floor(bits / 0x100000000)); dv.setUint32(nb - 4, bits >>> 0);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  const r = (x, k) => (x >>> k) | (x << (32 - k));
  for (let o = 0; o < nb; o += 64) {
    for (let t = 0; t < 16; t++) W[t] = dv.getUint32(o + 4 * t);
    for (let t = 16; t < 64; t++) {
      const s0 = r(W[t - 15], 7) ^ r(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      const s1 = r(W[t - 2], 17) ^ r(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let [a, bb, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = r(e, 6) ^ r(e, 11) ^ r(e, 25), ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
      const S0 = r(a, 2) ^ r(a, 13) ^ r(a, 22), mj = (a & bb) ^ (a & c) ^ (bb & c);
      const t2 = (S0 + mj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = bb; bb = a; a = (t1 + t2) >>> 0;
    }
    H[0] += a; H[1] += bb; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  const out = new Uint8Array(32); const ov = new DataView(out.buffer);
  for (let t = 0; t < 8; t++) ov.setUint32(4 * t, H[t]);
  return hex(out);
}
