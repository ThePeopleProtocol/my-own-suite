const fs = require('node:fs');
const path = require('node:path');
const {CodedError} = require('../../../../shared/coded-error.cjs');
const {validatePlatformCompatibility} = require('./package-contracts.cjs');

const ID = /^[a-z][a-z0-9-]{0,62}$/u;
const FIELD = /^[a-z][A-Za-z0-9]{0,62}$/u;
const record = value => value && typeof value === 'object' && !Array.isArray(value);
function invalid(message) { throw new CodedError('APP_PACK_INVALID', message, {statusCode:422}); }
function text(value, maximum = 512) { return typeof value === 'string' && value.length > 0 && value.length <= maximum; }

function validatePack(definition, packages, platformVersion, corePackageFor = () => null) {
  if (!record(definition) || !ID.test(definition.id) || !text(definition.name, 120) || !text(definition.summary)) invalid('A pack needs an id, name and summary.');
  const compatibility = validatePlatformCompatibility(definition, platformVersion);
  if (compatibility.length) invalid(compatibility.join(' '));
  if (!Array.isArray(definition.applications) || !definition.applications.length || definition.applications.length > 16) invalid('A pack must name between one and sixteen apps.');
  const choices = definition.choices || [];
  if (!Array.isArray(choices) || choices.length > 16) invalid('The pack has too many setup choices.');
  const choiceIds = new Set();
  for (const choice of choices) {
    if (!record(choice) || !FIELD.test(choice.id) || choiceIds.has(choice.id) || !text(choice.label,120) || !Array.isArray(choice.options) || !choice.options.length || choice.options.length > 16) invalid('A pack choice is not valid.');
    choiceIds.add(choice.id);
    const values = new Set();
    for (const option of choice.options) {
      if (!record(option) || !ID.test(option.value) || values.has(option.value) || !text(option.label,120) || (option.description !== undefined && !text(option.description))) invalid('A pack choice option is not valid.');
      values.add(option.value);
    }
    if (!values.has(choice.default)) invalid('A pack choice needs a valid default.');
  }
  const roles = new Map(), usedPackages = new Set();
  const applications = definition.applications.map(application => {
    if (!record(application) || !ID.test(application.id) || roles.has(application.id) || !ID.test(application.package) || usedPackages.has(application.package) || !['source','mos'].includes(application.catalog || 'source')) invalid('A pack names an invalid or repeated app.');
    const candidate = application.catalog === 'mos' ? corePackageFor(application.package) : packages.find(item => item.packageId === application.package);
    if (!candidate || candidate.errors?.length || !candidate.manifest) invalid('A pack requires an unavailable or invalid app package.');
    const when = application.when;
    if (when && (!record(when) || !choices.some(choice => choice.id === when.choice && choice.options.some(option => option.value === when.equals)))) invalid('A conditional app references an unknown choice.');
    if (application.storage && !candidate.manifest.storage?.folders?.length) invalid('A pack storage selection requires a declared app folder.');
    const config = application.config || {};
    if (!record(config)) invalid('A pack app configuration must be an object.');
    for (const [key,value] of Object.entries(config)) {
      const field = candidate.manifest.setup?.fields?.find(item => item.id === key);
      if (!field || field.secret || field.generated || !(typeof value === 'string' || (record(value) && choiceIds.has(value.choice)))) invalid('A pack may only configure declared non-secret setup fields.');
    }
    const result = {...application, config, packageId:candidate.namespacedPackageId, packageDigest:candidate.packageDigest, name:candidate.manifest.name, permissions:candidate.permissions, needsAccount:Boolean(candidate.manifest.account),storageSpec:candidate.manifest.storage || null};
    roles.set(application.id, {application:result, manifest:candidate.manifest});
    usedPackages.add(application.package);
    return result;
  });
  for (const app of applications) if (app.accountWith && (!roles.has(app.accountWith) || app.accountWith === app.id || !roles.get(app.accountWith).manifest.account)) invalid('A shared sign-in references an unknown account provider.');
  for(const [index,app]of applications.entries()) if(app.accountWith && applications.findIndex(item=>item.id===app.accountWith)>=index) invalid('An account provider must appear before the app that uses its sign-in.');
  const connections = definition.connections || [];
  if (!Array.isArray(connections) || connections.length > 64) invalid('The pack has too many connections.');
  const connectedSlots = new Set();
  for (const connection of connections) {
    const provider = roles.get(connection.provider), consumer = roles.get(connection.consumer);
    const capability = provider?.manifest.exports?.[connection.capability], slot = consumer?.manifest.integrations?.[connection.slot];
    const key = `${connection.consumer}:${connection.slot}`;
    if (!provider || !consumer || provider === consumer || !capability || !slot || connectedSlots.has(key) || !slot.accepts?.some(item => item.type === capability.type && item.interfaceVersion === capability.interfaceVersion && (!item.protocol || item.protocol === capability.protocol))) invalid('The pack contains an incompatible or repeated connection.');
    connectedSlots.add(key);
  }
  return {id:definition.id,name:definition.name,summary:definition.summary,minimumMosVersion:definition.minimumMosVersion,choices,applications,connections:connections.map(item=>{
    const slot=roles.get(item.consumer).manifest.integrations[item.slot], capability=roles.get(item.provider).manifest.exports[item.capability];
    return {provider:item.provider,consumer:item.consumer,capability:item.capability,slot:item.slot,kind:slot.apply?.kind,access:slot.apply?.access || null,folderLabel:capability.title || capability.folder || null};
  }),setupNotice:text(definition.setupNotice) ? definition.setupNotice : null,readyNotice:text(definition.readyNotice) ? definition.readyNotice : null};
}

