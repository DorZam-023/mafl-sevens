const specs=[["Teams", "teams", "TeamID"], ["Players", "players", "PlayerID"], ["Competitions", "competitions", "CompetitionID"], ["Fixtures", "fixtures", "FixtureID"], ["Match Performance", "performances", "PerformanceID"], ["News & Announcements", "news", "NewsID"], ["Staff", "staff", "StaffID"], ["Registrations", "registrations", "PersonID"], ["Seasons", "seasons", "Season"], ["Suspensions", "historical", "SuspensionID"], ["Match Reports", "reports", "ReportID"]];
const clean=v=>v===undefined||v===null||v===''?null:typeof v==='string'?v.trim():v;
const excelDate=n=>{const d=XLSX.SSF.parse_date_code(n);return d?`${d.y}-${String(d.m).padStart(2,'0')}-${String(d.d).padStart(2,'0')}`:null};
const normalize=(obj)=>{for(const key of ['Date','RegistrationDate','DeregistrationDate','DecisionDate'])if(obj[key]!=null){const v=obj[key];if(typeof v==='number')obj[key]=excelDate(v);else if(v instanceof Date)obj[key]=v.toISOString().slice(0,10);else obj[key]=String(v).slice(0,10)}if(obj.Kickoff!=null){let v=obj.Kickoff;if(typeof v==='number'){const seconds=Math.round((v%1)*86400);obj.Kickoff=`${String(Math.floor(seconds/3600)%24).padStart(2,'0')}:${String(Math.floor(seconds/60)%60).padStart(2,'0')}:00`}else if(v instanceof Date)obj.Kickoff=`${String(v.getHours()).padStart(2,'0')}:${String(v.getMinutes()).padStart(2,'0')}:00`;else obj.Kickoff=String(v).trim()}return obj};
const readSheet=(wb,sheet,key)=>{const matrix=XLSX.utils.sheet_to_json(wb.Sheets[sheet],{header:1,defval:null,raw:true,blankrows:false});const idx=matrix.findIndex(row=>row.some(v=>String(v??'').trim()===key));if(idx<0)throw Error(`${sheet}: header '${key}' not found.`);const headers=matrix[idx].map(v=>String(v??'').trim());const rows=matrix.slice(idx+1).filter(row=>row.some(v=>v!==null&&v!==''));return rows.filter(row=>row[headers.indexOf(key)]!=null&&String(row[headers.indexOf(key)]).trim()!=='').map(row=>normalize(Object.fromEntries(headers.map((h,i)=>[h,clean(row[i])]).filter(([h])=>h))))};
function calculateGK(db){
 const errors=[], groups=new Map();
 for(const p of db.performances){
  const raw=p.GKGoalsConceded, t=String(p.GKPlayingTime??'').trim();
  const isGK=raw!==null&&raw!==undefined&&String(raw).trim()!==''&&String(raw).trim().toUpperCase()!=='N/A';
  p.GKQualifyingAppearance=0;p.GKCleanSheet=0;
  if(!isGK){if(t&&t!=='Did not play as GK'&&t!=='Unconfirmed')errors.push(`${p.PerformanceID}: GK playing time requires goals conceded (enter 0 if none).`);continue;}
  const gc=Number(raw);if(!Number.isInteger(gc)||gc<0){errors.push(`${p.PerformanceID}: invalid GK goals conceded`);continue;}
  if(String(p.Played).toLowerCase()!=='yes'){errors.push(`${p.PerformanceID}: GK performance must be marked Played`);continue;}
  if(!['Full match','Over half','Exactly half','Less than half'].includes(t)){errors.push(`${p.PerformanceID}: confirm GK playing time`);continue;}
  const majority=t==='Full match'||t==='Over half';p.GKQualifyingAppearance=Number(majority||gc>0);p.GKCleanSheet=Number(majority&&gc===0);
  const key=JSON.stringify([p.FixtureID,p.TeamID]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(p);
 }
 for(const [key,rows] of groups){if(rows.length>1&&(rows.some(p=>p.GKPlayingTime==='Full match')||rows.filter(p=>p.GKPlayingTime==='Over half').length>1))errors.push(`${key}: inconsistent shared GK playing times`);}
 return errors;
}
// Pure converter module. Inputs are arrays of workbook row objects.
function calculate({fixtures,competitions,performance,staff=[],historical=[],adjustments=[],seasons=[]}) {
 const warnings=[], bans=[], counters=new Map(), reserved=new Set(), league=new Map(), cup=new Set();
 const types=new Map(competitions.map(c=>[c.CompetitionID,c.CompetitionType]));
 const people=new Map(staff.map(s=>[s.StaffID,s.PersonID]));
 const byId=new Map(fixtures.map(f=>[f.FixtureID,f]));
 const order=f=>String(f.OriginalFixtureOrder||f.FixtureID);
 const sorted=[...fixtures].sort((a,b)=>order(a).localeCompare(order(b),undefined,{numeric:true}));
 const key=(p,f)=>`${p}|${f}`;
 const done=f=>f.Played==='Yes'||!!f.ForfeitingTeamID;
 const serves=(f,t)=>done(f)&&f.ForfeitingTeamID!==t;
 const reset=(season,t,p,role)=>{for(const k of counters.keys())if(k.startsWith(`${season}|${t}|`)&&(!p||k.startsWith(`${season}|${t}|${p}|`))&&(!role||k.endsWith(`|${role}`)))counters.set(k,0)};
 function assign(b, explicit=[]){const trigger=byId.get(b.TriggerFixture); if(!trigger)throw Error('Unknown trigger '+b.TriggerFixture); const eligible=f=>f.Season===trigger.Season&&[f.HomeTeamID,f.AwayTeamID].includes(b.TeamID)&&f.ForfeitingTeamID!==b.TeamID&&!reserved.has(key(b.PersonID,f.FixtureID)); const candidates=[...explicit.map(id=>byId.get(id)).filter(Boolean),...sorted.filter(f=>order(f).localeCompare(order(trigger),undefined,{numeric:true})>0)]; b.fixtures=[]; for(const f of candidates){if(b.fixtures.length>=b.Length)break;if(!eligible(f))continue;reserved.add(key(b.PersonID,f.FixtureID));b.fixtures.push(f.FixtureID)} b.Served=b.fixtures.filter(id=>serves(byId.get(id),b.TeamID)).length;b.Remaining=b.Length-b.Served;b.status=b.Remaining===0?'served':'active';if(b.fixtures.length<b.Length)warnings.push('Unallocated matches: '+b.SuspensionID);bans.push(b); }
 function impose(b,explicit=[]){const changes=adjustments.filter(a=>a.SuspensionID===b.SuspensionID);b.originalLength=b.Length;b.adjustments=changes;for(const a of changes){if(!a.Reason||!a.DecisionDate)throw Error('Adjustment requires reason and date');b.Length=a.NewLength;if(!Number.isInteger(b.Length)||b.Length<0)throw Error('Invalid adjusted length')}assign(b,explicit)}
 const chronological=[...fixtures].filter(done).sort((a,b)=>String(a.Date).localeCompare(String(b.Date))||String(a.Kickoff).localeCompare(String(b.Kickoff)));
 for(const f of chronological){const teams=[f.HomeTeamID,f.AwayTeamID];const type=types.get(f.CompetitionID);for(const t of teams){const k=f.Season+'|'+t;if(['Cup','Knockout','Super Cup'].includes(type)&&!cup.has(k)){reset(f.Season,t);cup.add(k)}}
 const rows=performance.filter(r=>r.FixtureID===f.FixtureID);const handled=new Set();
 for(const r of rows){const role=r.RecordRole||'Player',p=role==='Staff'?people.get(r.StaffID):r.PlayerID,t=r.TeamID;if(!p)continue;const k=`${f.Season}|${t}|${p}|${role}`;const h=historical.find(b=>b.TriggerFixture===f.FixtureID&&b.PersonID===p);if(h&&!handled.has(h.SuspensionID)){impose({...h,Length:Number(h.Length)},[h.AffectedFixture1,h.AffectedFixture2].filter(Boolean));handled.add(h.SuspensionID);reset(f.Season,t,p,role);continue}if(h)continue;const yc=Number(r.YellowCards)||0,rc=Number(r.RedCards)||0;let reason='',length=0;if(rc||yc>=2){reason=r.DismissalType||(yc>=2?'Second yellow':'Direct red');length=2}else{const n=(counters.get(k)||0)+yc;counters.set(k,n);if(n>=3){reason='3 accumulated yellow cards';length=1}}if(length){impose({SuspensionID:`AUTO-${f.FixtureID}-${p}-${role}`,PersonID:p,TeamID:t,TriggerFixture:f.FixtureID,Reason:reason,Length:length});reset(f.Season,t,p,role)}}
 for(const h of historical.filter(b=>b.TriggerFixture===f.FixtureID&&!handled.has(b.SuspensionID))){impose({...h,Length:Number(h.Length)},[h.AffectedFixture1,h.AffectedFixture2].filter(Boolean));reset(f.Season,h.TeamID,h.PersonID,h.RecordRole||h.Role||'Player')}
 if(type==='League')for(const t of teams){const k=f.Season+'|'+t;league.set(k,(league.get(k)||0)+1);if(league.get(k)===5)reset(f.Season,t)} }
 for(const b of bans){const season=byId.get(b.TriggerFixture).Season;const record=seasons.find(s=>s.Season===season);if(b.Remaining>0&&record&&/^(completed|closed|archived|ended|inactive)$/i.test(String(record.Status).trim()))b.status='expired';}
 return {bans,counters:Object.fromEntries(counters),warnings};
}

function validateGoals(db){
 const errors=[];const count=(v)=>v==null||v===''?0:Number(v);
 for(const f of db.fixtures){
  for(const side of ['Home','Away']){
   const og=count(f[side+'OwnGoalsBenefited']);
   if(!Number.isInteger(og)||og<0){errors.push(`${f.FixtureID}: invalid ${side} own goals`);continue;}
   if(f.Played!=='Yes'||f.ForfeitingTeamID)continue;
   const rows=db.performances.filter(r=>r.FixtureID===f.FixtureID&&r.TeamID===f[side+'TeamID']&&r.RecordRole!=='Staff');
   const goals=rows.map(r=>count(r.Goals));
   if(goals.some(n=>!Number.isInteger(n)||n<0)){errors.push(`${f.FixtureID}: invalid ${side} player goals`);continue;}
   const total=goals.reduce((a,b)=>a+b,0)+og;
   if(total!==Number(f[side+'Score']))errors.push(`${f.FixtureID}: ${side} goals mismatch: player goals + own goals = ${total}, official score ${f[side+'Score']}`);
  }
 }
 return errors;
}

function convert(db){
for(const a of db.adjustments||[]) {if(!a.SuspensionID||!a.Reason||!a.DecisionDate||!Number.isInteger(a.NewLength)||a.NewLength<0)throw Error('Invalid suspension adjustment');}
const errors=[],warnings=[]; const ids={};
for(const [sheet,prop,key] of specs){const set=new Set();for(const r of db[prop]){const id=prop==='registrations'?[r.Season,r.PersonID,r.TeamID,r.Role,r.RegistrationDate].join('|'):r[key];if(set.has(id))errors.push('Duplicate '+sheet+': '+id);set.add(id)}ids[prop]=set;}
for(const r of db.performances){if(!ids.fixtures.has(r.FixtureID))errors.push('Unknown fixture '+r.PerformanceID);if(!(r.RecordRole==='Staff'?ids.staff.has(r.StaffID):ids.players.has(r.PlayerID)))errors.push('Unknown person '+r.PerformanceID);if(!ids.teams.has(r.TeamID))errors.push('Unknown team '+r.PerformanceID);}
for(const f of db.fixtures){if(!ids.competitions.has(f.CompetitionID))errors.push('Unknown competition '+f.FixtureID);for(const t of [f.HomeTeamID,f.AwayTeamID])if(t&&t!=='TBC'&&!ids.teams.has(t))errors.push('Unknown team '+f.FixtureID);if(f.Played==='Yes'&&(f.HomeScore==null||f.AwayScore==null))errors.push('Missing score '+f.FixtureID);if(/forfeit/i.test(f.Status||'')&&!f.ForfeitingTeamID)errors.push('Missing forfeiting team '+f.FixtureID);}
errors.push(...validateGoals(db));
errors.push(...calculateGK({performances:db.performances.filter(r=>r.RecordRole!=='Staff')}));if(errors.length)throw Error(errors.join('\n'));
const result=calculate({fixtures:db.fixtures,competitions:db.competitions,performance:db.performances,staff:db.staff,historical:db.historical,adjustments:db.adjustments||[],seasons:db.seasons});warnings.push(...result.warnings); for(const a of db.adjustments||[])if(!result.bans.some(b=>b.SuspensionID===a.SuspensionID))throw Error('Unknown adjustment suspension: '+a.SuspensionID); for(const b of result.bans){if(b.adjustments?.length){const a=b.adjustments.at(-1);b.CommitteeReason=a.Reason;b.DecisionDate=a.DecisionDate;}}
const pick=(r,keys)=>Object.fromEntries(keys.split(' ').map(k=>[k,r[k]??null]));const publicRows=(rows,keys)=>rows.map(r=>pick(r,keys));
const stats={};for(const r of db.performances){const id=r.RecordRole==='Staff'?r.StaffID:r.PlayerID;const k=[r.RecordRole||'Player',id].join('|');const s=stats[k]??={id,role:r.RecordRole||'Player',APP:0,GLS:0,YC:0,RC:0,MOTM:0,GKOTM:0,GC:0,GKAPP:0,CS:0};s.APP+=Number(r.OfficialAppearance)||0;for(const [a,b] of [['GLS','Goals'],['YC','YellowCards'],['RC','RedCards'],['GC','GKGoalsConceded'],['GKAPP','GKQualifyingAppearance'],['CS','GKCleanSheet']])s[a]+=Number(r[b])||0;s.MOTM+=Number(r.MOTM==='Yes');s.GKOTM+=Number(r.GKOTM==='Yes');}for(const s of Object.values(stats)){s.GPG=s.APP?s.GLS/s.APP:null;s['GC/G']=s.GKAPP?s.GC/s.GKAPP:null;}
const data={schemaVersion:3,teams:publicRows(db.teams,'TeamID TeamName ShortName Division Active PhotoFileName'),players:publicRows(db.players,'PlayerID TeamID ShirtNumber PlayerName Position Active PhotoFileName'),competitions:publicRows(db.competitions,'CompetitionID CompetitionName CompetitionType Season Division Active'),fixtures:publicRows(db.fixtures,'FixtureID Season CompetitionID Matchday HomeTeamID AwayTeamID Date Kickoff Venue Status HomeScore AwayScore Played ForfeitingTeamID HomeOwnGoalsBenefited AwayOwnGoalsBenefited'),performances:publicRows(db.performances,'PerformanceID FixtureID PlayerID TeamID AppearanceType Played Goals YellowCards RedCards MOTM GKOTM GKGoalsConceded RecordRole StaffID OfficialAppearance GKPlayingTime GKQualifyingAppearance GKCleanSheet'),staff:publicRows(db.staff,'StaffID PersonID TeamID Name PhotoFileName Status'),registrations:publicRows(db.registrations,'Season PersonID TeamID Role RegistrationDate DeregistrationDate Status'),seasons:publicRows(db.seasons,'Season Status'),news:publicRows(db.news.filter(r=>r.Status==='Published'),'NewsID Date Title Category ShortText FullText Status Featured RelatedFixtureID'),suspensions:publicRows(result.bans,'PersonID TeamID Reason Length Served Remaining fixtures status CommitteeReason DecisionDate'),statistics:Object.values(stats)};data.matchReports=data.fixtures.filter(f=>f.Played==='Yes').map(f=>({FixtureID:f.FixtureID,performances:data.performances.filter(r=>r.FixtureID===f.FixtureID)}));return {data,warnings};}
