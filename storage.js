/* The page holds one writer lock for its whole lifetime; game saves stay synchronous. */
(function(root){
  'use strict';
  function validEncounters(value){
    if(value.encounters===undefined)return true;
    const model=root.CardsEncounters??(typeof module==='object'&&module.exports?require('./encounters.js'):null);
    if(!model?.validateData(value.encounters))return false;
    const owned=new Set(value.keys);
    return Object.values(value.encounters.journeys).every(journey=>owned.has(journey.sourceKey)&&
      journey.members.every(member=>!member.ownedAtStart||owned.has(member.key)));
  }
  function validSave(value){
    return value!==null&&typeof value==='object'&&!Array.isArray(value)&&
      Array.isArray(value.keys)&&Array.isArray(value.favorites)&&
      Number.isSafeInteger(value.draws)&&value.draws>=0&&
      (value.packs===undefined||value.packs!==null&&typeof value.packs==='object'&&!Array.isArray(value.packs))&&
      (value.sound===undefined||typeof value.sound==='boolean')&&validEncounters(value);
  }
  function create(key,options={}){
    const locks=options.locks??root.navigator?.locks,events=options.events??root;
    const storage=()=>Object.hasOwn(options,'storage')?options.storage:root.localStorage;
    let baseline=null,known=false,holding=false,release=null,acquiring=null,generation=0,resumeKind=null;
    let current={kind:'suspended',raw:null};
    const listeners=new Set();
    const status=()=>({...current});
    function update(kind,error){
      current={kind,raw:baseline,...(error?{error:String(error.message??error)}:{})};
      for(const listener of listeners)listener(status());
      return status();
    }
    function inspect(raw){
      if(raw===null)return;
      if(!validSave(JSON.parse(raw)))throw new Error('Saved progress has an invalid shape');
    }
    function readDisk(){return storage().getItem(key);}
    function compare(){
      let raw;
      try{raw=readDisk();}catch(error){update('read-error',error);return false;}
      if(known&&raw!==baseline){update('conflict');return false;}
      return true;
    }
    async function acquire(){
      if(holding)return status();
      if(acquiring)return acquiring;
      const token=generation;
      const request=new Promise(resolve=>{
        function opened(lock){
          if(token!==generation){resolve(status());return;}
          holding=!!lock;
          let raw;
          try{raw=readDisk();}catch(error){resolve(update('read-error',error));return;}
          if(known&&raw!==baseline){resolve(update('conflict'));return;}
          baseline=raw;known=true;
          try{inspect(raw);}catch(error){resolve(update('corrupt',error));return;}
          const resumed=resumeKind;if(lock)resumeKind=null;
          resolve(update(lock?(resumed==='write-error'||resumed==='read-error'||resumed==='conflict'?resumed:'ready'):locks?.request?'busy':'unsupported'));
        }
        if(!locks?.request){opened(null);return;}
        try{
          Promise.resolve(locks.request(key+'-writer',{mode:'exclusive',ifAvailable:true},lock=>{
            // A page can leave before the asynchronous lock callback arrives.
            if(token!==generation){resolve(status());return;}
            // Keep the lock even on a bad save, so no other new page can overwrite it.
            const held=lock?new Promise(resolveRelease=>{release=resolveRelease;}):null;
            opened(lock);
            return held;
          })).catch(error=>resolve(token===generation?update('unsupported',error):status()));
        }catch(error){resolve(token===generation?update('unsupported',error):status());}
      });
      acquiring=request;
      const result=await request;if(acquiring===request)acquiring=null;return result;
    }
    function read(){
      if(!known||current.kind==='read-error')throw new Error('Saved progress could not be read');
      if(current.kind==='corrupt')throw new Error('Saved progress could not be decoded');
      return baseline;
    }
    function check(){
      return current.kind==='ready'&&holding&&compare();
    }
    function write(raw){
      if(!check())return false;
      try{
        inspect(raw);
        storage().setItem(key,raw);
        baseline=raw;update('ready');return true;
      }catch(error){update('write-error',error);return false;}
    }
    function retry(raw){
      if(current.kind!=='write-error'||!holding||!compare())return false;
      update('ready');return write(raw);
    }
    function suspend(){
      if(['write-error','read-error','conflict'].includes(current.kind)||resumeKind===null&&current.kind!=='suspended')resumeKind=current.kind;
      generation++;acquiring=null;
      update('suspended');holding=false;
      release?.();release=null;
    }
    events.addEventListener?.('storage',event=>{
      if((event.key===key||event.key===null)&&known&&current.kind!=='corrupt')compare();
    });
    events.addEventListener?.('pagehide',suspend);
    events.addEventListener?.('pageshow',event=>{if(event.persisted)acquire();});
    return {acquire,read,write,retry,check,status,suspend,
      subscribe(listener){listeners.add(listener);return ()=>listeners.delete(listener);}};
  }
  const api={create,validSave};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.CardsStorage=api;
})(globalThis);
