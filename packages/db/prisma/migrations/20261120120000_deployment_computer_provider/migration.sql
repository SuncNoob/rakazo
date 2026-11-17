-- The computer provider an admin chose in Settings, and its encrypted connection settings.
-- Test server only: an earlier build of this change already added computerProvider here.
ALTER TABLE "deployment_settings" ADD COLUMN IF NOT EXISTS "computerProvider" TEXT;
ALTER TABLE "deployment_settings" ADD COLUMN IF NOT EXISTS "computerProviderCipher" TEXT;
