// IndexedDB: single versioned envelope; whole commit (sessions + approvals) is atomic.
// Async preparation happens before CAS; no async work inside a live IDB transaction.
const empty=()=>({rev:0,sessions:[],approvals:[]});
const clone=structuredClone;
export class IndexedStore {
  constructor(name='ai-konsylium-j-v1'){this.name=name;this.dbp=null}
  open(){
    if(!this.dbp)this.dbp=new Promise((resolve,reject)=>{
      const r=indexedDB.open(this.name,1);
      r.onupgradeneeded=()=>r.result.createObjectStore('data');
      r.onsuccess=()=>{const db=r.result;db.onversionchange=()=>{db.close();this.dbp=null};resolve(db)};
      r.onerror=()=>reject(r.error);r.onblocked=()=>reject(new Error('Baza zablokowana przez inną kartę.'));
    });return this.dbp;
  }
  async snapshot(){
    const db=await this.open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('data','readonly'),r=tx.objectStore('data').get('root');
      tx.oncomplete=()=>resolve(r.result??empty());tx.onabort=tx.onerror=()=>reject(tx.error??r.error);
    });
  }
  async cas(expected,next){
    const db=await this.open();
    return new Promise((resolve,reject)=>{
      let tx;try{tx=db.transaction('data','readwrite',{durability:'strict'})}catch{tx=db.transaction('data','readwrite')}
      const st=tx.objectStore('data'),r=st.get('root');let won=false;
      r.onsuccess=()=>{if((r.result?.rev??0)===expected){st.put({...next,rev:expected+1},'root');won=true}};
      tx.oncomplete=()=>resolve(won);tx.onabort=tx.onerror=()=>reject(tx.error??r.error??new Error('Zapis nieukończony.'));
    });
  }
  async transact(work){
    for(let i=0;i<20;i++){const data=await this.snapshot(),rev=data.rev;const result=await work(data);if(await this.cas(rev,data))return result}
    throw new Error('Konflikt równoczesnych zapisów. Odśwież i spróbuj ponownie.');
  }
  async close(){if(this.dbp){(await this.dbp).close();this.dbp=null}}
}
export async function makeStore(){return new IndexedStore('test-'+crypto.randomUUID())}
export async function reopenStore(store){await store.close();return new IndexedStore(store.name)}
export async function snapshot(store){const {sessions,approvals}=await store.snapshot();return {sessions,approvals}}
