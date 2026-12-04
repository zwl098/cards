const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('app.js','utf8');
const marker = '/* ===================== presentation layer:';
assert.ok(source.includes(marker), 'Engine/presentation boundary exists');
const storage = new Map(), noop = () => {};
const uiElements=new Map();
const sandbox = {crypto:require('node:crypto').webcrypto,console,setTimeout:noop,clearTimeout:noop,requestAnimationFrame:noop,cancelAnimationFrame:noop,addEventListener:noop,matchMedia:()=>({matches:false,addEventListener:noop}),navigator:{userAgent:'state-test',platform:'test',maxTouchPoints:0,languages:['zh-CN']},localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},document:{addEventListener:noop,hidden:false},window:{},devicePixelRatio:1,innerWidth:1280,innerHeight:720,performance:{now:()=>0}};
function actualFunction(name) {
 const found=source.match(new RegExp('^function '+name+'\\b[\\s\\S]*?^}', 'm'));
 assert.ok(found, 'Production function exists: '+name);
 return found[0];
}
const funcs=['pityWeights','urPityWeights','packPityProgress','advancePackPity','pityAfterPack','drawFromPack','collectCard','drawPackRest','collectPendingPack','gainExp','chestPack','checkTrophies'].map(actualFunction).join('\n');
const marketCore=source.slice(source.indexOf('const dayKey='),source.indexOf('function updateMarketDot'));
const trophyCore=source.slice(source.indexOf('const TROPHY_ERAS='),source.indexOf('let cupSeq='));
const giftCore=source.slice(source.indexOf('const giftSeal='),source.indexOf('// ---- the picture:'));
const giftQuotaCore=source.slice(source.indexOf('const giftToday='),source.indexOf('function openGift()'));
const harness=`
let pending=null,revealQueue=[],revealTotal=1;
// Visual updates and trophy animations are outside this state-only check.
const trophyDay=()=>{},trophyOnPack=()=>{},addCharge=tiers=>tiers.forEach(gainExp),counters=()=>{};
const ownedPacks=()=>Object.keys(save.packs).filter(key=>save.packs[key]>0);
const levelShown={...save.level},CHEST_ODDS=[['base',60],['normal',20],['blue',10],['purple',5],['gold',5]];
const nextBanner=()=>{},flushTrophyExp=()=>{},renderTrophies=()=>{},chargeItem=(tier,from,name)=>({tier,from,name});
let screen='home',trophyUpgradePending=false,dockCharges=[],bannerQueue=[];
${marketCore}
${trophyCore}
${funcs}
${giftCore}
const GIFT_DAILY_LIMIT=3;
${giftQuotaCore}
// Keep redemption and persistence real; replace only dialog, sound and drawing effects.
const dialog={close:()=>{}},sfx=()=>{},openDialog=()=>{};
const giftPicture=()=>({toDataURL:()=>''}),renderPerson=()=>{};
${actualFunction('redeemGift')}
${actualFunction('confirmGift')}
trophyReady=true;
globalThis.engineTest={drawPerson,personKey,load,storeSave,validKey,validPackKey,drawFromPack,drawPackRest,collectPendingPack,gainExp,marketState,goldNeed,baseLeft,chestPack,checkTrophies,detectLang,trophyStates,giftSeal,giftToday,redeemGift,confirmGift,isGifted,giftMessage:()=>byId('giftMessage').textContent,getGiftPending:()=>giftPending,getSave:()=>save,setSave:value=>save=value,setPending:value=>pending=value,getReveal:()=>revealQueue,syncLevel:()=>Object.assign(levelShown,save.level)};
})();`;
sandbox.document.getElementById=id=>{if(!uiElements.has(id))uiElements.set(id,{textContent:''});return uiElements.get(id);};
vm.runInNewContext(source.slice(0,source.lastIndexOf(marker))+harness,sandbox,{timeout:20000});
const engine=sandbox.engineTest;
const initial=engine.getSave();
assert.equal(initial.packs['base:1'],10);
assert.equal(initial.keys.length,0);
for(let i=0;i<30;i++){
 const person=engine.drawPerson();
 assert.ok(engine.validKey(engine.personKey(person)));
 assert.ok(person.tier>=0&&person.tier<=4);
}
const draw=engine.drawFromPack('base:1');
assert.equal(draw.person.tier,0);
const key=engine.personKey(draw.person);
initial.pending={cards:[key],queue:draw.queue,wishId:draw.person.wishId,pack:'base:1',rest:[]};
engine.setPending(draw.person);
engine.storeSave();
assert.equal(engine.load().pending.cards[0],key,'Reload preserves pre-drawn card');
engine.collectPendingPack();
assert.equal(initial.packs['base:1'],9,'Collection consumes exactly one pack');
assert.equal(initial.draws,1);
assert.ok(initial.keys.includes(key));
assert.equal(initial.pending,null);
initial.favorites=[key];engine.storeSave();
let restored=engine.load();
assert.equal(restored.packs['base:1'],9);
assert.equal(restored.keys[0],key);
assert.equal(restored.favorites[0],key);
assert.equal(restored.pending,null);
initial.packs['base:10']=1;initial.currentPack='base:10';
const next=engine.drawFromPack('base:10');
const beforeKeys=JSON.stringify(initial.keys),beforeHistory=JSON.stringify(initial.wishHistory);
const rest=engine.drawPackRest(next.person,next.queue,'base:10');
assert.equal(rest.length,9);
assert.equal(JSON.stringify(initial.keys),beforeKeys,'Pre-draw does not collect cards');
assert.equal(JSON.stringify(initial.wishHistory),beforeHistory,'Pre-draw restores wish history');
initial.pending={cards:[engine.personKey(next.person)],queue:next.queue,wishId:next.person.wishId,pack:'base:10',rest};
engine.setPending(next.person);engine.storeSave();
assert.equal(engine.load().pending.rest.length,9,'Reload preserves all remaining cards');
engine.collectPendingPack();
assert.equal(initial.packs['base:10'],undefined,'Empty pack entry is removed');
assert.equal(initial.draws,2,'Ten-card pack counts as one opening');
assert.equal(engine.getReveal().length,9,'Nine cards remain to reveal');
restored=engine.load();
assert.equal(restored.keys.length,initial.keys.length);
assert.equal(restored.packs['base:1'],9);
console.log('PASS: generation, first-card rarity, pending reload, single and ten-card collection, pack debit, reveal queue, favorites and persistence.');

