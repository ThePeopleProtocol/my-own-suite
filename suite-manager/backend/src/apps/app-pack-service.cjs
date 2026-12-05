const crypto = require('node:crypto');
const {CodedError} = require('../../../../shared/coded-error.cjs');
const {accountOf,accountInputProblem} = require('../../../../shared/app-account-contract.cjs');
const {AppJobs} = require('./app-jobs.cjs');
const {selectPackApplications} = require('./app-pack-manifest.cjs');
const {AppPackStore} = require('./app-pack-store.cjs');
const {reviewPackSettings}=require('./app-pack-settings.cjs');

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function refused(code,message) { return new CodedError(code,message,{statusCode:409}); }

class AppPackService extends AppJobs {
  constructor({appPackages,appAgent,appUrls,externalSources,homepageConfig,logger,store,now=()=>Date.now()}) {
    super({busyMessage:'This app pack is already being set up.',failureCode:'APP_PACK_SETUP_FAILED',failureEvent:'app-pack-setup-failed',logger,now});
    Object.assign(this,{appPackages,appAgent,appUrls,externalSources,homepageConfig,store});
    this.packStore = new AppPackStore(store);
    this.previews = new Map();
    for (const saved of this.packStore.list()) {
      if (saved.job?.status === 'running') {
        saved.job.status='failed';
        saved.job.error={code:'APP_PACK_INTERRUPTED',message:'Setup was interrupted. Retry to continue with the apps and connections already prepared.'};
        for (const step of saved.job.steps) if (step.status==='running') step.status='failed';
        this.packStore.saveJob(saved.id,saved.job);
      }
      if(saved.job) this.jobs.set(saved.id,saved.job);
    }
  }

  list({containersDown=null} = {}) {
    return this.packStore.list().map(saved => ({...saved,job:this.get(saved.id),applications:saved.plan.applications.map(app => {
      const instance=this.store.getAppInstanceByPackageId(app.packageId);
      const runtimeState=!instance ? 'missing' : instance.status==='disabled' ? 'paused' : containersDown ? containersDown(app.packageId) ? 'stopped' : 'running' : 'unknown';
      return {id:app.id,packageId:app.packageId,name:app.name,installed:Boolean(instance),status:instance?.status || 'available',runtimeState,publicUrl:instance ? this.appUrls.publicUrlOf(app.packageId).publicUrl : null};
    })}));
  }

  candidateFor(opened, app) {
    return app.catalog==='mos' ? this.externalSources.corePackageFor(app.package) : opened.packages.find(item=>item.namespacedPackageId===app.packageId);
  }

