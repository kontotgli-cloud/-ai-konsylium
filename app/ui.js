import {IndexedStore} from './store.js';
import {ManualCouncil} from './council.js';
import {PROJECT,REVIEW,configFor,resolver,makeSource,exportSession} from './session.js';
import {canCorrect,correctionTemplate,readCorrection,diffReport,prepareCorrection,provenance,exportB2,exportFolder,verifyPortable,importPortable,MAX_BACKUP_BYTES} from './b2.js';
import {UIState,readResponseFile,MAX_RESPONSE_BYTES} from './ui-state.js';
import {TRANSPORT_NOTICE,isStructured,formatGuide,transportPrompt,validateResponse,repairPrompt,decisionSummary} from './response-format.js';
const $=id=>document.getElementById(id),work=$('workspace'),store=new IndexedStore();
// Release label is independent of the unchanged dev5 transport guide.
document.querySelector('header .brand p').textContent='Praca ręczna · bez API · dev5.1';
const scopePath=new URL('./',location.href).pathname;
const ui=new UIState('ai-konsylium-j-ui-v1:'+scopePath),activeKey='konsylium-active:'+scopePath;
const labels={analysis:'Analizy',review:'Recenzje',synthesis:'Synteza',acceptance:'Akceptacja',edit:'Edycja',waiting:'Oczekiwanie na odpowiedzi',choose_review:'Gotowe analizy',choose_synthesis:'Gotowe recenzje',choose_acceptance:'Raport do oceny',needs_revision:'Wymaga poprawki',agreed:'Uzgodniono w wybranym zakresie',disagreement:'Nierozstrzygnięte po poprawce',new:'Nowa sesja'};
let sid=null,council=null,active=null,noticeTimer,busy=false;
const reservationRule=' W syntezie opisz ograniczenia metody i warunki stosowalności w treści raportu. Przy akceptacji nie zmieniaj raportu. W polu zastrzeżenia podaj nierozwiązane kwestie blokujące bezwarunkową akceptację w zadanym zakresie; nie wymuszaj zgody ani nie pomijaj istotnych zastrzeżeń.';
const defaults={q:'',mA:'ChatGPT',rA:'Odpowiedz samodzielnie. Oddziel ustalenia od hipotez. Uzasadnij wnioski.'+reservationRule,mB:'Claude',rB:'Przeanalizuj problem niezależnie. Sprawdź założenia, wyjątki i ograniczenia.'+reservationRule,variant:'6',src:''};
const newKey=id=>'new:'+id,taskKey=(s,t)=>'task:'+s+':'+t,nextKey=s=>'next:'+s.id+':'+s.rounds.length+':'+s.status;
function el(tag,txt='',cls=''){const e=document.createElement(tag);if(txt)e.textContent=txt;if(cls)e.className=cls;return e}
function notify(text){const n=$('notice');n.textContent=text;n.hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>n.hidden=true,7000)}
function button(text,fn,cls=''){const b=el('button',text,cls);b.type='button';b.addEventListener('click',()=>run(fn,b));return b}
async function run(fn,b){if(busy)return;busy=true;if(b)b.disabled=true;try{await fn()}catch(e){notify(e.message??String(e))}finally{busy=false;if(b)b.disabled=false}}
function field(parent,name,type='textarea',value='',opts={}){const l=el('label',name,'field'),id='f-'+crypto.randomUUID();l.htmlFor=id;const input=el(type);input.id=id;if(type==='select'){for(const [v,t] of opts.items){const o=el('option',t);o.value=v;input.append(o)}}else if(type==='input')input.type='text';input.value=value;Object.assign(input,opts.attrs??{});parent.append(l,input);return input}
function check(parent,text){const l=el('label','','check'),i=el('input');i.type='checkbox';l.append(i,el('span',text));parent.append(l);return i}
function actions(parent,...buttons){const a=el('div','','actions');a.append(...buttons);parent.append(a);return a}
function card(parent,text){const c=el('div','','card');if(text)c.append(el('h3',text));parent.append(c);return c}
function modelLabel(s,pid){const p=s.participants.find(p=>p.participant_id===pid);return p?pid+' · '+p.model_id:pid}
function copyText(text,area){return async()=>{try{await navigator.clipboard.writeText(text);notify('Skopiowano prompt i instrukcję.')}catch{area.focus();area.select();notify('Zaznaczono tekst. Skopiuj go ręcznie.')}}}
function download(name,content,type){const url=URL.createObjectURL(new Blob([content],{type})),a=el('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000)}
function jump(node=work){node.scrollIntoView({block:'start',behavior:'instant'})}
async function remember(value){
 active=value;
 // A tab retains its own view on reload; IndexedDB retains the last view for a new tab.
 try{sessionStorage.setItem(activeKey,JSON.stringify(value))}catch{}
 await ui.put('active',value);
}
async function recalled(){
 try{const x=sessionStorage.getItem(activeKey);if(x)return JSON.parse(x)}catch{}
 return await ui.get('active')
}
function bindDraft(status,key,read){
 let seq=0;
 return ()=>{
  const n=++seq;status.textContent='Zapisywanie szkicu…';
  // Start the IndexedDB transaction immediately on input, not on a debounce timer.
  const p=ui.put(key,read());
  p.then(()=>{if(n===seq)status.textContent='Szkic zapisany na tym urządzeniu.'},e=>{if(n===seq){status.textContent='Szkic NIEZAPISANY — nie zamykaj strony.';notify(e.message??String(e))}});
  return p;
 }
}
function bindInputs(fields,save){for(const i of Object.values(fields))i.addEventListener('input',()=>{save().catch(()=>{})})}
async function history(){
 const box=$('history');box.replaceChildren();let data=await store.snapshot();
 for(const row of data.sessions.slice().reverse()){const s=JSON.parse(row.state),b=button(s.question,async()=>openSession(s.id,true),'history'+(s.id===sid?' active':''));b.append(el('small',labels[s.status]??s.status));box.append(b)}
 for(const [key,d] of await ui.entries('new:')){if(!d.q&&!d.src&&!Object.keys(defaults).some(k=>d[k]!==defaults[k]))continue;const id=key.slice(4),b=button('Szkic: '+(d.q||'Nowe konsylium'),async()=>showNew(id,true),'history'+(active?.draft===id?' active':''));b.append(el('small','Niezatwierdzony formularz'));box.append(b)}
 if(!box.children.length)box.append(el('p','Nie zapisano jeszcze sesji.','hint'))
}
function setup(s){return new ManualCouncil({store,config:configFor(s.participants,s.review_instruction),resolveSources:resolver(s.sources)})}
async function openSession(id,scroll=false){
 const row=(await store.snapshot()).sessions.find(x=>x.id===id);if(!row)throw new Error('Nieznana sesja.');
 sid=id;council=setup(JSON.parse(row.state));await remember({mode:'session',id});await showSession(scroll);await history();
}
async function prepareStart(id,d){
 if(!d.mA.trim()||!d.mB.trim()||!d.rA.trim()||!d.rB.trim())throw new Error('Podaj obie nazwy modeli i role.');
 const participants=[{participant_id:'A',connection_id:'primary',model_id:d.mA,role:d.rA},{participant_id:'B',connection_id:'second',model_id:d.mB,role:d.rB}],sources=d.src.trim()?[await makeSource(d.src)]:[];
 council=setup({participants,sources,review_instruction:REVIEW});
 const p=await council.previewStart(PROJECT.id,d.q,['A','B'],{variant:Number(d.variant),source_ids:sources.map(x=>x.id)});
 await showPreview(p,{mode:'new',draft:id},()=>showNew(id,true));
}
async function showNew(id=crypto.randomUUID(),scroll=false){
 sid=null;council=null;await remember({mode:'new',draft:id});
 const key=newKey(id),d={...defaults,...await ui.get(key)};
 work.replaceChildren(el('h2','Nowe konsylium'),el('p','Przygotuj pytanie, skopiuj prompty do niezależnych czatów, a odpowiedzi wczytaj z pliku lub wklej ręcznie.','hint'));
 const q=field(work,'Pytanie / zadanie','textarea',d.q,{attrs:{placeholder:'Wpisz problem do rozstrzygnięcia…'}});
 const split=el('div','','split');work.append(split);const aa=el('div'),bb=el('div');split.append(aa,bb);
 const mA=field(aa,'Model A','input',d.mA,{attrs:{maxLength:128}}),rA=field(aa,'Rola A','textarea',d.rA,{attrs:{maxLength:4000}}),mB=field(bb,'Model B','input',d.mB,{attrs:{maxLength:128}}),rB=field(bb,'Rola B','textarea',d.rB,{attrs:{maxLength:4000}});
 const variant=field(work,'Protokół','select',d.variant,{items:[['6','6 wypowiedzi · niezależne recenzje'],['5','5 wypowiedzi · skrócony'],['7','7 wypowiedzi · kontrola źródeł przez oba modele']]});
 const src=field(work,'Materiał źródłowy (opcjonalny, tekst)','textarea',d.src,{attrs:{placeholder:'Wklej niepoufny fragment źródła. Wariant 7 wymaga materiału.'}});
 const fields={q,mA,rA,mB,rB,variant,src},read=()=>Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.value]));
 const status=el('p',await ui.get(key)?'Odtworzono szkic.':'Szkic zapisuje się automatycznie.','hint draft-status');work.append(status);
 const save=bindDraft(status,key,read);bindInputs(fields,save);
 work.append(el('p','Używaj danych syntetycznych lub niepoufnych. Wczytanie odpowiedzi nie potwierdza autorstwa modeli.','alert'));
 actions(work,button('Przygotuj podgląd analiz',async()=>{await save();await prepareStart(id,read())}),button('Usuń szkic',async()=>{if(confirm('Usunąć ten niezapisany formularz?')){await ui.remove(key);await showNew(undefined,true)}},'secondary'));
 await history();if(scroll)jump();
}
function taskPrompt(parent,t){
 const full=transportPrompt(t),area=field(parent,'Instrukcja i prompt','textarea',full,{attrs:{readOnly:true,rows:5}});
 actions(parent,button('Kopiuj do '+t.model_id,copyText(full,area),'secondary'),button('Pobierz prompt TXT',async()=>download('Konsylium-r'+t.round_no+'-'+t.participant_id+'-prompt.txt',full,'text/plain;charset=utf-8'),'secondary'))
}
function helpStage(parent,t){
 if(!isStructured(t))return;
 parent.append(el('p','Wynik modelu ma być jednym obiektem JSON. Znaczenie zastrzeżeń określa zatwierdzona rola i zadanie.','hint'),el('p',TRANSPORT_NOTICE,'hint transport-notice'));
 const detail=el('details');detail.append(el('summary','Wymagany format odpowiedzi JSON'),el('pre',formatGuide(t)));parent.append(detail);
}
async function showPreview(p,base,back){
 await remember({...base,preview:{stage:p.stage,session:p.session_id,round:p.round_no}});
 work.replaceChildren(el('h2','Podgląd · '+(labels[p.stage]??p.stage)),el('p','Runda '+p.round_no+' · koszt API 0 zł. Sprawdź dokładny materiał przed potwierdzeniem.','hint'));
 if(p.tasks.some(isStructured))work.append(el('p',TRANSPORT_NOTICE,'hint transport-notice'));
 if(p.warning)work.append(el('p',p.warning,'alert'));if(p.edited_report!==null)work.append(el('pre',p.edited_report));
 for(const t of p.tasks){const c=card(work,t.participant_id+' · '+t.model_id);const details=el('details');details.append(el('summary','Zobacz instrukcję i prompt'),el('pre',transportPrompt(t)));c.append(details)}
 const ok=check(work,'Sprawdziłem uczestników, instrukcje i materiały. Wyrażam zgodę na tę rundę.');
 const key=crypto.randomUUID();
 actions(work,button('Zatwierdź rundę',async()=>{
  if(!ok.checked)throw new Error('Potwierdź zgodę na rundę.');
  const res=await council.approve(p.consent_id,p.fingerprint,key,true);
  // The pending UI record names the target session; boot can recover even if stopped here.
  await remember({mode:'session',id:res.session_id});sid=res.session_id;
  if(base.mode==='new')await ui.remove(newKey(base.draft));else if(base.next)await ui.remove(base.next);
  await showSession(true);await history();notify('Zapisano rundę.');
 }),button('Anuluj',back,'secondary'));jump()
}
function stepper(s){
 const p=el('div','','steps'),stages=['analysis','review','synthesis','acceptance'],last=s.rounds.at(-1)?.stage;
 for(const stage of stages){const i=stages.indexOf(stage),j=stages.indexOf(last);p.append(el('div',labels[stage],'step '+(i===j?'current':i<j?'done':'')))}return p
}
async function responseCard(parent,s,t){
 const c=card(parent,labels[t.stage]+' · '+modelLabel(s,t.participant_id));
 if(t.complete){c.append(el('span','Zapisano','pill'));const details=el('details');details.append(el('summary','Zobacz odpowiedź'),el('pre',t.response));c.append(details);return null}
 taskPrompt(c,t);helpStage(c,t);
 const key=taskKey(s.id,t.id),d=await ui.get(key)??{text:'',file:null};
 const file=field(c,'Wczytaj odpowiedź z pliku','input','',{attrs:{type:'file',accept:'.txt,.md,.json,text/plain,application/json,text/markdown'}});
 c.append(el('p','Wskaż plik UTF-8 (TXT, MD lub JSON, do 256 KiB). Wybór Dysku Google zależy od systemu. Treść będzie zapisana lokalnie, nie sam link.','hint'));
 const filename=el('p','','hint');c.append(filename);
 let fileInfo=d.file??null,raw=d.text??'';
 const response=field(c,'Wklej odpowiedź z właściwego czatu','textarea',raw,{attrs:{rows:7,spellcheck:false,placeholder:['synthesis','acceptance'].includes(t.stage)?'Wklej kompletny obiekt JSON (lub pojedynczy blok JSON).':'Wklej pełną wypowiedź modelu.'}});
 const status=el('p',raw?'Odtworzono szkic odpowiedzi.':'Szkic odpowiedzi zapisuje się automatycznie.','hint draft-status');c.append(status);
 const validation=el('p','','validation');validation.setAttribute('role','status');c.append(validation);
 const fix=el('details');fix.hidden=true;fix.append(el('summary','Jak poprawić odpowiedź w modelu'));
 const repair=field(fix,'Polecenie naprawy formatu','textarea','',{attrs:{readOnly:true,rows:4}});
 actions(fix,button('Kopiuj polecenie naprawy',async()=>copyText(repair.value,repair)(),'secondary'));c.append(fix);
 const validate=()=>{
  const result=validateResponse(t,raw,s.sources.map(x=>x.label));
  validation.className='validation '+(result.ok?'valid':raw?'invalid':'pending');
  validation.textContent=result.ok?('Format poprawny'+(isStructured(t)?' · JSON zgodny z zadaniem.':' · można zapisać.')+(result.issues?' Zastrzeżenia blokujące: '+result.issues+'.':'')+(result.missingSources.length?' Nie potwierdzono kontroli: '+result.missingSources.join(', ')+'.':'')+' Sprawdź treść i potwierdź przypisanie.'):result.message;
  response.setAttribute('aria-invalid',String(!!raw&&!result.ok));
  fix.hidden=result.ok||!raw||!isStructured(t);repair.value=fix.hidden?'':repairPrompt(t,result);
  return result;
 };
 validate();
 const showFile=()=>filename.textContent=fileInfo?'Wczytano: '+fileInfo.name+' ('+fileInfo.size+' B). Sprawdź tekst i potwierdź.':'Nie wybrano pliku — możesz wkleić odpowiedź.';
 showFile();
 const save=bindDraft(status,key,()=>({text:raw,file:fileInfo}));
 const assignment=check(c,'To odpowiedź uczestnika '+t.participant_id+' na bieżące zadanie.'),complete=check(c,'Odpowiedź jest kompletna.');
 const resetChecks=()=>{assignment.checked=false;complete.checked=false};
 response.addEventListener('input',()=>{raw=response.value;fileInfo=null;showFile();resetChecks();validate();save().catch(()=>{})});
 file.addEventListener('change',()=>{if(busy){file.value='';notify('Trwa inna operacja. Wybierz plik ponownie.');return}return run(async()=>{
  const selected=file.files[0];file.value='';if(!selected)return;
  if(raw&&!confirm('Zastąpić bieżący szkic treścią wybranego pliku?'))return;
  const before=raw,loaded=await readResponseFile(selected);
  if(raw!==before)throw new Error('Szkic zmienił się podczas odczytu. Wybierz plik ponownie.');
  raw=loaded.text;fileInfo=loaded.file;response.value=raw;showFile();resetChecks();validate();await save();
  notify('Wczytano plik. Sprawdź treść przed zatwierdzeniem.')
 })});
 actions(c,button('Zapisz odpowiedź',async()=>{
  if(new TextEncoder().encode(raw).length>MAX_RESPONSE_BYTES)throw new Error('Odpowiedź przekracza 256 KiB.');
  const result=validate();if(!result.ok)throw new Error(result.message);
  await save();await council.paste(s.id,t.id,raw,{confirm:assignment.checked,complete:complete.checked});
  await ui.remove(key);await showSession(true);await history();notify('Odpowiedź zapisana.')
 }));
 return c
}
async function correctionCard(s,v){
 const c=card(work,'Korekta raportu z pliku MD');
 c.append(el('p','Pobierz plik, edytuj wyłącznie raport pod nagłówkiem i zapisz go na Dysku. Nagłówek wiąże go z tą sesją i wersją. Wczytanie nie zmienia sesji. Zmiany tylko końców wierszy lub końcowych białych znaków nie zużywają jedynej tury poprawki.','hint'));
 actions(c,button('Pobierz plik poprawki MD',async()=>download('Konsylium-'+s.id+'-v'+v.number+'-poprawka.md',correctionTemplate(s),'text/markdown;charset=utf-8'),'secondary'));
 const f=field(c,'Wczytaj poprawkę MD','input','',{attrs:{type:'file',accept:'.md,text/markdown'}});
 const panel=el('div');c.append(panel);
 f.addEventListener('change',()=>{
  if(busy){f.value='';notify('Trwa inna operacja. Wybierz plik ponownie.');return}
  run(async()=>{
   const selected=f.files[0];f.value='';if(!selected)return;
   panel.replaceChildren();
   const candidate=await readCorrection(selected,s),d=diffReport(v.report,candidate.report);
   panel.append(el('h3','Podgląd korekty · wersja '+v.number+' → '+(v.number+1)),el('p',candidate.filename+' · SHA-256: '+candidate.file_sha256,'hint'),el('p','Niezmienione wiersze na początku: '+d.prefix+', na końcu: '+d.suffix+'. Poniżej cały blok od pierwszej do ostatniej różnicy. Edytor mógł dodatkowo zmienić końce wierszy; plik z rzeczywistą zmianą treści będzie zapisany bez normalizacji.','hint'));
   panel.append(el('h4','Usunięty lub zastąpiony fragment'),el('pre',d.removed||'[brak]'),el('h4','Nowy fragment'),el('pre',d.added||'[brak]'));
   for(const [label,body] of [['Pełny dotychczasowy raport',v.report],['Pełny nowy raport',candidate.report]]){const details=el('details');details.append(el('summary',label),el('pre',body));panel.append(details)}
   panel.append(el('p','Treść pliku jest danymi. Nie uruchamia zadań. Poprzednie akceptacje pozostaną przy starej wersji; obie nowe decyzje będą wymagane. Po odświeżeniu wybierz plik ponownie.','alert'));
   const author=field(panel,'Deklarowany autor poprawki (niezweryfikowany)','input','',{attrs:{maxLength:512}});
   const ok=check(panel,'Sprawdziłem różnice i pełny raport. Wyrażam zgodę na zapis nowej wersji jako korekty człowieka.');
   actions(panel,button('Zatwierdź import poprawki',async()=>{
    if(!ok.checked)throw new Error('Potwierdź korektę raportu.');
    const prepared=await prepareCorrection(store,candidate,author.value);
    await prepared.approve(true);
    await openSession(s.id,true);notify('Zapisano nową wersję. Przygotuj ponowną akceptację obu modeli.')
   }),button('Anuluj podgląd',async()=>panel.replaceChildren(),'secondary'));
   jump(panel)
  })
 });return c
}
async function nextCard(s,v){
 const c=card(work,'Następny etap'),key=nextKey(s),d=await ui.get(key)??{};
 let author=null,correction=null,edited=null;const revise=['needs_revision','agreed'].includes(s.status);
 if(revise&&s.corrections===0){
  correction=field(c,'Rodzaj poprawki','select',d.correction??'model',{items:[['model','Poprawka przez model'],['human','Edycja przez człowieka'],['redaction','Redakcja bez deklaracji autora']]});
  edited=field(c,'Tekst po edycji (tylko edycja przez człowieka)','textarea',d.edited??v?.report??'');
 }
 if(s.status==='choose_synthesis'||(s.status==='choose_review'&&s.variant===5)||revise)author=field(c,'Autor syntezy / poprawki','select',d.author??s.author??'A',{items:s.participants.map(p=>[p.participant_id,modelLabel(s,p.participant_id)])});
 const status=el('p','Wybory zapisują się automatycznie.','hint draft-status');c.append(status);
 const fields=Object.fromEntries(Object.entries({author,correction,edited}).filter(([,x])=>x)),read=()=>Object.fromEntries(Object.entries(fields).map(([k,x])=>[k,x.value]));
 const save=bindDraft(status,key,read);bindInputs(fields,save);
 const label=s.status==='choose_review'?'Przygotuj recenzje':s.status==='choose_synthesis'?'Przygotuj syntezę':s.status==='choose_acceptance'?'Przygotuj akceptację':'Przygotuj poprawkę';
 if(!revise||!s.corrections)actions(c,button(label,async()=>{await save();await prepareNext(s,read())}));
 return c
}
function optsFrom(s,d){
 const opts={};if(d.author)opts.author=d.author;
 if(d.correction){opts.correction=d.correction;if(opts.correction==='human'){opts.author=null;opts.edited_report=d.edited}}
 return opts
}
async function prepareNext(s,d){
 const p=await council.previewNext(s.id,optsFrom(s,d));await showPreview(p,{mode:'session',id:s.id,next:nextKey(s)},()=>openSession(s.id,true))
}
async function showSession(scroll=false){
 const data=await store.snapshot(),s=await council.readFrom(data,sid),r=s.rounds.at(-1);
 work.replaceChildren(el('h2',s.question),el('span',labels[s.status]??s.status,'pill'),stepper(s));
 const progress=s.status==='waiting'?'Runda '+r.no+' · '+r.tasks.filter(t=>t.complete).length+'/'+r.tasks.length+' odpowiedzi zapisanych. Wczytaj plik lub wklej odpowiedź uczestnika.':s.status==='disagreement'?'Koniec protokołu: pozostały zastrzeżenia. Możesz wyeksportować raport.':s.status==='agreed'?'Raport uzgodniony w danym zakresie. Możesz go wyeksportować.':'Runda '+r.no+' zakończona. Przygotuj następny etap.';
 work.append(el('p',progress,'progress'),el('p','Wariant '+s.variant+' · ręcznie wprowadzone odpowiedzi, autorstwo niezweryfikowane.','hint'));
 const top=el('div','','actions');top.append(button('Odśwież',()=>showSession(true),'secondary'),button('Eksport raportu MD',async()=>download('Konsylium-'+s.id+'.md',await council.markdown(s.id),'text/markdown'),'secondary'),button('Eksport kopii JSON',async()=>{if(confirm('Kopia zawiera pełną treść sesji. Zachowaj ją w bezpiecznym miejscu.'))download('Konsylium-'+s.id+'.json',await exportSession(store,s.id),'application/json')},'secondary'));work.append(top,el('p','Eksport JSON i MD nie zapisuje dodatku technicznego ani jego historycznej wersji. B1 zachowuje kanoniczne zadanie i odpowiedzi.','hint transport-notice'));
 actions(work,button('Eksport kopii B2 JSON',async()=>{
  if(confirm('Kopia B2 zawiera całą sesję i metrykę korekty. Zapisać ją lokalnie?'))download('Konsylium-'+s.id+'-B2.json',await exportB2(store,s.id),'application/json')
 },'secondary'),button('Eksport pakietu sesji ZIP',async()=>{
  if(confirm('Pakiet zawiera pełną treść sesji i materiały. Zapisać go lokalnie?'))download('Konsylium-'+s.id+'-B2.zip',await exportFolder(store,s.id),'application/zip')
 },'secondary'));
 work.append(el('p','Przenieś kopię B2 JSON na drugi komputer lub telefon. Rozpakuj ZIP, aby uzyskać folder sesji z raportem, promptami i odpowiedziami; jego B2.json jest tą samą kopią. Zwykła kopia JSON pozostaje zgodna z B1, bez metryki.','hint'));
 const v=s.versions.at(-1);let target=null;
 if(v){
  const c=card(work,'Raport · wersja '+v.number);
  c.append(el('p',v.scope==='coherence'?'Zakres: spójność raportu (bez kontroli źródeł przez protokół).':'Zakres: spójność i kontrola przekazanych źródeł.','hint'));
  const decisions=decisionSummary(v,s.participants);
  for(const d of decisions){
   const line=el('div','','decision-row');
   line.append(el('strong',d.id+' · '+d.model),el('span',d.label+(d.implicit?' (deklaracja autora)':''),d.decision===null?'hint':d.issues.length||d.decision==='odrzucam'?'decision-warn':'decision-ok'));
   if(d.issues.length&&!d.implicit){const items=el('details');items.append(el('summary','Zastrzeżenia blokujące ('+d.issues.length+')'));const list=el('ul');for(const issue of d.issues)list.append(el('li',issue));items.append(list);line.append(items)}
   c.append(line);
  }
  if(v.issues.length){const items=el('details');items.open=true;items.append(el('summary','Zastrzeżenia syntezy ('+v.issues.length+')'));const list=el('ul');for(const issue of v.issues)list.append(el('li',issue));items.append(list);c.append(items)}
  if(s.status==='disagreement'||s.status==='needs_revision')c.append(el('p','Brak pełnego uzgodnienia: protokół wymaga akceptacji bez zastrzeżeń w wybranym zakresie. Każde zapisane zastrzeżenie blokuje status pełnego uzgodnienia. Treść oceny wynika z zatwierdzonej roli i decyzji uczestników.','alert'));
  const detail=el('details');detail.open=s.status==='agreed'||s.status==='disagreement';detail.append(el('summary','Zobacz raport i decyzje'),el('pre',v.report),el('p','SHA-256: '+v.sha256,'hint'));c.append(detail);
  for(const m of await provenance(data,s)){
   c.append(el('h4','Metryka poprawki z pliku'),el('p','Autor deklarowany (niezweryfikowany): '+m.declared_author),el('p','Plik: '+m.filename+' · '+m.created,'hint'),el('p','SHA-256 pliku: '+m.file_sha256+' · wersja '+m.base_version+' → '+m.new_version,'hint'))
  }
  if(s.status==='agreed'&&!s.sources.length)c.append(el('p','Sprawdzono tylko spójność, nie źródła.','alert'));
  if(s.variant===7)c.append(el('p','Ostateczna decyzja o publikacji należy do człowieka.','hint'));
 }
 if(canCorrect(s))target=await correctionCard(s,v);
 if(s.status==='waiting'){for(const t of r.tasks){const c=await responseCard(work,s,t);if(c&&!target)target=c}}
 else if(['choose_review','choose_synthesis','choose_acceptance','needs_revision','agreed'].includes(s.status)&&!(s.status==='agreed'&&s.corrections)){const next=await nextCard(s,v);target??=next}
 const list=el('details');list.append(el('summary','Historia rund i odpowiedzi'));for(const rr of s.rounds){list.append(el('h3','Runda '+rr.no+' · '+labels[rr.stage]));for(const t of rr.tasks)list.append(el('small',modelLabel(s,t.participant_id)),el('pre',t.response??'[oczekuje]'))}work.append(list);
 if(scroll)jump(target??work)
}
$('new').addEventListener('click',()=>run(()=>showNew(undefined,true)));
$('persist').addEventListener('click',()=>run(async()=>{if(!navigator.storage?.persist){notify('Przeglądarka nie udostępnia trwałej pamięci.');return}const yes=await navigator.storage.persist();$('storage').textContent=yes?'Przeglądarka przyznała trwałość. Nadal eksportuj kopie.':'Nie przyznano trwałości. Regularnie eksportuj kopie.'}));
$('import').addEventListener('change',()=>run(async()=>{
 const f=$('import').files[0];$('import').value='';if(!f)return;if(f.size>MAX_BACKUP_BYTES)throw new Error('Kopia za duża.');
 const portable=await verifyPortable(new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer()));
 if(!confirm('Sprawdzono zgodność techniczną kopii, nie tożsamość autorów. Zaimportować sesję: '+portable.verified.question.slice(0,200)+'?'))return;
 await openSession(await importPortable(store,portable),true);notify('Zaimportowano bez nadpisywania.')
}));
async function resume(){
 const a=await recalled(),data=await store.snapshot();
 if(a?.mode==='new'){
  const approved=data.sessions.find(x=>x.id===a.preview?.session);
  if(approved){await ui.remove(newKey(a.draft));return openSession(approved.id,true)}
  await showNew(a.draft,false);
  if(a.preview){try{await prepareStart(a.draft,{...defaults,...await ui.get(newKey(a.draft))});notify('Odtworzono podgląd. Sprawdź i ponownie potwierdź zgodę.')}catch(e){notify('Podgląd wymaga ponownego przygotowania: '+e.message)}}
  return
 }
 const row=data.sessions.find(x=>x.id===a?.id)??(!a?data.sessions.at(-1):null);
 if(row){
  await openSession(row.id,true);
  if(a?.preview){
   const s=await council.read(row.id);
   if(s.rounds.length===a.preview.round-1&&nextKey(s)===a.next){try{await prepareNext(s,await ui.get(a.next)??{});notify('Odtworzono podgląd. Sprawdź i ponownie potwierdź zgodę.')}catch(e){notify('Podgląd wymaga ponownego przygotowania: '+e.message)}}
   else if(a.next)await ui.remove(a.next);
  }
  return
 }
 await showNew()
}
async function boot(){
 try{
  await ui.open();await ui.recover();await resume();
  if(await navigator.storage?.persisted?.())$('storage').textContent='Przeglądarka przyznała trwałość. Nadal eksportuj kopie.';
  if('serviceWorker'in navigator){await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'});await navigator.serviceWorker.ready;$('offline').textContent='Zasoby PWA w pamięci podręcznej';}
  else $('offline').textContent='Brak Service Workera — uruchom przez HTTPS lub localhost.'
 }catch(e){$('offline').textContent='Gotowość offline niepotwierdzona';notify(e.message)}
}
boot();
