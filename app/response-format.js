// Dev4.1 presentation/transport only. The canonical B1 prompt, task, consent and
// parser remain untouched. Derive format advice from the approved task fields.
import {parseDecision} from './decision.js';
import {parseStrict} from './canon.js';
import {pyIsBlank} from './compose.js';
import {MAX_RESPONSE_BYTES} from './ui-state.js';

export const APP_VERSION='dev4.1';
export const TRANSPORT_NOTICE='Do skopiowanego lub pobranego promptu etapu syntezy i akceptacji aplikacja dołącza instrukcję formatu '+APP_VERSION+'. To uzupełnienie techniczne nie jest objęte skrótem promptu ani fingerprintem zgody B1. Eksport session-v1 / MD nie zapisuje tego dodatku. Treść i kryteria oceny określa zatwierdzona rola i zadanie.';
export const isStructured=t=>['synthesis','acceptance'].includes(t.stage);
const binding=['participant_id','session_id','scope','version','sha256'];
const plainPrompt=t=>t.role+'\n\n'+t.prompt;

export function schemaTemplate(t){
 if(!isStructured(t))return null;
 const e=t.expected, o=t.stage==='synthesis'?{raport:'<cały raport jako jeden tekst>',zastrzeżenia:[]}:
   {decyzja:'<wybierz akceptuję albo odrzucam>',...Object.fromEntries(binding.map(k=>[k,e[k]])),zastrzeżenia:[]};
 if(t.stage==='synthesis'){
  if(t.declared)o.deklaracja='popieram';
  if(t.combined_review)o.recenzja='<Twoja własna krytyczna recenzja jako tekst>';
 }
 if(e.scope==='sources')o.sprawdzone_zrodla=[];
 return o;
}

export function formatGuide(t){
 if(!isStructured(t))return '';
 const scope=t.expected.scope==='sources'?'sprawdzone_zrodla: tablica różnych napisów z etykietami źródeł (np. ["S1"]).':'';
 const stage=t.stage==='synthesis'?
   'raport MUSI być jednym niepustym napisem JSON (nie obiektem ani tablicą). Zapisuj nowe wiersze jako \\n, a wewnętrzne cudzysłowy jako \\".':
   'decyzja: dokładnie jeden z napisów "akceptuję" albo "odrzucam". Przepisz bez zmian participant_id, session_id, scope, version (liczba całkowita) i sha256 z szablonu.';
 return ['INSTRUKCJA TRANSPORTOWA '+APP_VERSION+' — WYŁĄCZNIE FORMAT ODPOWIEDZI.',
   'Treść, kryteria oceny i znaczenie zastrzeżeń określa zatwierdzona rola i zadanie poniżej. Ta instrukcja określa jedynie strukturę i typy danych JSON.',
   stage,...(scope?[scope]:[]),
   'zastrzeżenia MUSZĄ być tablicą niepustych napisów JSON (nie pojedynczym napisem). Pusta tablica ma postać [].',
   ...(t.stage==='synthesis'&&t.declared?['deklaracja: dokładnie napis "popieram".']:[]),
   ...(t.combined_review?['recenzja musi być jednym niepustym napisem JSON.']:[]),
   'Zwróć dokładnie jeden obiekt z poniższymi polami w pojedynczym bloku kodu JSON, bez komentarzy ani tekstu przed i po. Zastąp znaczniki <...> właściwą treścią; nie przepisuj szablonu jako wyniku. Nie dodawaj pól. Przed wysłaniem sprawdź składnię i typy.',
   JSON.stringify(schemaTemplate(t),null,2)].join('\n\n');
}

export function transportPrompt(t){
 const g=formatGuide(t);
 // Keep the entire canonical prompt as a suffix, delimited by a blank line.
 // Preview and copied/downloaded content use the same deterministic function.
 return g?g+'\n\n---\n\n'+plainPrompt(t):plainPrompt(t);
}

