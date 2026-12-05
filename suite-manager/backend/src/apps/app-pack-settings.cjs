const {CodedError}=require('../../../../shared/coded-error.cjs');

function reviewPackSettings(manifest,config,stored){
  const changes=[];
  for(const [key,value]of Object.entries(config)){
    const field=manifest.setup?.fields?.find(item=>item.id===key);
    if(!field)throw new CodedError('APP_PACK_APP_UPDATE_REQUIRED',`Update ${manifest.name} before using this pack's settings.`,{statusCode:409});
    if(field.secret||field.generated||field.type==='password')throw new CodedError('APP_PACK_SETTING_REFUSED','A pack cannot change generated or secret settings.',{statusCode:409});
    if(key===manifest.account?.username?.field)continue;
    if(typeof value!=='string'||value.length>1024||(field.required&&!value)||(field.type==='boolean'&&!['true','false'].includes(value)))throw new CodedError('APP_PACK_SETTING_REFUSED','A pack setting has an invalid value.',{statusCode:422});
    if(value.includes('${')||value.startsWith('__secret_ref__:'))throw new CodedError('APP_PACK_SETTING_REFUSED','Pack settings must use literal non-secret values.',{statusCode:422});
    const held=stored.find(row=>row.key===key);
    if(held?.secretRef)throw new CodedError('APP_PACK_SETTING_REFUSED','A stored secret cannot become a pack setting.',{statusCode:409});
    const before=held?.value==null ? null : String(held.value);
    if(before!==value)changes.push({key,label:field.label||key,before,after:value});
  }
  return changes;
}
module.exports={reviewPackSettings};
