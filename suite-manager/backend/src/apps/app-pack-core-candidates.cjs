const path=require('node:path');
const {readAppPackageManifest}=require('./package-manifest.cjs');
const {digestAppPackage,validatePlatformCompatibility}=require('./package-contracts.cjs');

function createCorePackResolver({appsDir,officialPackageIds,platformVersion}) {
  return id=>{
    if(!officialPackageIds.includes(id))return null;
    const packageDir=path.join(appsDir,id);
    const {manifest}=readAppPackageManifest(packageDir);
    return {manifest,packageDir,packageId:id,namespacedPackageId:id,packageDigest:digestAppPackage(packageDir),permissions:[],errors:validatePlatformCompatibility(manifest,platformVersion)};
  };
}
module.exports={createCorePackResolver};