export function validateResponse(t,raw,sourceLabels=[]){
 const bad=(code,message)=>({ok:false,code,message});
 if(typeof raw!=='string'||pyIsBlank(raw))return bad('empty','Wklej lub wczytaj odpowiedź modelu.');
 if(!raw.isWellFormed())return bad('utf8','Tekst nie jest poprawnym UTF-8.');
 if(new TextEncoder().encode(raw).length>MAX_RESPONSE_BYTES)return bad('size','Odpowiedź przekracza 256 KiB.');
 if(!isStructured(t))return {ok:true,issues:0,missingSources:[]};
 if([plainPrompt(t),transportPrompt(t),t.prompt].some(x=>raw.trim()===x.trim()))return bad('input_prompt','Wklejono prompt do modelu, a nie jego odpowiedź. Skopiuj wyłącznie wynik JSON z właściwego czatu.');
 let v;
 try{v=parseDecision(raw,{stage:t.stage,combined_review:t.combined_review,scope:t.expected.scope,declared:t.declared})}
 catch(e){
  let message=e.message??String(e);
  // Diagnostics only: never replace the strict decision parser or modify input.
  if(e.code==='fields'){
   try{
    const core=raw.trim(),fenced=/^```(?:json)?\r?\n([\s\S]*)\r?\n```$/.exec(core),obj=parseStrict(fenced?fenced[1]:core);
    const need=Object.keys(schemaTemplate(t)),have=Object.keys(obj);
    if(Object.hasOwn(obj,'common_input')&&Object.hasOwn(obj,'scope'))return bad('input_prompt','Wklejono dane wejściowe zadania zamiast odpowiedzi modelu. Skopiuj wyłącznie wynik JSON.');
    const missing=need.filter(k=>!have.includes(k)),extra=have.filter(k=>!need.includes(k));
    message+=(missing.length?' Brakuje: '+missing.map(k=>JSON.stringify(k)).join(', ')+'.':'')+(extra.length?' Nadmiarowe: '+extra.map(k=>JSON.stringify(k)).join(', ')+'.':'');
   }catch{}
  }
  return bad(e.code??'format',message);
 }
 // UI guard only: reject exact unfilled template text, not occurrences inside
 // genuine reports, and never modify the original raw answer or the B1 parser.
 if(t.stage==='synthesis'){
  const template=schemaTemplate(t);
  for(const key of ['raport',...(t.combined_review?['recenzja']:[])]){
   if(v[key].trim()===template[key])return bad('template_placeholder','Pole '+key+' zawiera nieuzupełniony znacznik szablonu. Wczytaj pełną odpowiedź modelu na zatwierdzone zadanie.');
  }
 }
 if(t.stage==='acceptance')for(const k of binding)if(v[k]!==t.expected[k])return bad('binding','Pole '+k+' nie odpowiada bieżącemu zadaniu. Oczekiwano: '+JSON.stringify(t.expected[k])+'. Nie zmieniaj identyfikatorów samodzielnie — poproś właściwy model o ponowną decyzję.');
 if(t.stage==='synthesis'&&t.combined_review&&new TextEncoder().encode(v.recenzja).length>MAX_RESPONSE_BYTES)return bad('size','Recenzja przekracza 256 KiB.');
 const checked=v.sprawdzone_zrodla??[];
 if(t.expected.scope==='sources'&&checked.some(x=>!sourceLabels.includes(x)))return bad('sources','Pole sprawdzone_zrodla zawiera nieznane etykiety. Dozwolone: '+sourceLabels.join(', ')+'. Podaj tylko źródła rzeczywiście sprawdzone.');
 return {ok:true,issues:v.zastrzeżenia.length,missingSources:t.expected.scope==='sources'?sourceLabels.filter(x=>!checked.includes(x)):[]};
}

export function repairPrompt(t,validation){
 if(!isStructured(t)||validation.ok)return '';
 if(validation.code==='template_placeholder')return 'W poprzedniej odpowiedzi pozostał nieuzupełniony znacznik szablonu. Wróć do właściwego zatwierdzonego zadania oraz roli i podaj kompletną odpowiedź. Nie traktuj szablonu jako wyniku.\n\nBłąd aplikacji: '+validation.message+'\n\n'+formatGuide(t);
 return 'Popraw wyłącznie FORMAT swojej odpowiedzi na bieżące zadanie. Zachowaj całą merytoryczną treść oraz rzeczywiste zastrzeżenia. Nie zmieniaj decyzji ani nie deklaruj wykonania kontroli, której nie przeprowadziłeś. Jeśli pomyliłeś identyfikatory lub wersję, wróć do właściwego zadania i oceń tę wersję ponownie.\n\nBłąd aplikacji: '+validation.message+'\n\n'+formatGuide(t);
}

export function decisionSummary(v,participants){
 return participants.map(p=>{
  const d=v.decisions.find(x=>x.participant_id===p.participant_id);
  return {id:p.participant_id,model:p.model_id,decision:d?.decyzja??null,implicit:!!d?.implicit_author,issues:d?.zastrzeżenia??[],
   label:!d?'Oczekuje na decyzję':d.decyzja==='odrzucam'?'Odrzuca':d.zastrzeżenia.length?'Akceptuje z zastrzeżeniami':'Akceptuje bez zastrzeżeń'};
 });
}
