'use strict';
const fs=require('fs');
const crypto=require('crypto');
const manifest=JSON.parse(fs.readFileSync('scripts/readiness/secure-guard-migration-acceptance-r2g-assets.json','utf8'));
if(manifest.schemaVersion!==1||manifest.baseCommit!=='18cd772d597321c6184814b50d5b979469c430c1'||manifest.assets.length!==5) throw new Error('R2G_ASSET_MANIFEST_STOP');
for(const asset of manifest.assets){
  const actual=crypto.createHash('sha256').update(fs.readFileSync(asset.path)).digest('hex');
  if(actual!==asset.sha256) throw new Error(`R2G_ASSET_SHA_STOP:${asset.path}`);
}
process.stdout.write('R2G_ASSETS_VERIFIED\n');
