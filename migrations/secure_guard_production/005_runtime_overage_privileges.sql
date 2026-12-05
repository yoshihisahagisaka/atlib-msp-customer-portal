-- Secure Guard Production: runtime/overage privileges.
-- Apply only through the dedicated checksum migration runner.

-- Schema USAGE is granted by the postgres-owned Production Bootstrap.
-- Verify that boundary before DDL; the migration role must not grant schema USAGE.

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.portal_users,
  public.customer_organizations,
  public.customer_memberships,
  public.msp_role_grants,
  public.dnsfilter_organization_mappings,
  public.secure_guard_receipts,
  public.secure_guard_audit_events,
  public.secure_guard_overage_alerts,
  public.secure_guard_agent_uninstall_claims
TO secure_guard_runtime_prod;

GRANT USAGE, SELECT ON SEQUENCE
  public.secure_guard_overage_alerts_id_seq
TO secure_guard_runtime_prod;

GRANT SELECT ON TABLE
  public.customer_organizations,
  public.dnsfilter_organization_mappings
TO secure_guard_overage_prod;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.secure_guard_overage_alerts
TO secure_guard_overage_prod;

GRANT USAGE, SELECT ON SEQUENCE
  public.secure_guard_overage_alerts_id_seq
TO secure_guard_overage_prod;
