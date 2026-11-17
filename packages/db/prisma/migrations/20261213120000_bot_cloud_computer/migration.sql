-- The cloud computer a bot chose in Settings, and the one its Team Computer's home lives on.
ALTER TABLE "bots" ADD COLUMN "cloudComputerId" TEXT;
ALTER TABLE "computers" ADD COLUMN "cloudComputerId" TEXT;
