const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const encounters=require('../encounters.js');
const source=fs.readFileSync('app.js','utf8'),noop=()=>{};
const sandbox={crypto:require('node:crypto').webcrypto,console,
  setTimeout:noop,clearTimeout:noop,requestAnimationFrame:noop,cancelAnimationFrame:noop,
  addEventListener:noop,matchMedia:()=>({matches:false,addEventListener:noop}),
  navigator:{userAgent:'encounter-fixtures',platform:'test',maxTouchPoints:0,languages:['zh-CN']},
  localStorage:{getItem:()=>null,setItem:noop},document:{addEventListener:noop,hidden:false},
  CardsEncounters:encounters,window:{},devicePixelRatio:1,innerWidth:1280,innerHeight:720,performance:{now:()=>0}};
vm.runInNewContext(source.slice(0,source.lastIndexOf('/* ===================== presentation layer:'))+
  'globalThis.production={loadPerson,applyWish,validKey,fresh:save};})();',sandbox,{timeout:20000});
const engine=sandbox.production,clone=value=>JSON.parse(JSON.stringify(value));
const guests=encounters.guestKeys.map(key=>clone(engine.loadPerson(key)));
const sample=guests.slice(0,3);
const key=person=>person.id+':'+person.age;
const data=journey=>({version:1,journeys:{[journey.sourceKey]:journey}});

for(const person of guests){
  assert.equal(person.tier,0,'Every visitor is a natural N snapshot');
  assert.equal(!!person.historical,false);
  assert.ok(engine.validKey(key(person)));
  assert.ok(encounters.topicFor(person),'Curated visitors have a verified narrow theme');
  assert.deepEqual(person,clone(engine.loadPerson(key(person))),'Visitor wishes come directly from loadPerson');
}
assert.deepEqual(sample.map(person=>person.wishId),[2605,5509,2625],'Reproduce the reviewed three-person sample without overrides');
assert.deepEqual(sample.map(person=>person.name),['王茵','浅鹭·玛西','小林早苗']);
assert.deepEqual(sample.map(person=>person.year),[-2213,-1008,1997]);
for(const person of sample)assert.equal(encounters.topicFor(person).id,'returnHome');

const before=JSON.stringify({sample,guests});
const journey=encounters.plan(sample[0],[sample[0],sample[1],sample[2]],guests);
assert.ok(journey);assert.equal(journey.members.length,3);assert.equal(journey.step,2);
assert.equal(journey.sourceKey,key(sample[0]));assert.equal(journey.savedAt,null);
assert.equal(new Set(journey.members.map(member=>member.person.id)).size,3);
assert.ok(journey.members.every(member=>member.ownedAtStart),'Owned matches beat visitors regardless of visitor contrast');
assert.deepEqual(new Set(journey.members.map(member=>member.key)),new Set(sample.map(key)));
assert.deepEqual(encounters.plan(sample[0],[sample[2],sample[1],sample[0]],guests.slice().reverse()),journey,'Input ordering cannot shuffle a planned journey');
assert.equal(JSON.stringify({sample,guests}),before,'Planning does not mutate generator snapshots or input lists');
const originalName=sample[0].name;journey.members[0].person.name='copy only';
assert.equal(sample[0].name,originalName,'Saved snapshots are independent of card state');
journey.members[0].person.name=originalName;

const mixed=encounters.plan(sample[0],[sample[1]],guests);
assert.equal(mixed.members[1].key,key(sample[1]));assert.equal(mixed.members[1].ownedAtStart,true);
assert.equal(mixed.members[2].ownedAtStart,false);assert.equal(mixed.members[2].person.tier,0);
assert.ok(encounters.validateData(data(mixed)));
const onlyGuests=encounters.plan(sample[0],[],guests);
assert.ok(onlyGuests.members.slice(1).every(member=>!member.ownedAtStart&&member.person.tier===0));
assert.equal(encounters.plan(sample[0],[],[sample[1]]),null,'Insufficient matches do not create partial journeys');
assert.equal(encounters.plan(sample[0],[],sample.slice(1).map(person=>({...person,tier:1}))),null,'Unowned rare cards cannot become visitors');
assert.equal(encounters.plan(sample[0],[],[{...sample[0],age:360},sample[1]]),null,'Another age of the source is not another person');
assert.equal(encounters.plan({...sample[0],historical:{title:'名人'}},sample,guests),null);
assert.equal(encounters.plan({...sample[0],wish:''},sample,guests),null);
const rareOwned={...sample[1],tier:2};
assert.equal(encounters.plan(sample[0],[rareOwned],guests).members[1].person.tier,2,'Owned simulated cards retain their actual rarity');

