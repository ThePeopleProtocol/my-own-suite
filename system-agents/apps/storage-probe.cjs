const fs = require('node:fs');
const path = require('node:path');
const {pinDirectory} = require('./shared-storage.cjs');
const {StorageError} = require('./storage.cjs');

async function probeStorage(storage, driveId) {
  const {drive,readOnly,target} = await storage.attach(driveId);
  if(readOnly) return {writable:false,hardlinks:null,sameFilesystemRename:null,fileSystem:drive.fileSystem || null,reason:'This storage is read-only.'};
  const pinned=pinDirectory(target);
  let temporary;
  try {
    temporary=fs.mkdtempSync(path.posix.join(pinned.source,'.mos-storage-probe-'));
    const source=path.posix.join(temporary,'source'), linked=path.posix.join(temporary,'linked'), renamed=path.posix.join(temporary,'renamed');
    const fd=fs.openSync(source,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
    let original;
    try {fs.writeSync(fd,'MOS storage capability probe\n');original=fs.fstatSync(fd);} finally {fs.closeSync(fd);}
    let hardlinks=false;
    try {fs.linkSync(source,linked);const found=fs.lstatSync(linked);hardlinks=found.ino===original.ino && found.dev===original.dev && found.nlink===2;} catch(error) {
      if(!['EPERM','EACCES','EOPNOTSUPP','ENOTSUP','ENOSYS','EXDEV'].includes(error.code)) throw error;
    }
    fs.renameSync(source,renamed);
    const moved=fs.lstatSync(renamed);
    const capacity=fs.statfsSync(temporary);
    return {writable:true,hardlinks,sameFilesystemRename:moved.ino===original.ino && moved.dev===original.dev,fileSystem:drive.fileSystem || null,availableBytes:capacity.bavail*capacity.bsize,maxFileBytes:drive.fileSystem==='vfat' ? 4294967295 : null,reason:hardlinks ? null : 'Imports need a separate copy on this storage, which uses additional space.'};
  } catch(error) {
    throw new StorageError(error.code==='ENOSPC' ? 'This storage has no room to prepare files. Free some space and try again.' : 'MOS could not verify writing and moving files on this storage. Check the drive and try again.');
  } finally {
    try {
      if(temporary) {
        for(const name of ['source','linked','renamed']) {try {fs.unlinkSync(path.posix.join(temporary,name));} catch(error) {if(error.code!=='ENOENT') throw error;}}
        fs.rmdirSync(temporary);
      }
    } finally {pinned.close();}
  }
}
module.exports={probeStorage};
