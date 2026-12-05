import {createPortal} from 'react-dom';
import {useEffect,useState} from 'react';
import {AdvancedPanel,DisclosureRow,PanelItem,Checkbox,Icon,RowSelect,Notice,Row,RowInput,Rows,RowValue} from '../../components/ui';
import {ProgressSteps,type ProgressStep} from '../../components/ProgressSteps';
import {jsonResponse,postJson} from '../../lib/api';
import type {Owner} from '../setup/types';
import {DriveChoice,useDriveChoice} from './DriveChoice';
import type {AppPackDefinition,AppPackPlan,AppPackRecord,ExternalResolveResponse} from './types';

type Selection={definition:AppPackDefinition;url:string;recordId?:string};
function settingLabel(pack:AppPackDefinition,appId:string,key:string,value:string|null) {
  const reference=pack.applications.find(app=>app.id===appId)?.config?.[key];
  const choice=reference && typeof reference==='object' ? pack.choices.find(item=>item.id===reference.choice) : null;
  return choice?.options.find(option=>option.value===value)?.label || value || 'not set';
}
function availability(record:AppPackRecord|null) {
  const apps=record?.applications || [];
  return {
    missing:apps.filter(app=>!app.installed),
    paused:apps.filter(app=>app.installed && app.status==='disabled'),
    stopped:apps.filter(app=>app.installed && app.status!=='disabled' && app.runtimeState==='stopped'),
    unknown:apps.filter(app=>app.installed && app.status!=='disabled' && !['running','stopped'].includes(app.runtimeState)),
  };
}
function statusLabel(record:AppPackRecord) {
  if(record.job?.status==='running')return 'Setting up';
  const state=availability(record);
  if(state.missing.length)return 'Some apps are missing';
  if(state.paused.length)return 'Some apps are paused';
  if(state.stopped.length)return 'Some apps are not running';
  if(state.unknown.length)return 'App status is unavailable';
  return record.job?.status==='succeeded' ? 'Setup completed' : 'Setup needs attention';
}
function progress(record:AppPackRecord):ProgressStep[] {
  const {plan}=record;
  return (record.job?.steps || []).map(step=>{
    const [kind,key]=step.id.split(':');
    const app=plan.applications.find(item=>item.id===key);
    const connection=kind==='connect' ? plan.connections[Number(key)] : null;
    const from=connection && plan.applications.find(item=>item.id===connection.provider)?.name;
    const to=connection && plan.applications.find(item=>item.id===connection.consumer)?.name;
    return {...step,label:kind==='install' ? `Prepare ${app?.name || 'app'}` : kind==='connect' ? `Connect ${from} with ${to}` : kind==='account' ? `Set up ${app?.name || 'app'} sign-in` : kind==='homepage' ? `Add ${app?.name || 'app'} to your start page` : 'Ready to use',detail:kind==='install' ? 'Existing apps and their data are kept.' : kind==='connect' ? 'Applying the appâ€™s declared connection and access.' : kind==='account' ? 'Your chosen password is used once and never kept by MOS.' : ''};
  });
}

