BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $acceptance$
DECLARE
  d pg_database%ROWTYPE;
  s pg_namespace%ROWTYPE;
  sg text[] := ARRAY['secure_guard_runtime_prod','secure_guard_overage_prod','secure_guard_migration_prod'];
  secu text[] := ARRAY['secumie_otp_prod','secumie_pira_prod','secumie_admin_prod','secumie_migration_prod','secumie_maintenance_prod','secumie_general_migration_prod','secumie_general_staff_prod','secumie_general_writer_prod'];
BEGIN
  IF current_database() <> 'secure_guard' OR current_user <> 'postgres'
     OR current_setting('server_version_num')::int / 10000 <> 16 THEN
    RAISE EXCEPTION 'SG_ACCEPTANCE_TARGET_STOP';
  END IF;
  SELECT * INTO STRICT d FROM pg_database WHERE datname = 'secure_guard';
  IF NOT d.datallowconn OR d.datistemplate OR pg_get_userbyid(d.datdba) <> 'postgres'
     OR pg_encoding_to_char(d.encoding) <> 'UTF8' OR d.datcollate <> 'en_US.UTF8'
     OR d.datctype <> 'en_US.UTF8'
     OR EXISTS (SELECT 1 FROM pg_stat_activity WHERE datid = d.oid AND pid <> pg_backend_pid()) THEN
    RAISE EXCEPTION 'SG_ACCEPTANCE_DATABASE_STATE_STOP';
  END IF;
  IF (SELECT count(*) FROM pg_roles WHERE rolname::text = ANY(secu)) <> 8
     OR (SELECT count(*) FROM pg_database WHERE datname IN ('secumie_insight','secumie_general')) <> 2
     OR (SELECT count(*) FROM pg_roles WHERE left(rolname,8) = 'secumie_') <> 8
     OR (SELECT count(*) FROM pg_roles WHERE left(rolname,13) = 'secure_guard_') <> 3
     OR EXISTS (
       SELECT 1 FROM (VALUES ('secure_guard_runtime_prod',2),('secure_guard_overage_prod',2),('secure_guard_migration_prod',1)) e(n,lim)
       LEFT JOIN pg_roles r ON r.rolname::text = e.n
       WHERE r.oid IS NULL OR r.rolconnlimit <> e.lim OR NOT r.rolcanlogin
          OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls
     ) OR EXISTS (
       SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member OR r.oid = m.roleid
       WHERE r.rolname::text = ANY(sg)
     ) THEN
    RAISE EXCEPTION 'SG_ACCEPTANCE_ROLE_STOP';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname::text = ANY(secu) AND
     (NOT r.rolcanlogin OR r.rolconnlimit < 0 OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls))
     OR (SELECT sum(rolconnlimit) FROM pg_roles WHERE rolname::text = ANY(secu)) <> 99
     OR current_setting('max_connections')::int - GREATEST(80,
         current_setting('superuser_reserved_connections')::int + current_setting('reserved_connections')::int + 5,
         (SELECT count(*)::int FROM pg_stat_activity) + 5) < 104 THEN
    RAISE EXCEPTION 'SG_ACCEPTANCE_CAPACITY_STOP';
  END IF;
  IF (SELECT count(*) FROM aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a WHERE a.grantee <> d.datdba) <> 4
     OR EXISTS (
       SELECT 1 FROM aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a
       LEFT JOIN pg_roles r ON r.oid = a.grantee
       WHERE a.grantee <> d.datdba AND (a.grantee = 0 OR r.oid IS NULL OR NOT (r.rolname::text = ANY(sg))
         OR a.is_grantable OR a.grantor <> d.datdba
         OR NOT (a.privilege_type = 'CONNECT' OR (r.rolname = 'secure_guard_migration_prod' AND a.privilege_type = 'CREATE')))
     ) OR EXISTS (
       SELECT 1 FROM pg_roles r WHERE r.rolname::text = ANY(sg) AND (
         NOT has_database_privilege(r.oid,d.oid,'CONNECT') OR has_database_privilege(r.oid,d.oid,'TEMPORARY')
         OR has_database_privilege(r.oid,d.oid,'CREATE') <> (r.rolname = 'secure_guard_migration_prod')
         OR has_database_privilege(r.oid,d.oid,'CONNECT WITH GRANT OPTION')
         OR has_database_privilege(r.oid,d.oid,'CREATE WITH GRANT OPTION')
         OR has_database_privilege(r.oid,'secumie_insight','CONNECT') OR has_database_privilege(r.oid,'secumie_general','CONNECT'))
     ) OR EXISTS (
       SELECT 1 FROM pg_roles r WHERE r.rolname::text = ANY(secu) AND (
         has_database_privilege(r.oid,d.oid,'CONNECT')
         OR has_database_privilege(r.oid,'secumie_insight','CONNECT') <> (r.rolname::text = ANY(secu[1:5]))
         OR has_database_privilege(r.oid,'secumie_general','CONNECT') <> (r.rolname::text = ANY(secu[6:8])))
     ) THEN
    RAISE EXCEPTION 'SG_ACCEPTANCE_DATABASE_ACL_STOP';
  END IF;
  SELECT * INTO STRICT s FROM pg_namespace WHERE nspname = 'public';
  IF pg_get_userbyid(s.nspowner) <> 'pg_database_owner'
     OR EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public')
     OR to_regclass('public.secure_guard_schema_migrations') IS NOT NULL THEN
    RAISE EXCEPTION 'SG_ACCEPTANCE_SCHEMA_STATE_STOP';
  END IF;
  IF (SELECT count(*) FROM aclexplode(COALESCE(s.nspacl,acldefault('n',s.nspowner))) a
      JOIN pg_roles r ON r.oid=a.grantee WHERE r.rolname='cloudsqlsuperuser') <> 2
     OR (SELECT count(DISTINCT a.privilege_type) FROM aclexplode(COALESCE(s.nspacl,acldefault('n',s.nspowner))) a
      JOIN pg_roles r ON r.oid=a.grantee WHERE r.rolname='cloudsqlsuperuser' AND a.grantor=s.nspowner
        AND NOT a.is_grantable AND a.privilege_type IN ('USAGE','CREATE')) <> 2
     OR (SELECT count(*) FROM aclexplode(COALESCE(s.nspacl,acldefault('n',s.nspowner))) a
      WHERE a.grantee<>s.nspowner AND a.grantee IS DISTINCT FROM (SELECT oid FROM pg_roles WHERE rolname='cloudsqlsuperuser')) <> 4
     OR EXISTS (
       SELECT 1 FROM aclexplode(COALESCE(s.nspacl,acldefault('n',s.nspowner))) a
       LEFT JOIN pg_roles r ON r.oid=a.grantee
       WHERE a.grantee<>s.nspowner AND a.grantee IS DISTINCT FROM (SELECT oid FROM pg_roles WHERE rolname='cloudsqlsuperuser')
         AND (a.grantee=0 OR r.oid IS NULL OR NOT (r.rolname::text=ANY(sg)) OR a.is_grantable
         OR a.grantor<>s.nspowner OR NOT (a.privilege_type='USAGE'
           OR (r.rolname='secure_guard_migration_prod' AND a.privilege_type='CREATE')))
     ) OR EXISTS (
       SELECT 1 FROM pg_roles r WHERE r.rolname::text=ANY(sg) AND (
         NOT has_schema_privilege(r.oid,s.oid,'USAGE')
         OR has_schema_privilege(r.oid,s.oid,'CREATE')<>(r.rolname='secure_guard_migration_prod')
         OR has_schema_privilege(r.oid,s.oid,'USAGE WITH GRANT OPTION')
         OR has_schema_privilege(r.oid,s.oid,'CREATE WITH GRANT OPTION'))
     ) THEN
    RAISE EXCEPTION 'SG_ACCEPTANCE_SCHEMA_ACL_STOP';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) THEN
    RAISE EXCEPTION 'SG_ACCEPTANCE_TLS_STOP';
  END IF;
END
$acceptance$;

SELECT 'SG_REMAINING_READBACK_PASS';
COMMIT;
