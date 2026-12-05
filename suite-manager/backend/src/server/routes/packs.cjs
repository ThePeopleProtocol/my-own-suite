const {jsonResponse} = require('../responses.cjs');

function packRoutes({appPacks}) {
  return [
    {method:'GET',path:'/apps/packs',signIn:'Sign in to manage app packs.',handler:async({response})=>{
      const containersDown=await appPacks.appPackages.containersDown();
      jsonResponse(response,200,{packs:appPacks.list({containersDown}),available:appPacks.externalSources.catalogPacks?.() || []});
    }},
    {method:'POST',path:'/apps/packs/prepare',signIn:'Sign in to review an app pack.',bodyLimit:16*1024,handler:async({body,response})=>{
      const input=await body();
      jsonResponse(response,200,await appPacks.prepare({url:input.url,packId:input.packId,choices:input.choices,drive:input.drive,username:input.username}));
    }},
    {method:'POST',path:'/apps/packs/install-job',signIn:'Sign in to install an app pack.',bodyLimit:8*1024,handler:async({body,response})=>{
      const input=await body();
      jsonResponse(response,202,appPacks.beginConfirmed({confirmationToken:input.confirmationToken,password:input.password}));
    }},
  ];
}
module.exports={packRoutes};