const market=engine.marketState(1800000000000);
assert.equal(market.offers.length,6);
market.offers.forEach(key=>assert.ok(engine.validPackKey(key)));
market.claimed=[0,2];
assert.equal(engine.marketState(1800000001000).claimed.length,2,'Same shelf keeps claimed slots');
assert.equal(engine.marketState(1800000900000).claimed.length,0,'Next quarter-hour restocks shelf');
assert.equal(engine.goldNeed({goldClaimLevel:0}),10);
assert.equal(engine.goldNeed({goldClaimLevel:10}),20);
assert.equal(engine.goldNeed({goldClaimLevel:37}),40);
assert.equal(engine.baseLeft({baseAt:Date.now()-300001}),0);
assert.ok(engine.baseLeft({baseAt:Date.now()})>299000);
for(let i=0;i<100;i++)assert.ok(engine.validPackKey(engine.chestPack()),'Chest yields a valid pack');

initial.level={lv:1,charge:9,tints:Array(9).fill(0)};
const priorChests=initial.chests;
engine.gainExp(0);
assert.equal(initial.level.lv,2,'Level 2 unlocks market');
assert.equal(initial.level.charge,0);
assert.equal(initial.chests,priorChests+1,'Level-up grants one chest');
engine.gainExp(4);
assert.equal(initial.level.lv,3,'Level 3 unlocks gifts');
assert.equal(initial.level.charge,6,'Overflow experience carries forward');
assert.equal(initial.chests,priorChests+2);
initial.draws=50;engine.syncLevel();engine.checkTrophies();
assert.equal(initial.trophy.seen.open,1);
const afterAward=JSON.stringify(initial.level);
engine.checkTrophies();
assert.equal(JSON.stringify(initial.level),afterAward,'Same trophy cannot award experience twice');
engine.storeSave();
assert.equal(engine.load().trophy.seen.open,1);
assert.equal(engine.detectLang(),'zh');
storage.set('100bcards-local-lang-v2','en');
assert.equal(engine.detectLang(),'en','Saved language survives reload');
storage.set('100bcards-local-lang-v2','not-a-locale');
assert.equal(engine.detectLang(),'zh','Unsupported language falls back to Chinese');
console.log('PASS: market refresh/cooldown, chest pack validity, level unlocks, overflow experience, chest rewards, trophy deduplication, saved language.');

