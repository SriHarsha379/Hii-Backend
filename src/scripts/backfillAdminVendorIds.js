// One-time migration: sets vendorId on every CLUB_ADMIN/EVENT_ADMIN that
// has an organisation set but no vendorId yet, by matching organisation
// to a vendor name — the same lookup logic isVendorClaimed/
// vendorIdsForAdmin used before vendorId existed. Run once, then every
// already-claimed admin gets the real ID-based link instead of relying on
// the name-match fallback indefinitely.
//
// Run with: node src/scripts/backfillAdminVendorIds.js
import mongoose from "mongoose";
import dotenv from "dotenv";
import { Admin, Vendor } from "../model/index.js";
import { exactNameRx } from "../utility/adminScope.js";

dotenv.config();

const MONGO_URI = process.env.MONGO_URI || "";
if (!MONGO_URI) { console.error("❌ MONGO_URI not set"); process.exit(1); }

async function run() {
  await mongoose.connect(MONGO_URI);
  console.log("✅ Connected to MongoDB\n");

  const admins = await Admin.find({
    role: { $in: ["CLUB_ADMIN", "EVENT_ADMIN"] },
    is_deleted: { $ne: true },
    $or: [{ vendorId: null }, { vendorId: { $exists: false } }],
    organisation: { $nin: ["", null] },
  });

  console.log(`Found ${admins.length} admin(s) to check.\n`);

  let linked = 0, ambiguous = 0, notFound = 0;

  for (const admin of admins) {
    const matches = await Vendor.find({
      name: exactNameRx(admin.organisation),
      is_deleted: { $ne: true },
    }).select("_id name").lean();

    if (matches.length === 1) {
      await Admin.updateOne({ _id: admin._id }, { $set: { vendorId: matches[0]._id } });
      console.log(`✔  ${admin.email} → "${matches[0].name}" (${matches[0]._id})`);
      linked++;
    } else if (matches.length > 1) {
      // This is exactly the name-collision case the whole fix is for — flag
      // it for manual review rather than guessing which one is correct.
      console.log(`⚠  AMBIGUOUS: ${admin.email} ("${admin.organisation}") matches ${matches.length} vendors — needs manual review:`);
      matches.forEach(m => console.log(`     - ${m.name} (${m._id})`));
      ambiguous++;
    } else {
      console.log(`✘  NOT FOUND: ${admin.email} ("${admin.organisation}") — no matching vendor, left unlinked`);
      notFound++;
    }
  }

  console.log("\n════════════════════════════════════════════════════");
  console.log(`✅ Linked:     ${linked}`);
  console.log(`⚠  Ambiguous: ${ambiguous} (needs manual review — see above)`);
  console.log(`✘  Not found:  ${notFound}`);
  console.log("════════════════════════════════════════════════════");

  await mongoose.disconnect();
}

run().catch(err => {
  console.error("❌ Backfill failed:", err);
  mongoose.disconnect();
  process.exit(1);
});
