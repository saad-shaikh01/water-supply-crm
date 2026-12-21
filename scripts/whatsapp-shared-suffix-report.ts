/**
 * READ-ONLY report: (wabaId, template suffix) pairs that more than one vendor uses.
 * Two vendors with the same pair would send identical template names from one WABA -- give each its own suffix
 * (at most one vendor per WABA may keep the plain/null names).
 *
 *   npx ts-node -r ./scripts/register-ts-paths.cjs scripts/whatsapp-shared-suffix-report.ts
 *
 * Never writes. Prints no tokens (the query selects no credential columns).
 */
import { PrismaClient } from '@prisma/client';

async function main() {
  const prisma = new PrismaClient();
  try {
    const vendors = await prisma.vendor.findMany({
      where: { whatsappAccountId: { not: null } },
      select: { id: true, name: true, whatsappTemplateSuffix: true, whatsappAccount: { select: { id: true, wabaId: true, templateSuffix: true } } },
    });
    const groups = new Map<string, Array<{ id: string; name: string }>>();
    for (const v of vendors) {
      const waba = v.whatsappAccount?.wabaId;
      if (!waba) continue;
      const suffix = v.whatsappTemplateSuffix ?? v.whatsappAccount?.templateSuffix ?? null;
      const key = `${waba}\u0000${suffix ?? ''}`;
      groups.set(key, [...(groups.get(key) ?? []), { id: v.id, name: v.name }]);
    }
    const dupes = [...groups.entries()].filter(([, list]) => list.length > 1);
    if (dupes.length === 0) {
      console.log('OK: no (wabaId, suffix) pair is shared by more than one vendor.');
      return;
    }
    console.log(`${dupes.length} (wabaId, suffix) pair(s) shared by more than one vendor:`);
    for (const [key, list] of dupes) {
      const [waba, suffix] = key.split('\u0000');
      console.log(`  wabaId=${waba} suffix=${suffix ? JSON.stringify(suffix) : '(none / plain names)'}`);
      for (const v of list) console.log(`    - ${v.name} (${v.id})`);
    }
    process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e?.message ?? e);
  process.exit(1);
});
