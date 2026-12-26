import { createSetupLink, SETUP_HOURS } from "@/lib/auth/join";
import { closeDb } from "@/lib/db";

async function main() {
  const link = await createSetupLink();
  console.log(
    link
      ? `Open this link to create the first admin account. It works once, for ${SETUP_HOURS} hours:\n\n  ${link}\n`
      : "An admin exists already. Sign in, or reset the password from the sign-in page.",
  );
  await closeDb();
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
