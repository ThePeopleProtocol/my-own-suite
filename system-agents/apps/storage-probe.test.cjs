const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {probeStorage}=require('./storage-probe.cjs');

test('storage suitability is measured on the selected filesystem and leaves existing files untouched',{skip:process.platform!=='linux'},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mos-probe-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'keep.txt'),'owner data');
  const storage={attach:async id=>{assert.equal(id,'FIXTURE-DRIVE');return {target:root,readOnly:false,drive:{fileSystem:'ext4'}};}};
  const result=await probeStorage(storage,'FIXTURE-DRIVE');
  assert.equal(result.hardlinks,true);
  assert.equal(result.sameFilesystemRename,true);
  assert(result.availableBytes>0);
  assert.deepEqual(fs.readdirSync(root),['keep.txt']);
  assert.equal(fs.readFileSync(path.join(root,'keep.txt'),'utf8'),'owner data');
});

test('read-only storage is reported without a write attempt',async()=>{
  const result=await probeStorage({attach:async()=>({target:'/does-not-exist',readOnly:true,drive:{fileSystem:'ntfs'}})},'FIXTURE');
  assert.equal(result.writable,false);
  assert.equal(result.hardlinks,null);
});