function readPackCatalog(directory, packages, platformVersion, corePackageFor = () => null) {
  const file = path.join(directory,'packs.json');
  if (!fs.existsSync(file)) return {packs:[],packErrors:[]};
  try {
    if (fs.statSync(file).size > 128*1024) invalid('The pack catalog is too large.');
    const catalog = JSON.parse(fs.readFileSync(file,'utf8'));
    if (catalog.packVersion !== 1 || !Array.isArray(catalog.packs) || catalog.packs.length > 16) invalid('The pack catalog version or shape is not supported.');
    const packs = [], packErrors = [], ids = new Set();
    for (const definition of catalog.packs) {
      try {
        if (ids.has(definition.id)) invalid('The pack catalog repeats an id.');
        ids.add(definition.id);
        packs.push(validatePack(definition,packages,platformVersion,corePackageFor));
      } catch(error) { packErrors.push({id:definition?.id || null, message:error.code === 'APP_PACK_INVALID' ? error.message : 'A pack definition could not be read.'}); }
    }
    return {packs,packErrors};
  } catch(error) { return {packs:[],packErrors:[{id:null,message:error.code === 'APP_PACK_INVALID' ? error.message : 'The pack catalog is not valid JSON.'}]}; }
}

function selectPackApplications(pack, selected = {}) {
  if (!record(selected) || Object.keys(selected).some(id => !pack.choices.some(choice => choice.id === id))) invalid('An unknown pack setup choice was supplied.');
  const choices = Object.fromEntries(pack.choices.map(choice => [choice.id,selected[choice.id] || choice.default]));
  for (const choice of pack.choices) if (!choice.options.some(option => option.value === choices[choice.id])) invalid('A pack setup choice is not offered by this source.');
  const applications = pack.applications.filter(app => !app.when || choices[app.when.choice] === app.when.equals).map(app => ({...app,config:Object.fromEntries(Object.entries(app.config).map(([key,value]) => [key,record(value) ? choices[value.choice] : value]))}));
  const active = new Set(applications.map(app => app.id));
  for(const app of applications) if(app.accountWith && !active.has(app.accountWith)) invalid('A selected app requires an account provider missing from this choice.');
  return {choices,applications,connections:pack.connections.filter(connection => active.has(connection.provider) && active.has(connection.consumer))};
}

module.exports = {readPackCatalog,selectPackApplications,validatePack};
