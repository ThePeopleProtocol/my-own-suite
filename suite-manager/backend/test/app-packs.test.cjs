const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {SuiteManagerStore}=require('../src/state/suite-manager-store.cjs');
const {AppPackService}=require('../src/apps/app-pack-service.cjs');
const {validatePack,selectPackApplications}=require('../src/apps/app-pack-manifest.cjs');

const digest='sha256:'+'a'.repeat(64);
function fixtures() {
  const provider={id:'fixture-library',name:'Library',account:{service:'web',command:['/account'],username:{field:'user'}},setup:{fields:[{id:'user',type:'text'},{id:'key',type:'password',secret:true}]},storage:{folders:[{name:'Files',service:'web',path:'/data',access:'write'}]},exports:{files:{type:'shared-storage',protocol:'fixture',interfaceVersion:1,title:'Shared files',folder:'Files',access:'write'}}};
  const consumer={id:'fixture-consumer',name:'Consumer',account:{service:'web',command:['/account'],username:{field:'user'}},setup:{fields:[{id:'user',type:'text'}]},integrations:{files:{accepts:[{type:'shared-storage',protocol:'fixture',interfaceVersion:1}],apply:{kind:'shared-storage',service:'web',path:'/data',access:'read'}}}};
  const packages=[provider,consumer].map(manifest=>({manifest,packageId:manifest.id,namespacedPackageId:'x-demo-'+manifest.id,packageDigest:digest,permissions:[],errors:[]}));
  const definition={id:'fixture-pack',name:'Connected apps',summary:'Two apps sharing files.',minimumMosVersion:'0.25.0',choices:[{id:'consumer',label:'Consumer',default:'include',options:[{value:'include',label:'Include'},{value:'later',label:'Later'}]}],applications:[{id:'library',package:provider.id,storage:true},{id:'reader',package:consumer.id,homepage:true,when:{choice:'consumer',equals:'include'}}],connections:[{provider:'library',capability:'files',consumer:'reader',slot:'files'}]};
  return {packages,definition,pack:validatePack(definition,packages,'0.25.0')};
}
function world(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mos-pack-'));
  const store=new SuiteManagerStore(root);
  t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});
  const fixture=fixtures(), instances=new Map(), calls=[];
  store.getAppInstanceByPackageId=id=>instances.get(id) || null;
  store.getAppConfig=()=>[{key:'user',value:'owner@example.test'}];
  store.getAppInstanceFolders=()=>[{driveId:'TEST-DRIVE'}];
  let failConnection=false;
  const appPackages={
    installedPackageFor:instance=>fixture.packages.find(item=>item.namespacedPackageId===instance.packageId),
    async installExternalPackage({candidate}) {calls.push('install:'+candidate.packageId);instances.set(candidate.namespacedPackageId,{id:candidate.packageId,packageId:candidate.namespacedPackageId,packageDigest:candidate.packageDigest,status:'installed',awaitingAccountSince:'now'});},
    async installPackage(id) {calls.push('prepare:'+id);},
    async startPackageRuntime(id) {calls.push('start:'+id);},
    async connectPackages() {calls.push('connect');if(failConnection){failConnection=false;throw Object.assign(new Error('Connection temporarily unavailable'),{code:'APP_INTEGRATION_TEMPORARY'});}},
    async claimPackageAccount(id,{password}) {assert.equal(password,'FixturePassword_12345');calls.push('account:'+id);instances.get(id).awaitingAccountSince=null;},
    async addPackageToHomepage(id) {calls.push('homepage:'+id);},
  };
  const args={store,appPackages,appAgent:{async probeDrive(){return {writable:true,hardlinks:true,sameFilesystemRename:true};}},appUrls:{publicUrlOf:id=>({publicUrl:'https://'+id+'.example.test/'}),publicUrls:()=>()=>({})},externalSources:{async openPack(){return {...fixture,source:{id:'source',revision:'a'.repeat(40),repository:'https://github.com/example/apps'},cleanup(){calls.push('cleanup');}};},recordPackSource(){calls.push('source');}}};
  const service=new AppPackService(args);
  const prepare=()=>service.prepare({url:'https://github.com/example/apps',packId:'fixture-pack',drive:'TEST-DRIVE',username:'owner@example.test'});
  return {root,store,fixture,instances,calls,service,args,prepare,failNextConnection:()=>{failConnection=true;}};
}

test('a pack uses compatible declared connections and filters optional apps with their connections',()=>{
  const {pack,definition,packages}=fixtures();
  assert.equal(selectPackApplications(pack,{consumer:'later'}).applications.length,1);
  assert.deepEqual(selectPackApplications(pack,{consumer:'later'}).connections,[]);
  assert.throws(()=>selectPackApplications(pack,{unknown:'include'}),/unknown/);
  const hostile=structuredClone(definition);
  hostile.applications[0].config={key:'a source cannot choose an internal secret'};
  assert.throws(()=>validatePack(hostile,packages,'0.25.0'),/non-secret/);
  const duplicate=structuredClone(definition);duplicate.connections.push(duplicate.connections[0]);
  assert.throws(()=>validatePack(duplicate,packages,'0.25.0'),/repeated connection/);
});

