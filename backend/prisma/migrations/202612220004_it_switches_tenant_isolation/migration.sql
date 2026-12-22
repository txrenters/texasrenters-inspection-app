-- `ItSwitches` (202612220001) was written without the tenant isolation policy
-- every organization's table carries. One organization's switches are its own.

ALTER TABLE "ItSwitches" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "ItSwitches"
  USING (
    current_setting('app.organization_id', true) = '*'
    OR "organizationId"::text = current_setting('app.organization_id', true)
  );
