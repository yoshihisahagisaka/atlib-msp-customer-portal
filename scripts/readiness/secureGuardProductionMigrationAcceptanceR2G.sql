BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '5000ms';
SET LOCAL lock_timeout = '1000ms';

SELECT json_build_object('section','identity','rows',json_agg(x)) FROM (
  SELECT current_database() database,current_user role,current_setting('server_version') version,
    EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) tls
) x;

SELECT json_build_object('section','ledger','rows',COALESCE(json_agg(x ORDER BY filename),'[]'::json)) FROM (
  SELECT filename,sha256 FROM secure_guard_schema_migrations
) x;

SELECT json_build_object('section','tables','rows',json_agg(x ORDER BY name)) FROM (
  SELECT 'portal_users' name,count(*)::int count FROM portal_users UNION ALL
  SELECT 'customer_organizations',count(*)::int FROM customer_organizations UNION ALL
  SELECT 'customer_memberships',count(*)::int FROM customer_memberships UNION ALL
  SELECT 'msp_role_grants',count(*)::int FROM msp_role_grants UNION ALL
  SELECT 'dnsfilter_organization_mappings',count(*)::int FROM dnsfilter_organization_mappings UNION ALL
  SELECT 'secure_guard_receipts',count(*)::int FROM secure_guard_receipts UNION ALL
  SELECT 'secure_guard_audit_events',count(*)::int FROM secure_guard_audit_events UNION ALL
  SELECT 'secure_guard_overage_alerts',count(*)::int FROM secure_guard_overage_alerts UNION ALL
  SELECT 'secure_guard_agent_uninstall_claims',count(*)::int FROM secure_guard_agent_uninstall_claims UNION ALL
  SELECT 'secure_guard_mfa_settings',count(*)::int FROM secure_guard_mfa_settings UNION ALL
  SELECT 'secure_guard_mfa_challenges',count(*)::int FROM secure_guard_mfa_challenges UNION ALL
  SELECT 'secure_guard_mfa_recovery_codes',count(*)::int FROM secure_guard_mfa_recovery_codes
) x;

SELECT json_build_object('section','objects','rows',json_agg(x ORDER BY kind,name)) FROM (
  SELECT c.relname name,c.relkind kind,pg_get_userbyid(c.relowner) owner
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN('r','S','i')
) x;

SELECT json_build_object('section','structure','rows',json_agg(x)) FROM (
  SELECT count(*) FILTER(WHERE c.contype='p')::int primary_keys,
    count(*) FILTER(WHERE c.contype='f')::int foreign_keys,
    count(*) FILTER(WHERE c.contype='u')::int unique_constraints,
    count(*) FILTER(WHERE c.contype='c')::int check_constraints,
    (SELECT count(*)::int FROM pg_class i JOIN pg_namespace n ON n.oid=i.relnamespace WHERE n.nspname='public' AND i.relkind='i') indexes
  FROM pg_constraint c WHERE c.connamespace='public'::regnamespace
) x;

SELECT json_build_object('section','roles','rows',json_agg(x ORDER BY rolname)) FROM (
  SELECT rolname,rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls,rolconnlimit
  FROM pg_roles WHERE rolname=ANY(ARRAY['secure_guard_runtime_prod','secure_guard_overage_prod','secure_guard_migration_prod'])
) x;

SELECT json_build_object('section','boundary','rows',json_agg(x)) FROM (
  SELECT
    (SELECT count(*)::int FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member
      WHERE r.rolname LIKE 'secure_guard_%' OR u.rolname LIKE 'secure_guard_%') memberships,
    (SELECT count(*)::int FROM pg_database d,LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a
      WHERE d.datname=current_database() AND a.grantee=0) public_db_acl,
    (SELECT count(*)::int FROM pg_namespace n,LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a
      WHERE n.nspname='public' AND a.grantee=0) public_schema_acl
) x;

SELECT json_build_object('section','dbschema','rows',json_agg(x ORDER BY role_name,kind,privilege)) FROM (
  SELECT role_name,'database' kind,privilege,has_database_privilege(role_name,current_database(),privilege) allowed
  FROM unnest(ARRAY['secure_guard_runtime_prod','secure_guard_overage_prod','secure_guard_migration_prod']) role_name
  CROSS JOIN unnest(ARRAY['CONNECT','CREATE']) privilege
  UNION ALL
  SELECT role_name,'schema',privilege,has_schema_privilege(role_name,'public',privilege)
  FROM unnest(ARRAY['secure_guard_runtime_prod','secure_guard_overage_prod','secure_guard_migration_prod']) role_name
  CROSS JOIN unnest(ARRAY['USAGE','CREATE']) privilege
) x;

