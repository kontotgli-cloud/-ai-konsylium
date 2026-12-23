// B2: explicit file exchange; no filesystem/network access in the protocol.
import {canonical,digest,parseStrict,shaText} from './canon.js';
import {ManualCouncil} from './council.js';
import {configFor,resolver,exportSession,verifyBackup,importSession} from './session.js';
import {pyIsBlank,PY_WHITESPACE} from './compose.js';
const enc=new TextEncoder(),hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const exact=(x,keys)=>obj(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const assert=(ok,msg)=>{if(!ok)throw new Error('B2: '+msg)};
const bounded=(x,n)=>typeof x==='string'&&!pyIsBlank(x)&&enc.encode(x).length<=n&&!/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(x);
const filename=x=>bounded(x,512)&&/\.md$/i.test(x)&&!/[\\/]/.test(x);
const MAX_REPORT=256*1024,MAX_CORRECTION=MAX_REPORT+2048;
export const MAX_BACKUP_BYTES=20*1024*1024+8192;
const FORMAT='AI-Konsylium-J/b2-v1',MARK='AI-Konsylium-J/correction-v1';
const recordKeys=['session_id','filename','declared_author','created','base_version','base_sha256','new_version','new_sha256','file_sha256','header_eol','bom'];
const engine=(store,s)=>new ManualCouncil({store,config:configFor(s.participants,s.review_instruction),resolveSources:resolver(s.sources)});
const state=(data,id)=>{const row=data.sessions.find(r=>r.id===id);assert(row,'nie znaleziono sesji');return parseStrict(row.state)};
export function canCorrect(s){return ['agreed','needs_revision'].includes(s.status)&&s.corrections===0&&s.versions.length===1}
function header(s,v,eol='LF',bom=false){
 const h='<!-- '+MARK+'\n'+canonical({session_id:s.id,version:v.number,sha256:v.sha256,project:s.project})+'\n-->\n\n';
 return (bom?'\uFEFF':'')+(eol==='CRLF'?h.replaceAll('\n','\r\n'):h)
}
export function correctionTemplate(s){
 assert(canCorrect(s),'nie ma dostępnej tury poprawki');const v=s.versions.at(-1);return header(s,v)+v.report
}
// Compare only: ignore editor EOL conversion and trailing whitespace.
// Never normalize bytes persisted in B1 or hashed in B2.
function comparisonText(text){
 const trimRight=line=>{let end=line.length;while(end&&PY_WHITESPACE.has(line.charCodeAt(end-1)))end--;return line.slice(0,end)};
 return trimRight(text.replace(/\r\n?/g,'\n').split('\n').map(trimRight).join('\n'))
}
function requireMeaningfulChange(oldText,newText){
 assert(newText!==oldText,'brak zmiany raportu; zmiana nazwy nie jest korektą');
 assert(comparisonText(newText)!==comparisonText(oldText),'różnica dotyczy wyłącznie końców wierszy lub białych znaków na końcach wierszy/tekstu; tura poprawki nie została wykorzystana')
}
export async function readCorrection(file,s){
 assert(canCorrect(s),'nie ma dostępnej tury poprawki');assert(filename(file.name),'wymagany plik .md bez ścieżki');
 assert(file.size>0&&file.size<=MAX_CORRECTION,'plik poprawki przekracza limit lub jest pusty');
 const buf=await file.arrayBuffer();assert(buf.byteLength===file.size&&buf.byteLength<=MAX_CORRECTION,'niezgodny rozmiar pliku');
 let raw;try{raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buf)}catch{throw new Error('B2: wymagany poprawny UTF-8.')}
 const bom=raw.startsWith('\uFEFF'),v=s.versions.at(-1);let eol='LF',prefix=header(s,v,eol,bom);
 if(!raw.startsWith(prefix)){eol='CRLF';prefix=header(s,v,eol,bom)}
 assert(raw.startsWith(prefix),'nagłówek nie pasuje do sesji, wersji lub skrótu raportu. Pobierz właściwy plik poprawki.');
 const report=raw.slice(prefix.length);
 assert(!pyIsBlank(report)&&!report.includes('\0')&&enc.encode(report).length<=MAX_REPORT,'treść musi być niepusta, bez NUL, maks. 256 KiB');
 requireMeaningfulChange(v.report,report);
 return Object.freeze({session_id:s.id,base_state:await digest(s),base_version:v.number,base_sha256:v.sha256,report,filename:file.name,file_sha256:await shaText(raw),header_eol:eol,bom})
}
export function diffReport(oldText,newText){
 // Linear diff: unchanged prefix and suffix, full contiguous changed block.
 // Keep original line terminators, including CRLF and final newline.
 const lines=x=>x.match(/[^\n]*\n|[^\n]+$/g)??[];
 const a=lines(oldText),b=lines(newText);let p=0,q=0;
 while(p<Math.min(a.length,b.length)&&a[p]===b[p])p++;
 while(q<Math.min(a.length-p,b.length-p)&&a[a.length-1-q]===b[b.length-1-q])q++;
 return {prefix:p,suffix:q,removed:a.slice(p,a.length-q).join(''),added:b.slice(p,b.length-q).join('')}
}
async function checkRecord(s,r){
 assert(exact(r,recordKeys)&&r.session_id===s.id&&filename(r.filename)&&bounded(r.declared_author,512)&&typeof r.created==='string'&&['LF','CRLF'].includes(r.header_eol)&&typeof r.bom==='boolean'&&hex(r.file_sha256),'niepoprawna metryka korekty');
 const a=s.versions[0],b=s.versions[1];
 assert(a&&b&&b.origin==='human'&&b.author===null&&b.require_two&&s.corrections===1&&r.base_version===a.number&&r.base_sha256===a.sha256&&r.new_version===b.number&&r.new_sha256===b.sha256&&r.created===b.created&&b.report!==a.report,'metryka nie odpowiada historii B1');
 assert(enc.encode(b.report).length<=MAX_REPORT&&!b.report.includes('\0')&&await shaText(header(s,a,r.header_eol,r.bom)+b.report)===r.file_sha256,'skrót zaimportowanego pliku niezgodny')
}
// A single CAS transaction writes the B1 approval and provenance, or neither.
// The frozen B1 engine still owns consent, prior-state hash and version creation.
export async function prepareCorrection(store,candidate,author){
 assert(bounded(author,512),'podaj deklarowanego autora (do 512 bajtów, bez znaków sterujących)');
 const c=structuredClone(candidate),s=state(await store.snapshot(),c.session_id),v=s.versions.at(-1);
 assert(canCorrect(s)&&await digest(s)===c.base_state&&v.number===c.base_version&&v.sha256===c.base_sha256,'zmienił się stan sesji; wczytaj poprawkę ponownie');
 assert(filename(c.filename)&&['LF','CRLF'].includes(c.header_eol)&&typeof c.bom==='boolean','niepoprawny plik');
 assert(typeof c.report==='string'&&!pyIsBlank(c.report)&&!/[\u0000\uD800-\uDFFF]/u.test(c.report)&&enc.encode(c.report).length<=MAX_REPORT&&await shaText(header(s,v,c.header_eol,c.bom)+c.report)===c.file_sha256,'niezgodna treść korekty');
 requireMeaningfulChange(v.report,c.report);
 const guarded={snapshot:()=>store.snapshot(),transact:work=>store.transact(async d=>{
  assert(await digest(state(d,s.id))===c.base_state,'nieaktualny podgląd; zapis z innej karty');
  assert(!(d.b2_edits??[]).some(x=>x.session_id===s.id),'korekta już zapisana');
  const result=await work(d),after=state(d,s.id),nv=after.versions.at(-1);
  assert(result.new&&after.status==='choose_acceptance'&&nv.report===c.report&&nv.decisions.length===0,'nieoczekiwany wynik B1');
  const record={session_id:s.id,filename:c.filename,declared_author:author,created:nv.created,base_version:v.number,base_sha256:v.sha256,new_version:nv.number,new_sha256:nv.sha256,file_sha256:c.file_sha256,header_eol:c.header_eol,bom:c.bom};
  await checkRecord(after,record);(d.b2_edits??=[]).push(record);return result
 })};
 const council=engine(guarded,s),preview=await council.previewNext(s.id,{correction:'human',edited_report:c.report}),key=crypto.randomUUID();
 assert(preview.stage==='edit'&&preview.tasks.length===0&&preview.edited_report===c.report,'nieoczekiwany podgląd B1');
 return {preview,approve:confirmed=>council.approve(preview.consent_id,preview.fingerprint,key,confirmed)}
}
export async function provenance(data,s){
 const records=(data.b2_edits??[]).filter(r=>r.session_id===s.id);
 assert(records.length<=1,'powtórzona metryka');for(const r of records)await checkRecord(s,r);
 return structuredClone(records)
}
async function backupFrom(data,s,session){
 const payload={session:parseStrict(session),edits:await provenance(data,s)};
 const result=canonical({format:FORMAT,payload,sha256:await digest(payload)});
 assert(enc.encode(result).length<=MAX_BACKUP_BYTES,'kopia B2 za duża');return result
}
export async function exportB2(store,id){
 const d=await store.snapshot(),s=state(d,id);return backupFrom(d,s,await exportSession({snapshot:async()=>d},id))
}
export async function verifyPortable(text){
 assert(typeof text==='string'&&enc.encode(text).length<=MAX_BACKUP_BYTES,'kopia za duża');
 const x=parseStrict(text);
 if(x?.format!==FORMAT)return {verified:await verifyBackup(text),edits:[]};
 assert(exact(x,['format','payload','sha256'])&&hex(x.sha256)&&exact(x.payload,['session','edits'])&&await digest(x.payload)===x.sha256,'niezgodna kopia B2');
 const verified=await verifyBackup(canonical(x.payload.session)),s=parseStrict(verified.row.state),edits=x.payload.edits;
 assert(Array.isArray(edits)&&edits.length<=1,'niepoprawny wykaz metryk');for(const r of edits)await checkRecord(s,r);
 return {verified,edits}
}
export async function importPortable(store,portable){
 const {verified,edits}=portable;
 // Revalidate at the trust boundary; verified session already replayed by verifyPortable.
 assert(Array.isArray(edits)&&edits.length<=1,'niepoprawne metryki');
 const s=parseStrict(verified.row.state);for(const r of edits)await checkRecord(s,r);
 return importSession({transact:work=>store.transact(async d=>{
  assert(!d.sessions.some(r=>r.id===s.id),'sesja już istnieje; nie nadpisano');
  assert(!(d.b2_edits??[]).some(r=>r.session_id===s.id),'konflikt metryki');
  const result=await work(d);if(edits.length)(d.b2_edits??=[]).push(...structuredClone(edits));return result
 })},verified)
}
// Standard uncompressed ZIP (UTF-8 names, CRC32); no dependencies or executable extraction.
const crcTable=Uint32Array.from({length:256},(_,i)=>{let n=i;for(let j=0;j<8;j++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0});
const crc32=b=>{let n=0xffffffff;for(const x of b)n=crcTable[(n^x)&255]^(n>>>8);return (n^0xffffffff)>>>0};
function zip(files){
 const chunks=[],central=[];let offset=0,centralSize=0;
 const header=n=>{const b=new Uint8Array(n),v=new DataView(b.buffer);return {b,u16:(i,x)=>v.setUint16(i,x,true),u32:(i,x)=>v.setUint32(i,x,true)}};
 for(const [name,text] of files){
  const n=enc.encode(name),b=enc.encode(text),crc=crc32(b);
  assert(offset+b.length+n.length+30<=64*1024*1024,'pakiet ZIP przekracza 64 MiB');
  const l=header(30);l.u32(0,0x04034b50);l.u16(4,20);l.u16(6,0x800);l.u16(12,33);l.u32(14,crc);l.u32(18,b.length);l.u32(22,b.length);l.u16(26,n.length);
  const c=header(46);c.u32(0,0x02014b50);c.u16(4,20);c.u16(6,20);c.u16(8,0x800);c.u16(14,33);c.u32(16,crc);c.u32(20,b.length);c.u32(24,b.length);c.u16(28,n.length);c.u32(42,offset);
  chunks.push(l.b,n,b);central.push(c.b,n);centralSize+=46+n.length;offset+=30+n.length+b.length
 }
 const e=header(22);e.u32(0,0x06054b50);e.u16(8,files.length);e.u16(10,files.length);e.u32(12,centralSize);e.u32(16,offset);
 assert(offset+centralSize+22<=64*1024*1024,'pakiet ZIP przekracza 64 MiB');
 const result=new Uint8Array(offset+centralSize+22);let p=0;for(const b of [...chunks,...central,e.b]){result.set(b,p);p+=b.length}return result
}
export async function exportFolder(store,id){
 const d=await store.snapshot(),s=state(d,id),fixed={snapshot:async()=>d},c=engine(fixed,s);
 assert(/^[A-Za-z0-9_-]{1,128}$/.test(s.id),'niebezpieczny identyfikator');
 const session=await exportSession(fixed,id),r=await c.report(id),files=[
  ['B2.json',await backupFrom(d,s,session)],['sesja.json',session],['raport.md',await c.markdown(id)],['zrodla.json',canonical(r.sources)],
  ['CZYTAJ.txt','Rozpakuj ZIP do katalogu sesji. W aplikacji importuj B2.json (zachowuje metrykę); sesja.json to zgodna z B1 kopia bez metryki. Nie nadpisuj istniejących sesji. Kopiuj folder na Dysk ręcznie.\nPrompty kanoniczne i role są osobnymi plikami, bez historycznych dodatków transportowych. Odpowiedzi są zapisanymi tekstami, a autorstwo niezweryfikowane.\nJeśli jest poprawka.md, zachowaj jej nagłówek i edytuj wyłącznie raport poniżej pustej linii. Import poprawki wymaga osobnego podglądu i zgody.\nSHA-256 sprawdza integralność, nie tożsamość autora. Pliki nie uruchamiają modeli.\n']
 ];
 if(canCorrect(s))files.push(['poprawka.md',correctionTemplate(s)]);
 for(const v of s.versions)files.push(['raporty/v'+v.number+'.md',v.report]);
 for(const rr of s.rounds)for(const t of rr.tasks){
  const path='rundy/r'+rr.no+'-'+t.participant_id;
  assert(/^[AB]$/.test(t.participant_id)&&Number.isSafeInteger(rr.no),'niebezpieczna nazwa zadania');
  files.push([path+'-rola.txt',t.role],[path+'-prompt-kanoniczny.txt',t.prompt]);
  if(t.complete)files.push([path+'-odpowiedz.txt',t.response])
 }
 for(const src of s.sources)files.push(['materialy/'+src.label+'.txt',src.body]);
 const manifest=[];for(const [name,text] of files)manifest.push(await shaText(text)+'  '+name);
 files.push(['SHA256SUMS.txt',manifest.join('\n')+'\n']);
 return zip(files.map(([name,text])=>['Konsylium-'+s.id+'/'+name,text]))
}