const topicProbe=(wish,kind='returnHome')=>encounters.topicFor({...sample[0],wish,wishKind:kind});
for(const wish of ['想找个地方休息','希望能有一处能歇脚的地方','想回以前一起干活的地方，再走一遍从前的路','希望能去看看老屋','想喝一碗热汤'])
  assert.equal(topicProbe(wish),null,'A broad category alone does not establish a connection: '+wish);
assert.equal(topicProbe('希望家里人少生病','familyLives').id,'familyHealth');
assert.equal(topicProbe('希望家人一直平安','familyLives').id,'familySafe');
assert.equal(topicProbe('希望家人一直平安','food'),null,'The actual sentence and generated kind must agree');
for(const wish of ['希望我的好朋友永远在我身边，还能陪我看星星','愿父母都活得比我久，还能吃许多顿家常饭','想让家里人吃饱','希望父亲少受点苦','希望从小照顾我的人一直平安，至少能吃许多顿家常饭','想看见家人精神好些'])
  assert.equal(topicProbe(wish,'familyLives'),null,'Do not expand the theme beyond an explicit shared wish: '+wish);
for(const topicId of ['returnHome','familySafe','familyHealth']){
  const people=guests.filter(person=>encounters.topicFor(person).id===topicId);
  assert.ok(people.length>=3);
  const run=encounters.plan(people[0],[],people);
  assert.ok(run,'Each supported theme can form a complete journey');
  assert.ok(encounters.validateData(data(run)));
  assert.ok(new Set(run.members.map(member=>member.person.role)).size>1||new Set(run.members.map(member=>member.person.nation)).size>1);
  assert.ok(new Set(run.members.map(member=>member.person.year)).size>1);
}

assert.equal(encounters.validateData(undefined),true,'Old saves without encounters remain compatible');
assert.equal(encounters.validateData({version:1,journeys:{}}),true);
assert.equal(encounters.validateData(null),false);assert.equal(encounters.validateData([]),false);
assert.equal(encounters.validateData({version:2,journeys:{}}),false,'Unknown versions must not be silently rewritten');
assert.equal(encounters.validateData({version:1,journeys:[]}),false);
assert.equal(encounters.validateData(data(journey)),true);
const restored=JSON.parse(JSON.stringify(data(journey)));
assert.equal(encounters.validateData(restored),true);assert.deepEqual(restored,data(journey),'Snapshots, wishes and order survive JSON persistence');
const complete=clone(journey);complete.step=3;complete.savedAt=Date.now();
assert.equal(encounters.validateData(data(complete)),true);
for(const corrupt of [
  value=>{value.members.pop();},
  value=>{value.members[1]=clone(value.members[0]);},
  value=>{value.members[1].person.age++;},
  value=>{value.members[1].person.wish='想喝热汤';},
  value=>{value.members[1].person.tags=[{i:-1,tier:0}];},
  value=>{value.members[1].person.attributes=null;},
  value=>{value.members[1].person.historical={};},
  value=>{value.members[0].ownedAtStart=false;},
  value=>{value.members[1].ownedAtStart=false;value.members[1].person.tier=1;},
  value=>{value.members[1].ownedAtStart='true';},
  value=>{value.sourceKey='1:1';},
  value=>{value.topic='food';},
  value=>{value.step=1;},
  value=>{value.savedAt=Date.now();},
  value=>{value.savedAt=-1;},
]){
  const invalid=clone(journey);corrupt(invalid);
  assert.equal(encounters.validateData(data(invalid)),false,'Damaged encounter data is rejected without dropping or rebuilding records');
}
console.log('PASS: natural visitors, reviewed sample, conservative wish links, owned preference, distinct people, fixed snapshots and encounter validation.');
