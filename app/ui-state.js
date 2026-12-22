// UI-only drafts: separate database; never write the B1 session/approval envelope.
export class UIState {
  constructor(name){this.name=name;this.db=null;this.journalPrefix=name+':pending:';this.lastStamp=0}
  async open(){
    if(this.db)return this;
    this.db=await new Promise((resolve,reject)=>{
      const r=indexedDB.open(this.name,1);
      r.onupgradeneeded=()=>r.result.createObjectStore('drafts');
      r.onsuccess=()=>resolve(r.result);
      r.onerror=()=>reject(r.error);r.onblocked=()=>reject(new Error('Pamięć szkiców jest zablokowana.'));
    });
    this.db.onversionchange=()=>{this.db.close();this.db=null};
    return this;
  }
  tx(mode,fn){
    if(!this.db)return Promise.reject(new Error('Pamięć szkiców nie jest otwarta.'));
    return new Promise((resolve,reject)=>{
      let tx;try{tx=this.db.transaction('drafts',mode,{durability:'strict'})}catch{tx=this.db.transaction('drafts',mode)}
      const r=fn(tx.objectStore('drafts'));
      tx.oncomplete=()=>resolve(r?.result);tx.onabort=tx.onerror=()=>reject(tx.error??r?.error??new Error('Zapis szkicu nieukończony.'));
    })
  }
  async get(key){const record=await this.tx('readonly',s=>s.get(key));return record?.value}
  put(key,value){
    const stamp=this.lastStamp=Math.max(Date.now(),this.lastStamp+1),record={value:structuredClone(value),stamp};
    const j=this.journalPrefix+key,serial=JSON.stringify(record);
    // Short-lived same-tab journal protects an input event followed immediately by reload.
    // It is removed only after the durable IndexedDB transaction completes.
    try{sessionStorage.setItem(j,serial)}catch{}
    return this.tx('readwrite',s=>s.put(record,key)).then(r=>{
      try{if(sessionStorage.getItem(j)===serial)sessionStorage.removeItem(j)}catch{}
      return r
    })
  }
  async remove(key){
    const j=this.journalPrefix+key;try{sessionStorage.removeItem(j)}catch{}
    return this.tx('readwrite',s=>s.delete(key))
  }
  async recover(){
    let pending=[];try{for(let i=0;i<sessionStorage.length;i++){const k=sessionStorage.key(i);if(k?.startsWith(this.journalPrefix))pending.push([k,sessionStorage.getItem(k)])}}catch{}
    for(const [k,serial] of pending){
      let record;try{record=JSON.parse(serial)}catch{continue}
      if(!record||!Number.isSafeInteger(record.stamp)||!Object.hasOwn(record,'value'))continue;
      const key=k.slice(this.journalPrefix.length);
      // Compare and restore in one transaction so a newer draft from another tab wins.
      await this.tx('readwrite',s=>{const r=s.get(key);r.onsuccess=()=>{if(!r.result||r.result.stamp<record.stamp)s.put(record,key)};return r});
      this.lastStamp=Math.max(this.lastStamp,record.stamp);
      try{if(sessionStorage.getItem(k)===serial)sessionStorage.removeItem(k)}catch{}
    }
  }
  async entries(prefix){
    const keys=await this.tx('readonly',s=>s.getAllKeys());
    return (await Promise.all(keys.filter(k=>typeof k==='string'&&k.startsWith(prefix)).map(async k=>[k,await this.get(k)]))).filter(([,v])=>v!==undefined)
  }
}
export const MAX_RESPONSE_BYTES=256*1024;
export async function readResponseFile(file){
  if(!file||!(/\.(txt|md|json)$/i.test(file.name)))throw new Error('Wybierz plik TXT, MD lub JSON.');
  if(file.size>MAX_RESPONSE_BYTES)throw new Error('Plik odpowiedzi przekracza 256 KiB.');
  let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())}catch{throw new Error('Nie można odczytać pliku jako poprawnego UTF-8.')}
  if(!text.trim()||text.includes('\0'))throw new Error('Plik jest pusty albo nie jest plikiem tekstowym.');
  return {text,file:{name:file.name,size:file.size}};
}
