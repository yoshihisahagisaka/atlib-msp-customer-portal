'use strict';
const fs=require('fs');
const [rawPath,manifestPath]=process.argv.slice(2);
if(!rawPath||!manifestPath) throw new Error('R2G_VALIDATOR_ARGUMENT_STOP');
const raw=fs.readFileSync(rawPath,'utf8');
const need=['identity','ledger','tables','objects','structure','roles','boundary','dbschema','separation','runtime','overage','grant_options'];
const lines=raw.split(/\r?\n/).filter((x,i,a)=>x!==''||i<a.length-1);
if(lines[0]!=='BEGIN'||lines[1]!=='SET'||lines[2]!=='SET'||lines.at(-1)!=='COMMIT') throw new Error('R2G_TRANSACTION_MARKER_STOP');
const chunks=[];
for(const line of lines.slice(3,-1)){
  if(line.startsWith('{"section"')) chunks.push(line);
  else if(chunks.length) chunks[chunks.length-1]+=`\n${line}`;
  else throw new Error('R2G_SECTION_FRAMING_STOP');
}
let rows;
try{rows=chunks.map(x=>JSON.parse(x));}catch{throw new Error('R2G_SECTION_JSON_STOP');}
if(rows.length!==need.length||rows.some((x,i)=>x.section!==need[i]||!Array.isArray(x.rows))) throw new Error('R2G_SECTION_STOP');
const sections=new Map(rows.map(x=>[x.section,x.rows]));
if(sections.size!==need.length) throw new Error('R2G_SECTION_STOP');
const identity=sections.get('identity');
if(identity.length!==1||identity[0].database!=='secure_guard'||identity[0].role!=='secure_guard_migration_prod'||!identity[0].version.startsWith('16.')||identity[0].tls!==true) throw new Error('R2G_IDENTITY_TLS_STOP');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')).migrations.map(({filename,sha256})=>({filename,sha256}));
if(JSON.stringify(sections.get('ledger'))!==JSON.stringify(manifest)) throw new Error('R2G_LEDGER_STOP');
const names=['customer_memberships','customer_organizations','dnsfilter_organization_mappings','msp_role_grants','portal_users','secure_guard_agent_uninstall_claims','secure_guard_audit_events','secure_guard_mfa_challenges','secure_guard_mfa_recovery_codes','secure_guard_mfa_settings','secure_guard_overage_alerts','secure_guard_receipts'].sort();
const tables=sections.get('tables');
if(JSON.stringify(tables.map(x=>x.name).sort())!==JSON.stringify(names)||tables.some(x=>x.count!==0)) throw new Error('R2G_TABLES_STOP');
const objects=sections.get('objects');
if(objects.filter(x=>x.kind==='r').length!==13||objects.some(x=>x.owner!=='secure_guard_migration_prod')) throw new Error('R2G_OWNER_STOP');
const structure=sections.get('structure')[0];
if(!structure||structure.primary_keys<13||structure.foreign_keys<1||structure.indexes<13) throw new Error('R2G_STRUCTURE_STOP');
const expectedLimits={secure_guard_migration_prod:1,secure_guard_overage_prod:2,secure_guard_runtime_prod:2};
const roles=sections.get('roles');
if(roles.length!==3||roles.some(r=>!r.rolcanlogin||r.rolsuper||r.rolcreatedb||r.rolcreaterole||r.rolinherit||r.rolreplication||r.rolbypassrls||r.rolconnlimit!==expectedLimits[r.rolname])) throw new Error('R2G_ROLE_STOP');
const boundary=sections.get('boundary')[0];
if(!boundary||boundary.memberships!==0||boundary.public_db_acl!==0||boundary.public_schema_acl!==0) throw new Error('R2G_BOUNDARY_STOP');
const dbschema=sections.get('dbschema');
if(dbschema.length!==12||dbschema.some(x=>x.allowed!==(x.privilege==='CONNECT'||x.privilege==='USAGE'||(x.role_name==='secure_guard_migration_prod'&&x.privilege==='CREATE')))) throw new Error('R2G_DB_SCHEMA_STOP');
if(sections.get('separation').length!==14||sections.get('separation').some(x=>x.allowed)) throw new Error('R2G_SEPARATION_STOP');
const runtime=sections.get('runtime');
if(runtime.length!==51||runtime.some(x=>x.object==='secure_guard_schema_migrations'?x.allowed:!x.allowed)) throw new Error('R2G_RUNTIME_STOP');
const positives=new Set(['customer_organizations:SELECT','dnsfilter_organization_mappings:SELECT','secure_guard_overage_alerts:SELECT','secure_guard_overage_alerts:INSERT','secure_guard_overage_alerts:UPDATE','secure_guard_overage_alerts_id_seq:USAGE','secure_guard_overage_alerts_id_seq:SELECT']);
const overage=sections.get('overage');
if(overage.length!==16||overage.some(x=>x.allowed!==positives.has(`${x.object}:${x.privilege}`))) throw new Error('R2G_OVERAGE_STOP');
const grantRoles=['secure_guard_runtime_prod','secure_guard_overage_prod','secure_guard_migration_prod'];
const tableNames=['portal_users','customer_organizations','customer_memberships','msp_role_grants','dnsfilter_organization_mappings','secure_guard_receipts','secure_guard_audit_events','secure_guard_overage_alerts','secure_guard_agent_uninstall_claims','secure_guard_mfa_settings','secure_guard_mfa_challenges','secure_guard_mfa_recovery_codes'];
const expectedGrants=new Map();
for(const role of grantRoles){
  for(const privilege of ['CONNECT','CREATE','TEMPORARY']) expectedGrants.set(`${role}|database|secure_guard|${privilege}`,false);
  for(const privilege of ['USAGE','CREATE']) expectedGrants.set(`${role}|schema|public|${privilege}`,false);
  for(const object of tableNames) for(const privilege of ['SELECT','INSERT','UPDATE','DELETE']) expectedGrants.set(`${role}|table|${object}|${privilege}`,role==='secure_guard_migration_prod');
}
const grants=sections.get('grant_options');
if(grants.length!==expectedGrants.size) throw new Error('R2G_GRANT_OPTION_STOP');
const actualGrantKeys=new Set();
for(const grant of grants){
  const key=`${grant.role_name}|${grant.kind}|${grant.object_name}|${grant.privilege}`;
  if(actualGrantKeys.has(key)||!expectedGrants.has(key)||grant.allowed!==expectedGrants.get(key)) throw new Error('R2G_GRANT_OPTION_STOP');
  actualGrantKeys.add(key);
}
if(actualGrantKeys.size!==expectedGrants.size) throw new Error('R2G_GRANT_OPTION_STOP');
process.stdout.write('R2G_ACCEPTANCE_VALIDATED\n');
