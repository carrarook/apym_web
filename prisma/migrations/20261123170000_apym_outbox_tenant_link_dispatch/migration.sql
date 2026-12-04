-- The production dispatcher filters outbox candidates through the active tenant link.
-- Permit that relation read only in the dedicated outbox_dispatch RLS context.
CREATE POLICY apym_gym_tenant_link_outbox_dispatch_read
  ON gymkhana."ApymGymTenantLink"
  FOR SELECT TO gymkhana_runtime
  USING (gymkhana.rls_context_kind() = 'outbox_dispatch');