test('a core-catalog reference resolves only through MOS, never a package supplied by the external source',()=>{
  const {definition,packages}=fixtures();
  definition.applications[1].catalog='mos';
  const core={...packages[1],namespacedPackageId:packages[1].packageId,manifest:{...packages[1].manifest,name:'Core reader'}};
  assert.throws(()=>validatePack(definition,packages,'0.25.0'),/unavailable/);
  const pack=validatePack(definition,packages,'0.25.0',id=>id===core.packageId?core:null);
  assert.equal(pack.applications[1].packageId,core.packageId);
  assert.equal(pack.applications[1].name,'Core reader');
  definition.applications[1].catalog='some-other-catalog';
  assert.throws(()=>validatePack(definition,packages,'0.25.0',()=>core),/invalid/);
});

test('a mixed pack installs its core app natively and reuses it without another external snapshot or account reset',async t=>{
  const w=world(t), core=w.fixture.packages[1];
  core.namespacedPackageId=core.packageId;
  const app=w.fixture.pack.applications[1];app.catalog='mos';app.packageId=core.packageId;
  app.storageSpec={required:true,folders:[{name:'Private files',service:'web',path:'/private'}]};
  w.args.externalSources.corePackageFor=id=>id===core.packageId?core:null;
  w.args.appPackages.installPackage=async(id,input)=>{
    w.calls.push('prepare:'+id);
    if(id===core.packageId && !w.instances.has(id)){
      assert.equal(input.drive,'TEST-DRIVE');
      w.instances.set(id,{id,packageId:id,packageDigest:core.packageDigest,status:'installed',awaitingAccountSince:'now'});
    }
  };
  let review=await w.prepare();
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});await w.service.lastRun;
  assert.equal(w.service.get(review.plan.id).status,'succeeded');
  assert.deepEqual(w.calls.filter(item=>item.startsWith('install:')),['install:fixture-library']);
  const before=w.instances.get(core.packageId);
  review=await w.prepare();assert.equal(review.plan.needsPassword,false);
  w.service.beginConfirmed({confirmationToken:review.confirmationToken});await w.service.lastRun;
  assert.equal(w.service.get(review.plan.id).status,'succeeded');
  assert.equal(w.instances.get(core.packageId),before);
  assert.equal(w.calls.filter(item=>item==='account:'+core.packageId).length,1);
});

test('setup uses native app operations and durable progress without persisting the chosen password',async t=>{
  const w=world(t), review=await w.prepare();
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});
  await w.service.lastRun;
  assert.equal(w.service.get(review.plan.id).status,'succeeded');
  assert.equal(w.calls.filter(item=>item.startsWith('install:')).length,2);
  assert.equal(w.calls.filter(item=>item.startsWith('account:')).length,2);
  assert(w.calls.indexOf('connect')<w.calls.findIndex(item=>item.startsWith('account:')));
  const persisted=w.store.database.prepare('SELECT plan_json,job_json FROM app_packs').all();
  assert(!JSON.stringify(persisted).includes('FixturePassword_12345'));
  const next=await w.prepare();
  assert.equal(next.plan.needsPassword,false);
});

test('retrying a partial setup reuses installed apps and preserves an existing app account',async t=>{
  const w=world(t);w.failNextConnection();
  let review=await w.prepare();
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});
  await w.service.lastRun;
  assert.equal(w.service.get(review.plan.id).status,'failed');
  const first=w.instances.values().next().value;first.awaitingAccountSince=null;
  review=await w.prepare();
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});
  await w.service.lastRun;
  assert.equal(w.service.get(review.plan.id).status,'succeeded');
  assert.equal(w.calls.filter(item=>item.startsWith('install:')).length,2);
  assert.equal(w.calls.filter(item=>item.startsWith('account:')).length,1);
});

test('an interrupted pack is recoverable after a manager restart and a stale preview cannot change an app',async t=>{
  const w=world(t),review=await w.prepare();
  w.service.packStore.savePlan(review.plan.id,review.plan);
  w.service.packStore.saveJob(review.plan.id,{status:'running',steps:[{id:'install:library',status:'running'}]});
  const restarted=new AppPackService(w.args);
  assert.equal(restarted.get(review.plan.id).error.code,'APP_PACK_INTERRUPTED');
  const id=review.plan.applications[0].packageId;
  w.instances.set(id,{id:'changed',packageId:id,packageDigest:'sha256:'+'b'.repeat(64),status:'installed'});
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});
  await w.service.lastRun;
  assert.equal(w.service.get(review.plan.id).error.code,'APP_PACK_APP_CHANGED');
  assert.equal(w.calls.some(item=>item.startsWith('install:') || item.startsWith('start:')),false);
});