const giftPeople=[];
while(giftPeople.length<4){
 const person=engine.drawPerson(),key=engine.personKey(person);
 if(!initial.keys.includes(key)&&!giftPeople.some(p=>engine.personKey(p)===key))giftPeople.push(person);
}
const giftCodes=giftPeople.map(person=>engine.giftSeal.encode(person.id,person.age,person.wishId??0));
giftPeople.forEach((person,i)=>{
 const decoded=engine.giftSeal.decode(giftCodes[i].toLowerCase().replace(/-/g,' '));
 assert.equal(decoded.id,person.id);
 assert.equal(decoded.age,person.age);
 assert.equal(decoded.wish,person.wishId??0);
 assert.equal(engine.giftSeal.fromBits(engine.giftSeal.bits(giftCodes[i])),giftCodes[i].replace(/-/g,''),'Image seal carries the same code');
});
const tampered=(giftCodes[0][0]==='2'?'3':'2')+giftCodes[0].slice(1);
assert.equal(engine.giftSeal.decode(tampered),null,'Modified code fails authentication');
engine.redeemGift('invalid');
assert.equal(engine.giftMessage(),'无法识别');
assert.equal(engine.getGiftPending(),null);
const drawsBeforeGifts=initial.draws,packsBeforeGifts=JSON.stringify(initial.packs);
initial.giftDay=null;
engine.redeemGift(giftCodes[0]);
assert.ok(engine.getGiftPending());
assert.ok(!initial.keys.includes(engine.personKey(giftPeople[0])),'Gift preview does not collect the card');
assert.equal(engine.giftToday().count,0);
const confirmButton={disabled:false};
engine.confirmGift(confirmButton);
const firstGiftKey=engine.personKey(giftPeople[0]);
assert.ok(initial.keys.includes(firstGiftKey));
assert.equal(engine.isGifted(firstGiftKey),true);
assert.equal(engine.giftToday().count,1);
const afterGiftLevel=JSON.stringify(initial.level);
engine.confirmGift(confirmButton);
engine.redeemGift(giftCodes[0]);
assert.equal(engine.giftMessage(),'已拥有这张卡');
assert.equal(engine.giftToday().count,1,'Repeated redemption does not consume quota');
assert.equal(JSON.stringify(initial.level),afterGiftLevel,'Repeated redemption does not award experience');
for(const code of giftCodes.slice(1,3)){
 engine.redeemGift(code);
 engine.confirmGift({disabled:false});
}
assert.equal(engine.giftToday().count,3);
engine.redeemGift(giftCodes[3]);
assert.equal(engine.giftMessage(),'今日礼物已领完');
assert.ok(!initial.keys.includes(engine.personKey(giftPeople[3])));
restored=engine.load();
assert.equal(restored.giftDay.count,3,'Reload preserves daily quota');
assert.ok(restored.gifted.includes(firstGiftKey),'Reload preserves gift provenance');
assert.equal(initial.draws,drawsBeforeGifts,'Gifts do not count as pack openings');
assert.equal(JSON.stringify(initial.packs),packsBeforeGifts,'Gifts do not consume packs');
initial.giftDay={day:'2000-01-01',count:3};
assert.equal(engine.giftToday().count,0,'New day resets quota');
console.log('PASS: share-code identity/age, image-seal bits, tamper rejection, gift confirmation, duplicate prevention, daily quota, provenance persistence and day rollover.');