  async prepare({url,packId,choices={},drive,username}) {
    const opened=await this.externalSources.openPack(url,packId);
    try {
      const selected=selectPackApplications(opened.pack,choices);
      if(selected.applications.some(app=>app.storage) && (typeof drive!=='string' || !drive)) throw refused('APP_PACK_DRIVE_REQUIRED','Choose where to keep this pack\'s files.');
      const storage=selected.applications.some(app=>app.storage) ? await this.appAgent.probeDrive({driveId:drive}) : null;
      if(storage && !storage.writable && selected.applications.some(app=>app.storageSpec?.folders?.some(folder=>folder.access==='write'))) throw refused('APP_PACK_STORAGE_READONLY','Choose writable storage for the files this pack saves.');
      const ownerName=typeof username==='string' && username.trim() ? username.trim() : this.store.getOwner()?.email;
      if(!ownerName || ownerName.length>254) throw refused('APP_PACK_ACCOUNT_REQUIRED','Choose a sign-in name for the new apps.');
      const manifests=new Map();
      const applications=selected.applications.map(app=>{
        const existing=this.store.getAppInstanceByPackageId(app.packageId);
        const candidate=this.candidateFor(opened,app);
        const manifest=existing ? this.appPackages.installedPackageFor(existing).manifest : candidate.manifest;
        manifests.set(app.id,manifest);
        if(existing && app.storage && this.store.getAppInstanceFolders(existing.id).some(folder=>folder.driveId!==drive)) throw refused('APP_PACK_STORAGE_ALREADY_PLACED','This app already keeps its files on another drive. Choose its existing drive; setup never moves a library automatically.');
        const config={...app.config};
        const settingsChanges=existing ? reviewPackSettings(manifest,config,this.store.getAppConfig(existing.id)) : [];
        if(manifest.account?.username?.field) config[manifest.account.username.field]=ownerName;
        const account=accountOf(manifest);
        const accountRules=account ? {minLength:account.minLength,maxBytes:account.maxBytes,usernameField:account.usernameField,usernamePattern:account.usernamePattern} : null;
        return {...app,config,settingsChanges,accountRules,instanceId:existing?.id || null,existing:Boolean(existing),needsAccount:Boolean(manifest.account && (!existing || existing.awaitingAccountSince)),packageDigest:existing?.packageDigest || app.packageDigest};
      });
      for (const app of applications.filter(item=>item.accountWith)) {
        const provider=applications.find(item=>item.id===app.accountWith);
        const previous=this.packStore.get(hash([opened.source.id,packId]));
        const previousProvider=previous?.plan.applications.find(item=>item.id===app.accountWith);
        const providerChanged=previousProvider && (previousProvider.packageId!==provider.packageId || (previousProvider.instanceId && previousProvider.instanceId!==provider.instanceId));
        const pendingReauthorization=previous?.plan.applications.find(item=>item.id===app.id)?.reauthorize && previous.job?.steps.find(step=>step.id==='account:'+app.id)?.status!=='complete';
        app.reauthorize=Boolean(app.existing && (provider.needsAccount || providerChanged || pendingReauthorization));
        app.needsAccount=app.needsAccount || app.reauthorize;
        const existing=this.store.getAppInstanceByPackageId(provider.packageId);
        const candidate=this.candidateFor(opened,provider);
        const manifest=existing ? this.appPackages.installedPackageFor(existing).manifest : candidate.manifest;
        const field=manifest.account?.username?.field;
        const actual=existing && field ? this.store.getAppConfig(existing.id).find(row=>row.key===field)?.value : null;
        const own=manifests.get(app.id).account?.username?.field;
        if(own) app.config[own]=actual || provider.config[field] || ownerName;
      }
      for(const app of applications.filter(item=>item.needsAccount && item.accountRules?.usernamePattern)) {
        const rule=app.accountRules;
        if(!new RegExp(`^(?:${rule.usernamePattern})$`,'u').test(app.config[rule.usernameField] || '')) throw refused('APP_PACK_USERNAME_REJECTED',`${app.name} does not accept this sign-in name. Choose another before installing.`);
      }
      for(const connection of selected.connections) {
        const capability=manifests.get(connection.provider).exports?.[connection.capability], slot=manifests.get(connection.consumer).integrations?.[connection.slot];
        if(!capability || !slot?.accepts?.some(item=>item.type===capability.type && item.interfaceVersion===capability.interfaceVersion && (!item.protocol || item.protocol===capability.protocol))) throw refused('APP_PACK_APP_UPDATE_REQUIRED','An existing app does not support a required connection. Update that app before setting up this pack.');
      }
      const sourceUrl=opened.source.repository + (opened.source.ref ? '/tree/'+opened.source.ref : '');
      const plan={id:hash([opened.source.id,packId]),packId,url:sourceUrl,source:opened.source,name:opened.pack.name,summary:opened.pack.summary,choices:selected.choices,drive,storage,applications,connections:selected.connections,readyNotice:opened.pack.readyNotice,needsPassword:applications.some(app=>app.needsAccount)};
      for(const saved of this.packStore.list()) if(saved.id!==plan.id && saved.plan.applications.some(held=>applications.some(app=>app.packageId===held.packageId))) throw refused('APP_PACK_APP_IN_USE','An app in this selection already belongs to another pack.');
      const token=hash(plan);
      this.previews.set(token,{plan,expires:this.now()+15*60*1000});
      for(const [key,value]of this.previews) if(value.expires<this.now()) this.previews.delete(key);
      return {plan,confirmationToken:token};
    } finally {opened.cleanup();}
  }

  beginConfirmed({confirmationToken,password}) {
    const preview=this.previews.get(confirmationToken);
    if(!preview || preview.expires<this.now()) throw refused('APP_PACK_REVIEW_EXPIRED','Review the app pack again before installing.');
    if(preview.plan.needsPassword && (typeof password!=='string' || password.length<8 || password.length>1024)) throw refused('APP_PACK_PASSWORD_REQUIRED','Choose an app sign-in password of at least eight characters. If this setup connects to an existing account, use its current password.');
    for(const app of preview.plan.applications.filter(item=>item.needsAccount && item.accountRules)) {
      const problem=accountInputProblem(app.accountRules,{password,username:app.config[app.accountRules.usernameField]});
      if(problem) throw refused('APP_PACK_ACCOUNT_REJECTED',`${app.name}: ${problem.message}`);
    }
    if(this.get(preview.plan.id)?.status==='running') throw refused('APP_OPERATION_IN_PROGRESS','This app pack is already being set up.');
    this.previews.delete(confirmationToken);
    this.packStore.savePlan(preview.plan.id,preview.plan);
    return {id:preview.plan.id,job:super.begin(preview.plan.id,{plan:preview.plan,password})};
  }

