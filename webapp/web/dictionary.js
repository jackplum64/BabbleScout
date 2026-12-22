// words.bin stays a length-sorted gzip JSON snapshot. Decode it once in the
// planner worker. Both solvers use this compact, structured-cloneable index.
const indexVersion=2;
function wordHash(word){
  let h=2166136261;
  for(let j=0;j<word.length;j++)h=Math.imul(h^word.charCodeAt(j),16777619);
  return h;
}
function packDictionary(rows){
  const n=rows.length,ranges=new Uint32Array(17),planes=new Uint32Array(17);
  const starts=new Uint32Array(n+1),offsets=new Uint32Array(n+1);
  let previous=0;
  for(let i=0;i<n;i++){
    const r=rows[i],word=r[0];
    if(!/^[A-Z]{3,15}$/.test(word)||word.length<previous)throw Error('Invalid dictionary order');
    previous=word.length;
    ranges[word.length+1]++;
    starts[i+1]=starts[i]+word.length;
    offsets[i+1]=offsets[i]+r.length-2+2*r.at(-1).length;
  }
  for(let l=1;l<=16;l++){
    planes[l]=planes[l-1]+5*(l-1)*Math.ceil(ranges[l]/32);
    ranges[l]+=ranges[l-1];
  }
  const letters=new Uint8Array(starts[n]),bits=new Uint32Array(planes[16]);
  const buckets=new Uint32Array(2**Math.ceil(Math.log2(Math.max(2,n*1.5))));
  const masks=new Uint32Array(n),bags=new Uint32Array(n);
  let signatures;
  const stats=new Uint16Array(offsets[n]),numbers=new Map(),keys=new Map(),resources=new Map(),effects=new Set();
  // Intern the original JS numbers, including fractional attack speeds.
  // Rounding to float32 here can change rankings at class thresholds.
  function intern(map,v){
    if(!map.has(v)){
      if(map.size>=65536)throw Error('Dictionary code space exhausted');
      map.set(v,map.size);
    }
    return map.get(v);
  }
  for(let i=0;i<n;i++){
    const r=rows[i],[word,type]=r,l=word.length,local=i-ranges[l];
    const block=planes[l]+5*l*(local>>>5),bit=1<<(local&31);
    let mask=0;
    for(let j=0;j<l;j++){
      const c=word.charCodeAt(j)-65;
      letters[starts[i]+j]=c;
      mask|=1<<c;
      // Five bit planes describe the letters at this position in 32 words.
      for(let b=0;b<5;b++)if(c&(1<<b))bits[block+j*5+b]|=bit;
    }
    masks[i]=mask;
    // Use an exact anagram ID. Keep all variants for different roles, initial
    // letters, mastery, exclusions and semantic matches.
    if(!local)signatures=new Map(); // Only equal lengths can be anagrams.
    const signature=[...word].sort().join('');
    if(!signatures.has(signature))signatures.set(signature,i);
    bags[i]=signatures.get(signature);
    let pos=wordHash(word)&(buckets.length-1);
    while(buckets[pos])pos=(pos+1)&(buckets.length-1);
    buckets[pos]=i+1;
    let p=offsets[i];
    stats[p++]='THAQ'.indexOf(type);
    for(let j=2;j<r.length-1;j++){
      stats[p++]=type==='H'&&j===5?intern(resources,r[j].join(',')):intern(numbers,r[j]);
    }
    for(const entry of r.at(-1)){
      if(entry.length===3)effects.add(entry[0]);
      stats[p++]=intern(keys,entry.slice(0,-1).join(','));
      stats[p++]=intern(numbers,entry.at(-1));
    }
  }
  return {ranges,planes,starts,offsets,letters,bits,buckets,masks,bags,stats,...roleFrequencies(rows),
    numbers:Float64Array.from(numbers.keys()),keys:Array.from(keys.keys(),k=>k.split(',')),
    resources:Array.from(resources.keys(),k=>k.split(',')),effects:[...effects]};
}
class WordIndex{
  constructor(index){
    this.index=index;
    this.size=index.masks.length;
    this.effects=index.effects;
    this.rows=twoGenerationCache(512);
    this.patterns=twoGenerationCache(4096);
  }
  find(word){
    if(typeof word!=='string'||word.length<3||word.length>15)return -1;
    const {starts,letters,buckets}=this.index;
    let pos=wordHash(word)&(buckets.length-1);
    while(buckets[pos]){
      const id=buckets[pos]-1,start=starts[id];
      if(starts[id+1]-start===word.length){
        let j=0;
        while(j<word.length&&letters[start+j]===word.charCodeAt(j)-65)j++;
        if(j===word.length)return id;
      }
      pos=(pos+1)&(buckets.length-1);
    }
    return -1;
  }
  word(id){
    const {starts,letters}=this.index;
    let word='';
    for(let j=starts[id];j<starts[id+1];j++)word+=String.fromCharCode(65+letters[j]);
    return word;
  }
  row(id,word){
    const cached=this.rows.get(id);
    if(cached)return cached;
    const {offsets,stats,numbers,keys,resources}=this.index;
    let p=offsets[id];
    const type='THAQ'[stats[p++]],r=[word??this.word(id),type];
    const fields=type==='T'||type==='H'?7:3;
    for(let j=2;j<fields;j++)r.push(type==='H'&&j===5?resources[stats[p++]]:numbers[stats[p++]]);
    const extras=[];
    while(p<offsets[id+1])extras.push([...keys[stats[p++]],numbers[stats[p++]]]);
    r.push(extras);
    this.rows.set(id,r);
    return r;
  }
  get(word){const id=this.find(word);return id<0?undefined:this.row(id,word)}
  has(word){return this.find(word)>=0}
  *keys(){for(let i=0;i<this.size;i++)yield this.word(i)}
  *values(){for(let i=0;i<this.size;i++)yield this.row(i)}
  *entries(){for(const r of this.values())yield [r[0],r]}
  [Symbol.iterator](){return this.entries()}
  *matchesRack(tiles,max,batches){
    const {ranges,letters,starts,masks,bags}=this.index;
    const end=ranges[Math.min(15,max)+1],{counts,mask}=tiles,blanks=counts[26];
    const costs=new Uint8Array(end); // zero means unplayable
    for(let i=0;i<end;i++){
      if(batches&&!(i&511))yield null;
      if(!blanks&&(masks[i]&~mask))continue;
      const bag=bags[i];
      if(i===bag){
        let j=starts[i],missing=0;
        while(j<starts[i+1])if(--counts[letters[j++]]<0&&++missing>blanks)break;
        while(j>starts[i])counts[letters[--j]]++;
        if(missing<=blanks)costs[i]=1+missing;
      }
      if(costs[bag])yield {row:this.row(i),mask:masks[i],missing:costs[bag]-1,bag};
    }
  }
  // Intersect only fixed letters. This works with holes anywhere in a word,
  // without allocating 26 or 676 candidate strings on every axis.
  matchingPattern(pattern){
    const ids=this.matchingPatternIds(pattern);
    const cached=this.patterns.get(pattern);
    if(!cached)return [];
    return cached.words??=Array.from(ids,id=>this.word(id));
  }
  matchingPatternIds(pattern){
    const cached=this.patterns.get(pattern);
    if(cached)return cached.ids;
    const {planes,ranges,bits}=this.index,l=pattern.length,checks=[],ids=[];
    if(l<3||l>15||!/^[A-Z.]+$/.test(pattern))return ids;
    for(let j=0;j<l;j++)if(pattern[j]!=='.')checks.push(j*5,pattern.charCodeAt(j)-65);
    const end=ranges[l+1];
    for(let id=ranges[l],p=planes[l];id<end;id+=32,p+=5*l){
      let hits=-1;
      for(let t=0;t<checks.length&&hits;t+=2){
        const k=p+checks[t],c=checks[t+1];
        for(let b=0;b<5;b++)hits&=c&(1<<b)?bits[k+b]:~bits[k+b];
      }
      while(hits){
        const i=id+31-Math.clz32(hits&-hits);
        if(i>=end)break;
        ids.push(i);
        hits&=hits-1;
      }
    }
    const packed=Uint32Array.from(ids);
    this.patterns.set(pattern,{ids:packed});
    return packed;
  }
}