test('replacing a sign-in provider schedules its existing consumer for reauthorization',async t=>{
  const w=world(t);
  w.fixture.pack.applications[1].accountWith='library';
  const reader=w.fixture.pack.applications[1];
  w.instances.set(reader.packageId,{id:'existing-reader',packageId:reader.packageId,packageDigest:digest,status:'installed',awaitingAccountSince:null});
  const review=await w.prepare();
  assert.equal(review.plan.applications[1].reauthorize,true);
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});
  await w.service.lastRun;
  assert.equal(w.service.get(review.plan.id).status,'succeeded');
  assert(w.calls.includes('account:'+reader.packageId));
});

test('switching to an already claimed provider reauthorizes its consumer with the provider sign-in name',async t=>{
  const w=world(t);w.fixture.pack.applications[1].accountWith='library';
  let review=await w.prepare();
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});await w.service.lastRun;
  const provider=w.fixture.pack.applications[0];
  const previous=w.instances.get(provider.packageId);
  w.instances.set(provider.packageId,{...previous,id:'replacement-provider',awaitingAccountSince:null});
  w.store.getAppConfig=id=>[{key:'user',value:id==='replacement-provider'?'provider-second@example.test':'owner@example.test'}];
  review=await w.prepare();
  assert.equal(review.plan.applications[0].needsAccount,false);
  assert.equal(review.plan.applications[1].reauthorize,true);
  assert.equal(review.plan.needsPassword,true);
  let username;
  const original=w.args.appPackages.claimPackageAccount;
  w.args.appPackages.claimPackageAccount=async(id,input)=>{username=input.username;return original(id,input);};
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});await w.service.lastRun;
  assert.equal(w.service.get(review.plan.id).status,'succeeded');
  assert.equal(username,'provider-second@example.test');
  assert.throws(()=>w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'}),{code:'APP_PACK_REVIEW_EXPIRED'});
});

test('reinstalling an app after review invalidates consent even when its package digest is unchanged',async t=>{
  const w=world(t);let review=await w.prepare();
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});await w.service.lastRun;
  review=await w.prepare();
  const id=review.plan.applications[0].packageId;
  w.instances.set(id,{...w.instances.get(id),id:'another-instance'});
  w.service.beginConfirmed({confirmationToken:review.confirmationToken});await w.service.lastRun;
  assert.equal(w.service.get(review.plan.id).error.code,'APP_PACK_APP_CHANGED');
});

test('completed setup distinguishes running, stopped, unknown and removed apps',async t=>{
  const w=world(t),review=await w.prepare();
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});await w.service.lastRun;
  const [provider,consumer]=review.plan.applications;
  const list=containersDown=>w.service.list({containersDown})[0].applications.map(app=>app.runtimeState);
  assert.deepEqual(list(()=>false),['running','running']);
  assert.deepEqual(list(id=>id===consumer.packageId),['running','stopped']);
  assert.deepEqual(list(null),['unknown','unknown']);
  w.instances.get(consumer.packageId).status='disabled';
  assert.deepEqual(list(()=>true),['stopped','paused']);
  w.instances.delete(provider.packageId);
  assert.deepEqual(list(null),['missing','paused']);
  assert.equal(w.service.get(review.plan.id).status,'succeeded');
});

test('reviewing changed pack settings updates an existing app without claiming its account again',async t=>{
  const w=world(t),reader=w.fixture.pack.applications[1];
  w.fixture.packages[1].manifest.setup.fields.push({id:'preset',type:'text',label:'Request profile'});
  w.fixture.pack.choices.push({id:'quality',label:'Quality',default:'balanced',options:[{value:'balanced',label:'Balanced'},{value:'saver',label:'Saver'}]});
  reader.config={preset:{choice:'quality'}};
  let preset='balanced';
  w.store.getAppConfig=()=>[{key:'user',value:'owner@example.test'},{key:'preset',value:preset}];
  w.args.appPackages.configurePackSettings=async(id,changes)=>{assert.equal(id,reader.packageId);preset=changes[0].after;};
  let review=await w.prepare();
  w.service.beginConfirmed({confirmationToken:review.confirmationToken,password:'FixturePassword_12345'});await w.service.lastRun;
  const identity=w.instances.get(reader.packageId);
  review=await w.service.prepare({url:'https://github.com/example/apps',packId:'fixture-pack',drive:'TEST-DRIVE',username:'owner@example.test',choices:{quality:'saver'}});
  assert.deepEqual(review.plan.applications[1].settingsChanges,[{key:'preset',label:'Request profile',before:'balanced',after:'saver'}]);
  assert.equal(review.plan.needsPassword,false);
  w.service.beginConfirmed({confirmationToken:review.confirmationToken});await w.service.lastRun;
  assert.equal(w.service.get(review.plan.id).status,'succeeded');assert.equal(preset,'saver');assert.equal(w.instances.get(reader.packageId),identity);
  assert.equal(w.calls.filter(item=>item.startsWith('account:')).length,2);
});
