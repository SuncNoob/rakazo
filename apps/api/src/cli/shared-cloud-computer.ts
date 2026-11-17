// `docker compose exec -T api node dist/cli/shared-cloud-computer.js <admin email> < computer.json`:
// adds a cloud computer every account's bots can choose, or changes the shared one already saved
// under that name. The file holds what the Settings form asks for:
// {"name": "...", "provider": "...", "values": {...}}. It is read from stdin so its secrets stay
// out of the process list.
import { text } from "node:stream/consumers";
import {
  contentKeyProviderFromEnv,
  createSecretStore,
  unwrapEnvFromKeyManager,
} from "@rakazo/adapters";
import { CloudComputerSaveSchema } from "@rakazo/contracts";
import { createDb, runAsSystem } from "@rakazo/db";
import { saveSharedCloudComputer } from "../computer-provider-config.js";
import { loadEnv } from "../env.js";

const [address] = process.argv.slice(2);
if (!address) {
  process.stderr.write("Usage: shared-cloud-computer.js <admin email> < computer.json\n");
  process.exit(2);
}
const input = CloudComputerSaveSchema.omit({ id: true, shared: true }).parse(
  JSON.parse(await text(process.stdin)),
);

await unwrapEnvFromKeyManager();
const env = loadEnv();
// The save reads three things at once, as it does in the API; the default pool of two stalls it.
const { prisma, pool } = createDb(env.databaseUrl, {
  poolMax: 4,
  keyProvider: contentKeyProviderFromEnv(),
});
const secrets = createSecretStore(env.encryptionKey, process.env);
await secrets.start();
try {
  const email = address.trim().toLowerCase();
  // Saved as that admin in a space of theirs, the way the Settings form would.
  const member = await runAsSystem("find the admin saving a shared cloud computer", async () => {
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    return user
      ? prisma.spaceMember.findFirst({
          where: { userId: user.id },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { userId: true, spaceId: true },
        })
      : null;
  });
  if (!member) {
    process.stderr.write("No account with that email has a space\n");
    process.exitCode = 1;
  } else {
    const saved = await saveSharedCloudComputer(
      { prisma, secrets, env },
      { ...member, email, isDeploymentOwner: false },
      input,
    );
    const shared = saved.computers.filter((computer) => computer.shared && computer.editable);
    process.stdout.write(
      `Shared cloud computers: ${shared.map((computer) => computer.name).join(", ")}\n`,
    );
  }
} catch (error) {
  // The reason only: a provider's own error can carry credentials.
  process.stderr.write(`${error instanceof Error ? error.message : "Could not save"}\n`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
  await pool.end();
}
// Checking the connection leaves the computer's gateway session open, which would keep this
// process alive.
process.exit();
