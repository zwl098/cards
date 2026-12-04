(function (root) {
  'use strict';
  const RARITIES=['N','R','SR','SSR','UR'];
  const PACKS={
    world:{name:'人间万象',subtitle:'山川有迹，人生有时。',edition:'人生档案 / 万象系列',description:'走进不同年代，遇见山海之间的普通人。',cost:24,amount:3,className:'world',start:1650,end:1970},
    orient:{name:'东方旧梦',subtitle:'旧时风物，纸上重逢。',edition:'人生档案 / 旧梦系列',description:'从唐宋到晚清，翻阅东方旧日的生活。',cost:36,amount:3,className:'orient',start:700,end:1860},
    modern:{name:'摩登时代',subtitle:'街灯亮起，故事继续。',edition:'人生档案 / 摩登系列',description:'在近现代的城市中，寻找属于自己的位置。',cost:36,amount:3,className:'modern',start:1900,end:1975},
    rare:{name:'流金岁月',subtitle:'不凡的光，也曾微小。',edition:'人生档案 / 流金系列',description:'仅出现 SR 及更高稀有度的虚构人生。',cost:100,amount:1,className:'rare',start:1500,end:1970}
  };
  const REGIONS=[['江南','杭州','苏州','绍兴','扬州'],['西南','成都','大理','昆明','重庆'],['北方','北京','西安','洛阳','济南'],['海滨','泉州','广州','青岛','宁波']];
  const SURNAMES=['林','沈','顾','许','陆','苏','周','陈','江','叶','宋','方','徐','程','白','温','唐','梁','秦','孟'];
  const NAMES=['知远','晚舟','清禾','望舒','怀瑾','予安','听雨','景行','砚秋','云岫','时雨','若溪','明川','初晴','星野','长宁','知微','闻溪','以南','映雪','言蹊','庭筠','书宁','予墨','听澜','怀山','沐春','安歌','行简','照晚'];
  const ROLES_OLD=[['制陶人','想烧出一只让母亲满意的碗。'],['抄书人','想攒够钱，买下那本惦记了很久的书。'],['茶农','希望明年的春茶，能遇上一个好天气。'],['船工','想在下一次靠岸时，赶上家里的晚饭。'],['木匠','想给刚出生的孩子做一张结实的小床。'],['织工','想把窗外的春色，织进一匹布里。'],['说书人','希望有人记得，我讲过的那个故事。'],['园丁','想看亲手种下的树，开第一次花。'],['画师','想把这条街的春天，留在纸上。'],['药铺学徒','想让远道而来的人，少受一点苦。'],['乐师','希望有一天，能为故乡写一支曲子。'],['驿站信使','想把每一封信，都平安送到。']];
  const ROLES_MODERN=[['图书管理员','希望每一本被遗忘的书，都能等到读者。'],['邮递员','想把好消息，送到每一扇门前。'],['摄影师','想拍下一张，让多年后的自己微笑的照片。'],['植物研究员','想知道山谷里那朵小花，究竟叫什么名字。'],['乡村教师','希望孩子们能去更远的地方看看。'],['钟表修理师','想修好父亲留下的那一只旧表。'],['厨师','想开一家小店，只做家乡的味道。'],['地质勘探员','想给这些没有名字的山，画一张地图。'],['电车司机','希望最后一班车，总能等到晚归的人。'],['裁缝','想为自己做一件，不用赶工的衣服。'],['护士','希望每一个等待的人，都能听到好消息。'],['电影放映员','想让更多人，在银幕上看见远方。']];
  const TALENTS=['细致入微','过目不忘','心灵手巧','善解人意','天生乐感','方向感','耐心','审美直觉','好奇心','坚韧','巧思','表达力','观察力','幽默感','专注','共情'];
  function seeded(seed){let a=seed>>>0;return()=>{a+=0x6D2B79F5;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
  function levelOf(draws){return 1+Math.floor(Math.max(0,draws)/5);}
  function weights(pack,level){if(pack==='rare')return[0,0,78,20,2];const bonus=Math.min(5,Math.max(0,level-1)*5/19);return[68-bonus,23,7+bonus*.65,1.8+bonus*.25,.2+bonus*.1];}
  function tierFrom(pack,level,rng){let x=rng()*100;const w=weights(pack,level);for(let i=0;i<w.length;i++){x-=w[i];if(x<0)return i;}return 4;}
  function generate(id,pack='world',tier=0){
    const kind=PACKS[pack]||PACKS.world;const rng=seeded(id);const pick=a=>a[Math.floor(rng()*a.length)];
    const name=pick(SURNAMES)+pick(NAMES);const region=pick(REGIONS);const city=pick(region.slice(1));const birth=kind.start+Math.floor(rng()*(kind.end-kind.start+1));
    const life=56+Math.floor(rng()*38);const maxAge=Math.min(life-1,2026-birth);const age=18+Math.floor(rng()*Math.max(1,maxAge-18));
    const role=pick(birth+age>=1900?ROLES_MODERN:ROLES_OLD);const low=[32,45,58,70,82][tier];const attributes=Array.from({length:6},()=>Math.min(99,low+Math.floor(rng()*(100-low))));
    const talentPool=TALENTS.slice();const talents=Array.from({length:Math.min(4,2+Math.floor(tier/2))},()=>talentPool.splice(Math.floor(rng()*talentPool.length),1)[0]);
    return{id,pack,tier,name,city,region:region[0],birth,life,age,role:role[0],wish:role[1],attributes,talents,score:Math.round(attributes.reduce((a,b)=>a+b,0)/6),scene:Math.floor(rng()*4),female:rng()>.5};
  }
  function localDay(date=new Date()){return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');}
  function fresh(){return{version:1,createdAt:Date.now(),draws:0,xp:0,ink:36,packs:{world:12,orient:3,modern:3,rare:0},cards:[],favorites:[],claimed:[],daily:'',sound:false,selected:'world'};}
  function validate(value){
    if(!value||value.version!==1||!Array.isArray(value.cards)||value.cards.length>100000)throw new Error('这不是有效的人生档案存档。');
    const integer=(v,max=1e9)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
    if(!integer(value.draws)||!integer(value.ink)||!value.packs||!Array.isArray(value.favorites)||!Array.isArray(value.claimed))throw new Error('存档字段不完整。');
    for(const key of Object.keys(PACKS))if(!integer(value.packs[key],1e6))throw new Error('卡包数量无效。');
    const ids=new Set();const cards=value.cards.map(c=>{if(!c||!integer(c.id,4294967295)||!PACKS[c.pack]||!integer(c.tier,4)||ids.has(c.id))throw new Error('人物档案数据无效。');ids.add(c.id);return{id:c.id,pack:c.pack,tier:c.tier,at:integer(c.at,9e15)?c.at:0};});
    if(value.draws!==cards.length)throw new Error('抽卡次数与档案数量不一致。');
    return{version:1,createdAt:integer(value.createdAt,9e15)?value.createdAt:Date.now(),draws:value.draws,xp:value.draws*10,ink:value.ink,packs:{world:value.packs.world,orient:value.packs.orient,modern:value.packs.modern,rare:value.packs.rare},cards,favorites:[...new Set(value.favorites.filter(id=>ids.has(id)))],claimed:[...new Set(value.claimed.filter(id=>typeof id==='string'&&id.length<40))],daily:typeof value.daily==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value.daily)?value.daily:'',sound:value.sound===true,selected:PACKS[value.selected]?value.selected:'world'};
  }
  function achievementList(state){const level=levelOf(state.draws);return[
    {id:'first',name:'初见人间',description:'拆开你的第一包卡片',current:state.draws,target:1,reward:12},
    {id:'ten',name:'萍水相逢',description:'累计遇见 10 段人生',current:state.draws,target:10,reward:30},
    {id:'fifty',name:'人间百态',description:'累计遇见 50 段人生',current:state.draws,target:50,reward:80},
    {id:'rare',name:'偶遇星光',description:'遇见一张 SR 或更高稀有度卡片',current:state.cards.filter(c=>c.tier>=2).length,target:1,reward:30},
    {id:'favorite',name:'念念不忘',description:'收藏 3 段喜欢的人生',current:state.favorites.length,target:3,reward:25},
    {id:'explorer',name:'山海皆可往',description:'打开三种不同系列的卡包',current:new Set(state.cards.map(c=>c.pack)).size,target:3,reward:40},
    {id:'level',name:'渐识人间',description:'收藏家等级达到 5 级',current:level,target:5,reward:50},
    {id:'gold',name:'流金一刻',description:'遇见一张 SSR 或 UR 卡片',current:state.cards.filter(c=>c.tier>=3).length,target:1,reward:60}
  ];}
  function nextId(existing){for(let n=0;n<100;n++){const buffer=new Uint32Array(1);let id;if(root.crypto?.getRandomValues){root.crypto.getRandomValues(buffer);id=buffer[0];}else id=Math.floor(Math.random()*4294967296);if(!existing.has(id))return id;}throw new Error('暂时无法分配档案编号，请重试。');}
  function draw(state,pack,count=1){if(!PACKS[pack]||!Number.isInteger(count)||count<1||count>5)throw new Error('拆包参数无效。');if(state.packs[pack]<count)throw new Error('卡包不足，去集市补充一些吧。');const ids=new Set(state.cards.map(c=>c.id));const rows=[];for(let i=0;i<count;i++){const id=nextId(ids);ids.add(id);const entropy=new Uint32Array(1);let roll=Math.random;if(root.crypto?.getRandomValues){root.crypto.getRandomValues(entropy);roll=seeded(entropy[0]);}rows.push({id,pack,tier:tierFrom(pack,levelOf(state.draws+i),roll),at:Date.now()+i});}state.packs[pack]-=count;state.cards.push(...rows);state.draws+=count;state.xp=state.draws*10;state.ink+=count*5;return rows;}
  root.ArchiveEngine={RARITIES,PACKS,seeded,generate,weights,tierFrom,levelOf,localDay,fresh,validate,achievementList,draw};
})(globalThis);
