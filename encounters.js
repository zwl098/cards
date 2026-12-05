/* Read-only encounters: snapshots never pass through card collection or reward code. */
(function(root){
  'use strict';

  const topics=Object.freeze({
    returnHome:Object.freeze({id:'returnHome',title:'回到牵挂的地方',connection:'他们都惦记着回家，或回到与家人有关的旧地。'}),
    familySafe:Object.freeze({id:'familySafe',title:'惦记亲人平安',connection:'他们牵挂的，都是亲人的平安。'}),
    familyHealth:Object.freeze({id:'familyHealth',title:'盼家人身体好些',connection:'他们都盼着家人少生病、身体好一些。'}),
  });
  const prefix='(?:想|盼着|希望能|只想|就想|愿能|但愿能)';
  // These lists name the meaning in the actual sentence, rather than trusting wishKind.
  // A remembered workplace, a place to rest, and wanting company alone are excluded.
  const homePlaces='(?:小时候住过的地方|家人离开的那个路口|第一次离家时走过的路|很多年没回去的老家|从前一家人吃饭的地方|离家最近的河湾)';
  const homeMemory=new RegExp('^(?:想回|希望还有机会回一趟)'+homePlaces+'，.+$');
  const homeGoals='(?:回老家看看|再走一次回家的路|见到在家等我的人|回去看看旧住处|回到小时候的地方|早点回到家里|找到回家的路|走到家门口|回家见见家人|回到以前住的地方|回去坐在老家门口|回家看看门前的路|回去看看老屋|回家吃一顿晚饭|回去看看从前的邻居|到家里歇一歇)';
  const homeVariant=new RegExp('^'+prefix+homeGoals+'$');
  const homeDirect=/^(?:想早点回家|想回去看看老家|想回去见见家里人|想再走一遍回家的路)$/;
  const kin='(?:母亲|父亲|父母|爱人|家里老人|几个孩子|最小的孩子|在外的亲人|家人|家里人|亲人)';
  const safeSentence=new RegExp('^希望'+kin+'一直平安(?:，至少能.+)?$');
  const safeVariant=new RegExp('^'+prefix+'(?:看着家里人平安|听到亲人平安的消息|让家人出门都平安|知道在外的亲人无事)$');
  const healthVariant=new RegExp('^'+prefix+'(?:看见父母健健康康|让家里人少生病|等到母亲身体好转|等到家人身体好起来|等到祖辈身体好些|看家里人少病几回)$');
  function topicFor(person){
    if(!person||person.historical||typeof person.wish!=='string')return null;
    const wish=person.wish;
    if(person.wishKind==='returnHome'&&(homeMemory.test(wish)||homeVariant.test(wish)||homeDirect.test(wish)))return topics.returnHome;
    if(person.wishKind==='familyLives'){
      if(safeSentence.test(wish)||safeVariant.test(wish))return topics.familySafe;
      if(healthVariant.test(wish)||wish==='希望家里人少生病')return topics.familyHealth;
    }
    return null;
  }
  const topic=id=>Object.hasOwn(topics,id)?topics[id]:null;
  const keyOf=person=>person.id+':'+person.age;
  const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
  const text=(value,max=240)=>typeof value==='string'&&value.length>0&&value.length<=max;
  const integer=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
  function validPerson(person){
    return object(person)&&integer(person.id,1,100000000000)&&integer(person.age,0,1464)&&
      integer(person.tier,0,4)&&!person.historical&&text(person.name)&&
      text(person.nation||person.place)&&Number.isSafeInteger(person.year)&&
      Number.isSafeInteger(person.birth)&&typeof person.female==='boolean'&&
      (person.nation===undefined||text(person.nation))&&
      (person.place===undefined||text(person.place))&&(person.era===undefined||typeof person.era==='string')&&
      text(person.role)&&text(person.wish,2000)&&text(person.wishKind)&&
      integer(person.wishId,1,1000000)&&
      (person.life===null||integer(person.life,1,1464))&&
      (person.remaining===null||integer(person.remaining,0,1464))&&
      Array.isArray(person.attributes)&&person.attributes.length===6&&
      person.attributes.every(item=>object(item)&&text(item.name)&&Number.isFinite(item.score))&&
      Array.isArray(person.tags)&&person.tags.length<=100&&
      person.tags.every(item=>object(item)&&integer(item.i,0,10000)&&integer(item.tier,0,4));
  }
  function different(a,b){return a.year!==b.year||a.role!==b.role||(a.nation||a.place)!==(b.nation||b.place);}
  function diversity(person,others){
    return others.reduce((sum,other)=>sum+
      (Math.floor(person.year/100)!==Math.floor(other.year/100)?100:0)+
      Math.min(80,Math.abs(person.year-other.year)/50)+
      (person.role!==other.role?30:0)+
      ((person.nation||person.place)!==(other.nation||other.place)?20:0)+
      (person.era!==other.era?10:0),0);
  }
  function plan(source,ownedPeople=[],guestPeople=[]){
    const chosenTopic=topicFor(source);
    if(!validPerson(source)||!chosenTopic||!Array.isArray(ownedPeople)||!Array.isArray(guestPeople))return null;
    const selected=[source],members=[{key:keyOf(source),person:source,ownedAtStart:true}];
    const used=new Set([source.id]);
    // Collection candidates always come first. Sorting is deterministic and never mutates inputs.
    for(const [pool,ownedAtStart] of [[ownedPeople,true],[guestPeople,false]]){
      let available=pool.filter(person=>validPerson(person)&&(!ownedAtStart?person.tier===0:true)&&
        topicFor(person)?.id===chosenTopic.id&&!used.has(person.id));
      while(members.length<3&&available.length){
        available.sort((a,b)=>diversity(b,selected)-diversity(a,selected)||a.id-b.id||a.age-b.age);
        const person=available.shift();
        if(used.has(person.id)||!different(person,source))continue;
        selected.push(person);used.add(person.id);
        members.push({key:keyOf(person),person,ownedAtStart});
        available=available.filter(candidate=>!used.has(candidate.id));
      }
      if(members.length===3)break;
    }
    if(members.length!==3)return null;
    return JSON.parse(JSON.stringify({version:1,sourceKey:keyOf(source),topic:chosenTopic.id,members,step:2,savedAt:null}));
  }
  function validJourney(journey,key){
    if(!object(journey)||journey.version!==1||journey.sourceKey!==key||!topic(journey.topic)||
      ![2,3].includes(journey.step)||!(journey.savedAt===null||integer(journey.savedAt,1,8640000000000000)&&journey.step===3)||
      !Array.isArray(journey.members)||journey.members.length!==3)return false;
    const ids=new Set();
    for(const member of journey.members){
      if(!object(member)||typeof member.ownedAtStart!=='boolean'||!validPerson(member.person)||
        member.key!==keyOf(member.person)||!member.ownedAtStart&&member.person.tier!==0||
        ids.has(member.person.id)||topicFor(member.person)?.id!==journey.topic)return false;
      ids.add(member.person.id);
    }
    return journey.members[0].key===key&&journey.members[0].ownedAtStart&&
      journey.members.slice(1).every(member=>different(member.person,journey.members[0].person));
  }
  function validateData(data){
    if(data===undefined)return true; // Existing saves have no encounter field.
    return object(data)&&data.version===1&&object(data.journeys)&&
      Object.entries(data.journeys).every(([key,journey])=>/^\d{1,12}:\d{1,4}$/.test(key)&&validJourney(journey,key));
  }
  // Natural N snapshots sampled from the existing generator. No wish overrides or draw calls.
  // The first three reproduce the reviewed sample in docs/wish-encounters-plan.md.
  const guestKeys=Object.freeze([
    '19688370750:240','30523426749:240','93952949375:240',
    '88659830886:240','28755685678:240','27356667305:240','42967902603:240',
    '94072674681:240','78130187556:240','82806516632:240','23233623251:240',
    '15611235299:240','9609898915:240','93667411789:240','35898799673:240',
    '18888546002:240','91679900827:240','958547915:142','43189935798:240',
    '57106108463:90','98600981627:141','46833705895:240','10089172872:136',
    '10237195002:111','37593862306:240','92638448741:73','57624185918:240',
  ]);
  const api=Object.freeze({topicFor,topic,plan,validateData,guestKeys});
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.CardsEncounters=api;
})(globalThis);