function PackSetup({selection,owner,record,onClose,onStarted}:{selection:Selection;owner:Owner;record:AppPackRecord|null;onClose:()=>void;onStarted:(id:string)=>void}) {
  const pack=selection.definition;
  const storage=pack.applications.find(app=>app.storage)?.storageSpec || null;
  const drive=useDriveChoice(storage,Boolean(storage));
  const [choices,setChoices]=useState<Record<string,string>>(Object.fromEntries(pack.choices.map(choice=>[choice.id,choice.options.some(option=>option.value===record?.plan.choices[choice.id]) ? record?.plan.choices[choice.id] ?? choice.default : choice.default])));
  const [username,setUsername]=useState(owner.email);
  const [password,setPassword]=useState('');
  const [review,setReview]=useState<{plan:AppPackPlan;confirmationToken:string}|null>(null);
  const [acknowledged,setAcknowledged]=useState(false);
  const [editing,setEditing]=useState(false);
  const [busy,setBusy]=useState(false);
  const [starting,setStarting]=useState(false);
  const [checkRevision,setCheckRevision]=useState(0);
  const [error,setError]=useState('');
  const running=record?.job?.status==='running';
  const {missing,paused,stopped,unknown}=availability(record);
  const done=record?.job?.status==='succeeded' && !editing && !missing.length && !paused.length && !stopped.length && !unknown.length;
  const choiceKey=JSON.stringify(choices);
  useEffect(()=>{if(record?.plan.drive)drive.setDrive(record.plan.drive);},[]);
  useEffect(()=>{
    const close=(event:KeyboardEvent)=>{if(event.key==='Escape')onClose();};
    document.addEventListener('keydown',close);
    return ()=>document.removeEventListener('keydown',close);
  },[onClose]);
  useEffect(()=>{
    if(running || done || starting)return;
    let active=true;
    setReview(null);setAcknowledged(false);setError('');
    if(storage && !drive.drive){setBusy(false);return;}
    setBusy(true);
    const timer=window.setTimeout(()=>{
      void postJson<{plan:AppPackPlan;confirmationToken:string}>('/suite-manager/api/apps/packs/prepare',{url:selection.url,packId:pack.id,choices:JSON.parse(choiceKey),drive:drive.drive,username},'Unable to check this setup.').then(result=>{
        if(active)setReview(result);
      }).catch(caught=>{if(active)setError(caught instanceof Error ? caught.message : 'Unable to check this setup.');}).finally(()=>{if(active)setBusy(false);});
    },400);
    return ()=>{active=false;window.clearTimeout(timer);};
  },[choiceKey,drive.drive,username,running,done,starting,selection.url,pack.id,checkRevision]);
  function invalidate(){setReview(null);setAcknowledged(false);}
  async function install() {
    if(!review || !acknowledged)return;
    setStarting(true);setError('');
    try {const result=await postJson<{id:string}>('/suite-manager/api/apps/packs/install-job',{confirmationToken:review.confirmationToken,...(review.plan.needsPassword ? {password} : {})},'Unable to start setup.');setPassword('');setEditing(false);onStarted(result.id);}
    catch(caught){setError(caught instanceof Error ? caught.message : 'Unable to start setup.');}
    finally{setStarting(false);}
  }
  const needsPassword=review ? review.plan.needsPassword : !record || Boolean(missing.length);
  const blocked=busy || starting || !review || !acknowledged || (needsPassword && password.length<8);
  return <div className="suite-app-detail-layer">
    <button aria-label="Close app details" className="suite-app-detail-backdrop" onClick={onClose} tabIndex={-1} type="button" />
    <aside aria-label={`${pack.name} details`} aria-modal="true" className="suite-app-detail" role="dialog">
      <header className="suite-app-detail-hero">
        <div className="suite-app-detail-hero-top"><button aria-label="Close app details" className="suite-app-hero-pill is-round" onClick={onClose} type="button"><Icon name="x" /></button></div>
        <div className="suite-app-detail-hero-bottom">
          <span aria-hidden="true" className="mos-app-icon suite-app-icon suite-app-icon-large"><span>{pack.name.split(/\s+/).map(word=>word[0]).slice(0,2).join('')}</span></span>
          <div className="suite-app-detail-heading"><div className="suite-app-detail-title-row"><h2>{pack.name}</h2></div><p className="suite-app-detail-replaces"><span className="suite-app-category-pill">App pack</span><span className="suite-app-external-pill">External · Unverified</span></p></div>
        </div>
        <div className="suite-app-action-bar">
          {done ? <button className="mos-btn mos-btn-primary" onClick={()=>setEditing(true)} type="button">Edit setup</button> : !running ? <button className="mos-btn mos-btn-primary" disabled={blocked} onClick={()=>void install()} type="button">{starting ? 'Starting…' : busy ? 'Checking setup…' : 'Install and connect'}</button> : <span>Setting up — you can close this view.</span>}
        </div>
      </header>
      <div className="suite-app-detail-scroll">
        <p className="suite-app-detail-description">{pack.summary}</p>
        {error ? <Notice title="Setup needs attention" variant="error"><p>{error}</p><button className="mos-btn mos-btn-secondary" onClick={()=>setCheckRevision(value=>value+1)} type="button">Check setup again</button></Notice> : null}
        {record?.job && (running || record.job.status==='failed') ? <ProgressSteps error={record.job.error?.message || ''} errorTitle="Setup paused" steps={progress(record)} /> : null}
        {done ? <><Notice title="Your apps are ready" variant="success"><p>{record.job?.notice?.message || 'The apps and their connections are ready.'}</p></Notice><div className="suite-editor-actions">{record.applications.filter(app=>record.plan.applications.find(item=>item.id===app.id)?.homepage && app.publicUrl).map(app=><a className="mos-btn mos-btn-primary" href={app.publicUrl!} key={app.id}>Open {app.name}</a>)}</div></> : !running ? <>
          {storage ? <DriveChoice appName={pack.name} backupsKnown={drive.backupsKnown} busy={starting} drive={drive.drive} entries={drive.entries} names={drive.names} onChange={value=>{invalidate();drive.setDrive(value);}} onReload={drive.reload} storage={storage} /> : null}
          <Rows>
            {pack.choices.map(choice=><Row key={choice.id} label={choice.label} layout="stacked" help={choice.options.find(option=>option.value===choices[choice.id])?.description}><RowSelect aria-label={choice.label} disabled={starting} value={choices[choice.id]} onChange={event=>{invalidate();setChoices({...choices,[choice.id]:event.target.value});}}>{choice.options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</RowSelect></Row>)}
            <Row label="App sign-in name" layout="stacked" help="New apps use this name. Existing accounts are kept."><RowInput aria-label="App sign-in name" disabled={starting} value={username} onChange={event=>{invalidate();setUsername(event.target.value);}} autoComplete="username" /></Row>
            {needsPassword ? <Row label="App sign-in password" layout="stacked" help="Used once for the app accounts. MOS keeps no copy. If Jellyfin already exists, use its current administrator password."><RowInput aria-label="App sign-in password" autoComplete="new-password" disabled={starting} type="password" value={password} onChange={event=>setPassword(event.target.value)} state={password.length>=8 ? 'filled' : 'missing'} /></Row> : null}
          </Rows>
          {pack.setupNotice ? <p className="suite-meta">{pack.setupNotice}</p> : null}
          {review ? <>
            <h3>Apps in this setup</h3>
            <Rows>{review.plan.applications.map(app=><Row key={app.id} label={app.name} help={app.catalog==='mos' ? 'MOS core catalog' : 'This community source'}><RowValue>{app.existing ? 'Use existing app' : 'Install'}</RowValue></Row>)}</Rows>
            {review.plan.applications.some(app=>app.settingsChanges?.length) ? <Notice title="Settings will change" variant="info"><ul>{review.plan.applications.flatMap(app=>(app.settingsChanges||[]).map(change=><li key={`${app.id}:${change.key}`}>{app.name}: {change.label} changes from {settingLabel(pack,app.id,change.key,change.before)} to {settingLabel(pack,app.id,change.key,change.after)}.</li>))}</ul><p>Applying setup restarts apps. Existing accounts and files are kept.</p></Notice> : null}
            {review.plan.storage ? <Rows><Row label="Hardlinks" help={review.plan.storage.reason}><RowValue>{review.plan.storage.hardlinks ? 'Verified on this storage' : 'A separate media copy is needed'}</RowValue></Row></Rows> : null}
            {review.plan.storage?.maxFileBytes ? <Notice title="File size limit" variant="warning"><p>This storage cannot hold a single file larger than 4 GB.</p></Notice> : null}
            <h3>Shared file access</h3>
            <ul>{review.plan.connections.filter(connection=>connection.kind==='shared-storage').map(connection=><li key={`${connection.consumer}:${connection.slot}`}>{review.plan.applications.find(app=>app.id===connection.consumer)?.name} can {connection.access==='write' ? 'read and change' : 'read'} {connection.folderLabel || 'the selected files'}.</li>)}</ul>
            <p>The other app connections are applied automatically. Files stay on the selected storage when an app is removed.</p>
            <Notice title="Unverified community apps" variant="warning"><p>MOS has not reviewed this source. Installing builds its Dockerfiles on your server. App administration addresses follow your suite’s network exposure and use app sign-ins.</p></Notice>
            <Checkbox checked={acknowledged} disabled={starting} onChange={event=>setAcknowledged(event.target.checked)}>Install these apps and approve the listed connections and file access.</Checkbox>
            <AdvancedPanel reveal="technical-mode" summary="Package details" facts={review.plan.applications.map(app=>({label:app.name,value:app.packageId}))}><p>{review.plan.source.repository} at {review.plan.source.revision}</p></AdvancedPanel>
          </> : busy ? <p role="status">Checking apps, storage and connections…</p> : null}
        </> : null}
      </div>
    </aside>
  </div>;
}

export function AppPacks({owner,external,url,onChanged,repository,query=''}:{repository:string;query?:string;owner:Owner;external:ExternalResolveResponse|null;url:string;onChanged:()=>void}) {
  const [records,setRecords]=useState<AppPackRecord[]>([]);
  const [available,setAvailable]=useState<AppPackDefinition[]>([]);
  const [selection,setSelection]=useState<Selection|null>(null);
  const [error,setError]=useState('');
  async function load() {
    try {const result=await jsonResponse<{packs:AppPackRecord[];available:AppPackDefinition[]}>(await fetch('/suite-manager/api/apps/packs'),'Unable to load app packs.');setRecords(result.packs);setAvailable(result.available);setError('');}
    catch(caught){setError(caught instanceof Error ? caught.message : 'Unable to load app packs.');}
  }
  const running=records.some(record=>record.job?.status==='running');
  useEffect(()=>{void load();},[]);
  useEffect(()=>{const timer=window.setInterval(()=>{if(!document.hidden)void load();},running ? 3000 : 60000);return()=>window.clearInterval(timer);},[running]);
  const definitions=[...(external?.packs || []).map(pack=>({...pack,source:external!.source,url})),...available].filter((pack,index,all)=>all.findIndex(item=>item.id===pack.id && item.source?.repository===pack.source?.repository)===index);
  async function openRecord(record:AppPackRecord) {
    let definition=definitions.find(pack=>pack.id===record.plan.packId && pack.source?.repository===record.plan.source.repository);
    if(!definition) {
      try {const found=await postJson<ExternalResolveResponse>('/suite-manager/api/apps/sources/resolve',{url:record.plan.url},'Unable to review this pack source.');definition=found.packs?.find(pack=>pack.id===record.plan.packId);}
      catch(caught){setError(caught instanceof Error ? caught.message : 'Unable to review this pack source.');}
    }
    if(definition)setSelection({definition,url:record.plan.url,recordId:record.id});
  }
  const matches=(name:string,summary:string)=>!query || `${name} ${summary}`.toLowerCase().includes(query.trim().toLowerCase());
  const scopedRecords=records.filter(record=>record.plan.source.repository===repository && matches(record.plan.name,record.plan.summary));
  const scopedDefinitions=definitions.filter(pack=>pack.source?.repository===repository && matches(pack.name,pack.summary));
  if(!scopedDefinitions.length && !scopedRecords.length)return null;
  return <>
    {error ? <Notice title="App packs need attention" variant="error"><p>{error}</p></Notice> : null}
    {external?.packErrors?.map((item,index)=><Notice key={index} title="This source has an invalid pack" variant="warning"><p>{item.message}</p></Notice>)}
      {scopedRecords.map(record=><PackCard name={record.plan.name} summary={record.plan.summary} status={statusLabel(record)} open={selection?.recordId===record.id} key={record.id} onOpen={()=>void openRecord(record)} />)}
      {scopedDefinitions.filter(pack=>!scopedRecords.some(record=>record.plan.packId===pack.id)).map(pack=><PackCard name={pack.name} summary={pack.summary} status={`${pack.applications.length} connected apps`} open={selection?.definition.id===pack.id} key={pack.id} onOpen={()=>setSelection({definition:pack,url:pack.url!})} />)}
    {selection ? createPortal(<PackSetup key={`${selection.url}:${selection.definition.id}`} selection={selection} owner={owner} record={records.find(record=>record.id===selection.recordId) || null} onClose={()=>setSelection(null)} onStarted={id=>{setSelection({...selection,recordId:id});void load();onChanged();}} />,document.body) : null}
  </>;
}

function PackCard({name,summary,status,onOpen,open}:{name:string;summary:string;status:string;onOpen:()=>void;open:boolean}) {
  return <PanelItem flush><DisclosureRow
    aside={<span className="mos-meta">{status}</span>}
    lead={<span aria-hidden="true" className="mos-app-icon mos-app-icon-small"><span>{name.split(/\s+/).map(word=>word[0]).slice(0,2).join('')}</span></span>}
    expanded={open}
    onToggle={onOpen}
  ><strong>{name}</strong><span className="mos-meta">App pack &middot; {summary}</span></DisclosureRow></PanelItem>;
}