  stepsFor({plan}) {
    return [...plan.applications.map(app=>'install:'+app.id),...plan.connections.map((item,index)=>'connect:'+index),...plan.applications.filter(app=>app.needsAccount).map(app=>'account:'+app.id),...plan.applications.filter(app=>app.homepage).map(app=>'homepage:'+app.id),'ready'];
  }

  async run(id,job,input) {
    try { await super.run(id,job,input); }
    finally { input.password=null; this.packStore.saveJob(id,job); }
  }

  async perform(id,input,markStep) {
    const {plan}=input;
    const mark=(step,status)=>{markStep(step,status);this.packStore.saveJob(id,this.get(id));};
    const urls=packageId=>({...this.appUrls.publicUrlOf(packageId),publicUrlFor:this.appUrls.publicUrls()});
    const opened=await this.externalSources.openPack(plan.url,plan.packId,plan.source.revision);
    try {
      this.externalSources.recordPackSource(opened.source);
      for(const app of plan.applications) {
        const step='install:'+app.id;
        mark(step,'running');
        let instance=this.store.getAppInstanceByPackageId(app.packageId);
        if(instance && (instance.packageDigest!==app.packageDigest || (app.existing && app.instanceId && app.instanceId!==instance.id))) throw refused('APP_PACK_APP_CHANGED','An app changed after this review. Review the pack again before continuing.');
        if(!instance) {
          const candidate=this.candidateFor(opened,app);
          if(!candidate || candidate.packageDigest!==app.packageDigest) throw refused('APP_PACK_SOURCE_CHANGED','The app pack no longer matches the version you reviewed.');
          if(app.catalog!=='mos')await this.appPackages.installExternalPackage({candidate,input:app.config});
        }
        await this.appPackages.installPackage(app.packageId,{config:app.config,...(app.storage || (!instance && app.storageSpec?.required) ? {drive:plan.drive} : {})});
        instance=this.store.getAppInstanceByPackageId(app.packageId);
        app.instanceId=instance.id;
        this.packStore.savePlan(id,plan);
        if(instance.status==='disabled') await this.appPackages.enablePackage(app.packageId,urls(app.packageId));
        if(app.settingsChanges?.length)await this.appPackages.configurePackSettings(app.packageId,app.settingsChanges,urls(app.packageId));
        else if(instance.status!=='disabled')await this.appPackages.startPackageRuntime(app.packageId,urls(app.packageId));
        mark(step,'complete');
      }
      for(const [index,connection]of plan.connections.entries()) {
        const step='connect:'+index;
        mark(step,'running');
        const provider=plan.applications.find(app=>app.id===connection.provider), consumer=plan.applications.find(app=>app.id===connection.consumer);
        await this.appPackages.connectPackages({providerPackageId:provider.packageId,consumerPackageId:consumer.packageId,providerCapabilityId:connection.capability,slotId:connection.slot,requestContext:{publicUrlFor:this.appUrls.publicUrls()}});
        mark(step,'complete');
      }
      for(const app of plan.applications.filter(item=>item.needsAccount)) {
        const step='account:'+app.id;
        mark(step,'running');
        if(this.store.getAppInstanceByPackageId(app.packageId)?.awaitingAccountSince || app.reauthorize) {
          let last;
          for(let attempt=0;attempt<12;attempt++) {
            try { await this.appPackages.claimPackageAccount(app.packageId,{password:input.password,...(app.accountWith && app.accountRules?.usernameField ? {username:app.config[app.accountRules.usernameField]} : {})});last=null;break; }
            catch(error) {
              if(!['APP_ACCOUNT_NOT_READY','APP_AGENT_TIMEOUT','APP_AGENT_UNAVAILABLE'].includes(error.code)) throw error;
              last=error;
              await new Promise(resolve=>setTimeout(resolve,3000));
            }
          }
          if(last) throw last;
        }
        mark(step,'complete');
      }
      input.password=null;
      for(const app of plan.applications.filter(item=>item.homepage)) {
        const step='homepage:'+app.id;
        mark(step,'running');
        await this.appPackages.addPackageToHomepage(app.packageId,this.homepageConfig,this.appUrls.publicUrlOf(app.packageId));
        mark(step,'complete');
      }
      mark('ready','complete');
      return {notice:plan.readyNotice ? {message:plan.readyNotice,detail:'External content sources are configured in the relevant apps.'} : null};
    } finally {opened.cleanup();input.password=null;}
  }
}

module.exports={AppPackService};