SELECT json_build_object('section','separation','rows',json_agg(x ORDER BY role_name,database_name)) FROM (
  SELECT role_name,database_name,has_database_privilege(role_name,database_name,'CONNECT') allowed FROM (
    SELECT sg role_name,db database_name FROM unnest(ARRAY['secure_guard_runtime_prod','secure_guard_overage_prod','secure_guard_migration_prod']) sg
      CROSS JOIN unnest(ARRAY['secumie_insight','secumie_general']) db
    UNION ALL SELECT insight,current_database() FROM unnest(ARRAY[
      'secumie_otp_prod','secumie_pira_prod','secumie_admin_prod','secumie_migration_prod','secumie_maintenance_prod',
      'secumie_general_migration_prod','secumie_general_staff_prod','secumie_general_writer_prod']) insight
  ) q
) x;

SELECT json_build_object('section','runtime','rows',json_agg(x ORDER BY object,privilege)) FROM (
  WITH t AS(SELECT unnest(ARRAY['portal_users','customer_organizations','customer_memberships','msp_role_grants',
    'dnsfilter_organization_mappings','secure_guard_receipts','secure_guard_audit_events','secure_guard_overage_alerts',
    'secure_guard_agent_uninstall_claims','secure_guard_mfa_settings','secure_guard_mfa_challenges','secure_guard_mfa_recovery_codes']) name),
  p AS(SELECT unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) privilege)
  SELECT name object,privilege,has_table_privilege('secure_guard_runtime_prod',name,privilege) allowed FROM t CROSS JOIN p
  UNION ALL SELECT 'secure_guard_schema_migrations','SELECT',has_table_privilege('secure_guard_runtime_prod','secure_guard_schema_migrations','SELECT')
  UNION ALL SELECT 'secure_guard_overage_alerts_id_seq','USAGE',has_sequence_privilege('secure_guard_runtime_prod','secure_guard_overage_alerts_id_seq','USAGE')
  UNION ALL SELECT 'secure_guard_overage_alerts_id_seq','SELECT',has_sequence_privilege('secure_guard_runtime_prod','secure_guard_overage_alerts_id_seq','SELECT')
) x;

SELECT json_build_object('section','overage','rows',json_agg(x ORDER BY object,privilege)) FROM (
  SELECT object,privilege,CASE WHEN object LIKE '%_seq' THEN has_sequence_privilege('secure_guard_overage_prod',object,privilege)
    ELSE has_table_privilege('secure_guard_overage_prod',object,privilege) END allowed FROM(VALUES
    ('customer_organizations','SELECT'),('customer_organizations','UPDATE'),('dnsfilter_organization_mappings','SELECT'),
    ('dnsfilter_organization_mappings','UPDATE'),('secure_guard_overage_alerts','SELECT'),('secure_guard_overage_alerts','INSERT'),
    ('secure_guard_overage_alerts','UPDATE'),('secure_guard_overage_alerts','DELETE'),('secure_guard_overage_alerts_id_seq','USAGE'),
    ('secure_guard_overage_alerts_id_seq','SELECT'),('portal_users','SELECT'),('secure_guard_audit_events','SELECT'),
    ('secure_guard_mfa_settings','SELECT'),('secure_guard_mfa_challenges','SELECT'),('secure_guard_mfa_recovery_codes','SELECT'),
    ('secure_guard_schema_migrations','SELECT')) facts(object,privilege)
) x;

SELECT json_build_object('section','grant_options','rows',json_agg(x ORDER BY role_name,kind,object_name,privilege)) FROM (
  SELECT role_name,kind,object_name,privilege,allowed FROM (
    SELECT r role_name,'database' kind,current_database() object_name,p privilege,
      has_database_privilege(r,current_database(),p||' WITH GRANT OPTION') allowed
      FROM unnest(ARRAY['secure_guard_runtime_prod','secure_guard_overage_prod','secure_guard_migration_prod']) r
      CROSS JOIN unnest(ARRAY['CONNECT','CREATE','TEMPORARY']) p
    UNION ALL SELECT r,'schema','public',p,has_schema_privilege(r,'public',p||' WITH GRANT OPTION')
      FROM unnest(ARRAY['secure_guard_runtime_prod','secure_guard_overage_prod','secure_guard_migration_prod']) r
      CROSS JOIN unnest(ARRAY['USAGE','CREATE']) p
    UNION ALL SELECT r,'table',t,p,has_table_privilege(r,t,p||' WITH GRANT OPTION')
      FROM unnest(ARRAY['secure_guard_runtime_prod','secure_guard_overage_prod','secure_guard_migration_prod']) r
      CROSS JOIN unnest(ARRAY['portal_users','customer_organizations','customer_memberships','msp_role_grants',
        'dnsfilter_organization_mappings','secure_guard_receipts','secure_guard_audit_events','secure_guard_overage_alerts',
        'secure_guard_agent_uninstall_claims','secure_guard_mfa_settings','secure_guard_mfa_challenges','secure_guard_mfa_recovery_codes']) t
      CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
  ) facts
) x;

COMMIT;
