(function(root){
  'use strict';

  function shortTime(months){
    if(months<12)return `${months}个月`;
    const years=Math.floor(months/12),rest=months%12;
    return `${years}年${rest?`${rest}个月`:''}`;
  }

  // These are relationships between fields on one snapshot, not a generated biography.
  function ordinaryInsight(person){
    if(!person.wish)return '';
    const remaining=person.remaining;
    if(Number.isInteger(remaining)&&remaining>0&&remaining<=12){
      const time=shortTime(remaining);
      if(person.wishKind==='heal')return `这份愿望盼的是身体好转，卡片设定的余下时间却只有${time}。`;
      if(['longLife','familyLives','stayTogether','seeFuture','returnHome','growUp'].includes(person.wishKind))
        return `这份愿望还指向未来，而卡片设定的余下时间只有${time}。愿望是否实现，并没有写在这张卡里。`;
    }
    const fame=person.attributes?.[3]?.score;
    if(person.wishKind==='quiet'&&Number.isFinite(fame)&&fame>=95)
      return '名气很高的这张卡，愿望却落在安静的日常。名气与此刻想要的生活，是两件不同的事。';
    return '';
  }

  function safeSource(value){
    if(typeof value!=='string')return '';
    try{
      const url=new URL(value);
      return url.protocol==='https:'&&!url.username&&!url.password?url.href:'';
    }catch{return '';}
  }

  function describe(person,profile){
    const historical=!!person?.historical;
    return {
      kind:historical?'historical':'simulated',
      insight:person&&!historical?ordinaryInsight(person):'',
      basis:historical&&typeof profile?.[4]==='string'?profile[4]:'',
      source:historical?safeSource(profile?.[5]):'',
    };
  }

  root.CardsReading=Object.freeze({describe});
})(globalThis);