// Validate both the source revision and the packed payload. Storage denial,
// quota errors, a blocked upgrade or a stale cache must never prevent startup.
function indexChecksum(index){
  let h=wordHash(JSON.stringify([index.keys,index.resources,index.effects]));
  for(const field of Object.values(index)){
    if(!ArrayBuffer.isView(field))continue;
    const bytes=new Uint8Array(field.buffer,field.byteOffset,field.byteLength);
    for(let i=0;i<bytes.length;i++)h=Math.imul(h^bytes[i],16777619);
  }
  return h;
}
function dictionaryCache(mode,value){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('babbleScout.words',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('dictionary');
    req.onerror=req.onblocked=()=>reject(Error('Dictionary cache unavailable'));
    req.onsuccess=()=>{
      const db=req.result;
      try{
        const tx=db.transaction('dictionary',mode),store=tx.objectStore('dictionary');
        const op=value?store.put(value,'current'):store.get('current');
        tx.oncomplete=()=>resolve(op.result);
        tx.onabort=()=>reject(tx.error);
      }catch(e){reject(e)}
      finally{db.close()}
    };
  });
}
async function cachedDictionary(){
  const head=await fetch('words.bin',{method:'HEAD'});
  const stamp=head.headers.get('ETag')||head.headers.get('Last-Modified');
  if(!head.ok||!stamp)return;
  const revision=[indexVersion,stamp,head.headers.get('Content-Length')].join(':');
  const cached=await dictionaryCache('readonly');
  if(cached?.revision===revision&&cached.checksum===indexChecksum(cached.index))return cached;
  return {revision};
}
async function readDictionaryIndex(){
  let revision,deadline;
  try{
    if(typeof indexedDB!=='undefined'){
      const cached=await Promise.race([
        cachedDictionary(),new Promise(resolve=>{deadline=setTimeout(resolve,1200)})
      ]);
      if(cached?.index)return new WordIndex(cached.index);
      revision=cached?.revision;
    }
  }catch{}
  finally{if(deadline!==undefined)clearTimeout(deadline)}
  const res=await fetch('words.bin');
  if(!res.ok)throw Error('Dictionary unavailable');
  const rows=await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).json();
  const index=packDictionary(rows);
  if(revision)dictionaryCache('readwrite',{revision,index,checksum:indexChecksum(index)}).catch(()=>{});
  return new WordIndex(index);
}
async function loadDictionary(){
  let worker;
  try{
    worker=new Worker('planner-worker.js');
    const index=await new Promise((resolve,reject)=>{
      worker.onerror=reject;
      worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.index);
      worker.postMessage({bootstrap:true});
    });
    worker.onerror=worker.onmessage=null;
    const dict=new WordIndex(index);
    dict.worker=worker;
    return dict;
  }catch{
    worker?.terminate();
    return readDictionaryIndex();
  }
}
