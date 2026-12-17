import cron from "node-cron";
import { ReportProblem } from "../model/index.js";

// Point 6: resolved/closed support requests older than this many days are
// deleted automatically, so the support list doesn't grow forever and
// nobody has to manually clean it up. Only Resolve/Closed statuses are
// touched — anything Pending or In progress is left alone regardless of age.
const EXPIRE_AFTER_DAYS = 90;

export function startExpireResolvedSupportRequestsJob() {
  // Runs daily at 03:00 India time — quiet hours, matches the existing
  // reminder jobs' schedule pattern.
  cron.schedule("0 3 * * *", async () => {
    try {
      const cutoff = new Date(Date.now() - EXPIRE_AFTER_DAYS * 24 * 60 * 60 * 1000);
      const result = await ReportProblem.deleteMany({
        status: { $in: ["Resolve", "Closed"] },
        updatedAt: { $lt: cutoff },
      });
      if (result.deletedCount > 0) {
        console.log(`✅ Expired ${result.deletedCount} resolved/closed support request(s) older than ${EXPIRE_AFTER_DAYS} days`);
      }
    } catch (err) {
      console.error("[expireResolvedSupportRequestsJob]", err.message);
    }
  }, { timezone: "Asia/Kolkata" });
}
