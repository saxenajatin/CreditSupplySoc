/**
 * Seed runner.
 *   npm run db:seed                       → base seed (+ first Super Admin)
 *   SEED_PROFILE=demo npm run db:seed     → base + DEMO data (never in production)
 *
 * Required for the first run: SEED_SUPERADMIN_USERNAME, SEED_SUPERADMIN_PASSWORD (min 12 chars).
 * The Super Admin must change the password on first login.
 * DEMO profile additionally requires DEMO_USER_PASSWORD.
 */
import { hash } from '@node-rs/argon2';
import { PrismaClient } from '@prisma/client';
import { seedBase } from '../src/seed-base';
import { seedDemo } from '../src/seed-demo';
import { todayIn } from '../src/dates';
import { loadRootEnv } from '../scripts/env';

loadRootEnv();

async function main() {
  const prisma = new PrismaClient();
  const log = (m: string) => console.log(`[seed] ${m}`);
  try {
    await seedBase(prisma, log);

    const superRole = await prisma.role.findUniqueOrThrow({ where: { code: 'SUPER_ADMIN' } });
    const hasSuper = await prisma.userRole.count({ where: { role_id: superRole.id } });
    if (!hasSuper) {
      const username = process.env.SEED_SUPERADMIN_USERNAME?.trim().toLowerCase();
      const password = process.env.SEED_SUPERADMIN_PASSWORD;
      if (!username || !password || password.length < 12) {
        throw new Error('Set SEED_SUPERADMIN_USERNAME and SEED_SUPERADMIN_PASSWORD (min 12 characters) for the first seed.');
      }
      await prisma.user.create({
        data: {
          username,
          full_name: 'Super Administrator',
          user_type: 'STAFF',
          password_hash: await hash(password),
          must_change_password: true,
          roles: { create: [{ role_id: superRole.id, scope_key: '*' }] },
        },
      });
      log(`super admin '${username}' created (must change password at first login)`);
    }

    if (process.env.SEED_PROFILE === 'demo') {
      const demoPassword = process.env.DEMO_USER_PASSWORD;
      if (!demoPassword || demoPassword.length < 10) throw new Error('Set DEMO_USER_PASSWORD (min 10 characters).');
      await seedDemo(prisma, {
        passwordHash: await hash(demoPassword),
        today: todayIn('Asia/Kolkata'),
        log,
      });
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
