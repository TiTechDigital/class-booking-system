/**
 * Christmas week 2026 changes (week of Mon Dec 21 – Fri Dec 25):
 *   - Tuesday  Dec 22: delete MORNING (AM) classes only
 *   - Thursday Dec 24: delete ALL classes
 *   - Friday   Dec 25: delete ALL classes
 *
 * Confirmed bookings get their class credit refunded to the user's active package.
 *
 * Usage (DATABASE_URL must be set in the environment):
 *   node scripts/delete-christmas-week-classes.mjs           <- dry run
 *   node scripts/delete-christmas-week-classes.mjs --apply   <- apply deletions
 */

import pg from "pg";

const APPLY = process.argv.includes("--apply");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

// Wide window to also catch timezone-shifted dates (e.g. 23:00Z the day before).
const { rows } = await client.query(`
  SELECT c.id, c.date, c.day, c.time, c.name,
    (SELECT COUNT(*) FROM "Booking" b WHERE b."classId" = c.id) AS bookings,
    (SELECT COUNT(*) FROM "Waitlist" w WHERE w."classId" = c.id) AS waitlist
  FROM "Class" c
  WHERE c.date >= '2026-12-21T12:00:00Z' AND c.date < '2026-12-26T00:00:00Z'
  ORDER BY c.date, c.time
`);

// Calendar day of a stored date: values at/after 12:00Z belong to the next day (timezone shift).
function calDay(d) {
  const t = new Date(d);
  if (t.getUTCHours() >= 12) t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}
const isMorning = (time) => /AM/i.test(time) || (/^\d{1,2}:\d{2}$/.test(time.trim()) && parseInt(time, 10) < 12);

const toDelete = rows.filter((r) => {
  const day = calDay(r.date);
  if (day === "2026-12-24" || day === "2026-12-25") return true;
  if (day === "2026-12-22") return isMorning(r.time);
  return false;
});

console.log(`All classes Dec 21-25: ${rows.length}; to delete: ${toDelete.length}\n`);
for (const r of rows) {
  const del = toDelete.includes(r);
  console.log(`${del ? "DELETE" : "keep  "} ${calDay(r.date)} ${r.day.padEnd(10)} ${r.time.padEnd(9)} ${r.name} bookings=${r.bookings} waitlist=${r.waitlist}`);
}

if (!APPLY) {
  console.log("\nDry run only. Re-run with --apply to delete.");
  await client.end();
  process.exit(0);
}

await client.query("BEGIN");
try {
  let refunded = 0;
  for (const r of toDelete) {
    const { rows: bks } = await client.query(
      `SELECT "userId" FROM "Booking" WHERE "classId" = $1 AND status = 'confirmed'`, [r.id]);
    for (const b of bks) {
      const { rowCount } = await client.query(
        `UPDATE "Package" SET "classesRemaining" = "classesRemaining" + 1
         WHERE id = (SELECT id FROM "Package" WHERE "userId" = $1 AND active = true LIMIT 1)`, [b.userId]);
      refunded += rowCount;
    }
    await client.query(`DELETE FROM "Booking" WHERE "classId" = $1`, [r.id]);
    await client.query(`DELETE FROM "Waitlist" WHERE "classId" = $1`, [r.id]);
    await client.query(`DELETE FROM "Class" WHERE id = $1`, [r.id]);
  }
  await client.query("COMMIT");
  console.log(`\nDeleted ${toDelete.length} classes, refunded ${refunded} class credit(s).`);
} catch (e) {
  await client.query("ROLLBACK");
  console.error("Failed, rolled back:", e);
  process.exitCode = 1;
}
await client.end();
