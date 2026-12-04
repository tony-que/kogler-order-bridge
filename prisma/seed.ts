// Bootstraps the database: runs on every deploy (vercel-build) and in e2e setup.
//
// * ADMIN_EMAIL is added as an admin only when there is no admin at all, so
//   it can't undo anything done on the admin page.
// * The bridge settings row is created (dry run, POs from today) if missing.

import "dotenv/config";
import { prisma } from "@/lib/db";
import { normalizeEmail } from "@/lib/auth-rules";
import { getSettings } from "@/lib/bridge/settings";

async function seedAdmin() {
  const admins = await prisma.allowedUser.count({ where: { role: "admin" } });
  if (admins > 0) {
    console.log(`Admin: ${admins} admin${admins === 1 ? "" : "s"} already on the allow-list, ADMIN_EMAIL not needed`);
    return;
  }
  const raw = process.env.ADMIN_EMAIL;
  if (!raw) {
    console.warn("Admin: no admin yet and ADMIN_EMAIL is not set, so nobody can open /admin. Set ADMIN_EMAIL and run again.");
    return;
  }
  const email = normalizeEmail(raw);
  if (!email) throw new Error(`ADMIN_EMAIL "${raw}" is not a valid email address`);
  await prisma.allowedUser.upsert({
    where: { email },
    create: { email, role: "admin", addedBy: "seed: ADMIN_EMAIL" },
    update: { role: "admin" },
  });
  console.log(`Admin: ${email} added as the first admin`);
}

async function main() {
  await seedAdmin();
  const s = await getSettings();
  console.log(`Settings: ${s.mode}, POs from ${s.goLiveDate.toISOString().slice(0, 10)}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
