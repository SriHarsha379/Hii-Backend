import { Vendor, Admin } from "../model/index.js";

/* =====================================================================
   Which clubs / organisers (Vendors) can the logged-in dashboard user manage?
   - SUPER_ADMIN / NORMAL_ADMIN: everything              -> null
   - CLUB_ADMIN / EVENT_ADMIN:  their own organisation   -> [vendor ids]
   - vendor logins:             themselves               -> [vendor id]
   A club admin is linked to their club by organisation name (ignoring
   capitals / extra spaces), or - if no name is saved - by the same email.
   Decided on the SERVER, never from ids sent in the request.
   ===================================================================== */
export const MAIN_ADMIN_ROLES = ["SUPER_ADMIN", "NORMAL_ADMIN"];

const escapeRx = (s) => String(s ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const exactNameRx = (name) => new RegExp(`^\\s*${escapeRx(String(name).trim())}\\s*$`, "i");

export const isMainAdmin = (req) =>
  Boolean(req.user && !req.vendor && MAIN_ADMIN_ROLES.includes(req.user.role));

/** Vendor ids a club / event admin account is linked to. */
export const vendorIdsForAdmin = async (admin) => {
  // ID-based link takes priority — set at claim/onboarding time (see
  // vendorController.js). Name/email matching is kept only as a fallback
  // for admin accounts linked before vendorId existed on the schema, or if
  // vendorId somehow points at a vendor that's since been deleted.
  if (admin?.vendorId) {
    const byId = await Vendor.find({ _id: admin.vendorId, is_deleted: { $ne: true } }).select("_id").lean();
    if (byId.length) return byId.map((v) => v._id);
  }
  const org = String(admin?.organisation || "").trim();
  let vendors = [];
  if (org) {
    vendors = await Vendor.find({ name: exactNameRx(org), is_deleted: { $ne: true } }).select("_id").lean();
  }
  if (!vendors.length && admin?.email) {
    vendors = await Vendor.find({ email: exactNameRx(admin.email), is_deleted: { $ne: true } }).select("_id").lean();
  }
  return vendors.map((v) => v._id);
};

export const manageableVendorIds = async (req) => {
  if (req.vendor?._id) return [req.vendor._id];
  if (isMainAdmin(req)) return null;
  if (!req.user) return [];
  return vendorIdsForAdmin(req.user);
};

/** Mongo filter limiting a query to what the caller may manage. */
export const ownershipFilter = async (req) => {
  const ids = await manageableVendorIds(req);
  return ids === null ? {} : { vendor_id: { $in: ids } };
};

// FIXED (Event Organizer Admin, Point 14 follow-up): Events specifically
// need a different ownership rule than ownershipFilter above. For every
// other resource, vendor_id IS the caller's own account. For events,
// Point 14 made vendor_id mean "which club/venue", which an Event
// Organizer legitimately picks from a list of real clubs that are NOT
// their own account — so vendor_id alone can no longer identify "my
// events" for them. organizer_vendor_id (see eventModel.js) tracks the
// actual organizer separately; this matches on EITHER field, so both
// older events (vendor_id was the organizer's own account, before Point
// 14) and newer ones (organizer_vendor_id set, vendor_id is a real club)
// are found. Harmless for CLUB_ADMIN/vendor callers, whose events only
// ever match on vendor_id anyway.
export const eventOwnershipFilter = async (req) => {
  const ids = await manageableVendorIds(req);
  if (ids === null) return {};
  return { $or: [{ vendor_id: { $in: ids } }, { organizer_vendor_id: { $in: ids } }] };
};

/** Is some club / event admin already linked to this vendor? */
export const isVendorClaimed = async (vendor) => {
  if (!vendor) return false;
  // ID match is authoritative and fixes a real bug: two differently-owned
  // vendors sharing the same name (e.g. two franchise locations of "X
  // Lounge" in different cities) used to collide here, since only the name
  // was ever checked — claiming one could wrongly block or be confused
  // with the other. vendorId uniquely identifies THIS vendor document.
  const byId = await Admin.exists({
    role: { $in: ["CLUB_ADMIN", "EVENT_ADMIN"] },
    is_deleted: { $ne: true },
    vendorId: vendor._id,
  });
  if (byId) return true;

  // Fallback for admins linked before vendorId existed.
  const or = [{ organisation: exactNameRx(vendor.name) }];
  if (vendor.email) or.push({ email: exactNameRx(vendor.email) });
  return Boolean(await Admin.exists({
    role: { $in: ["CLUB_ADMIN", "EVENT_ADMIN"] },
    is_deleted: { $ne: true },
    vendorId: { $in: [null, undefined] },
    $or: or,
  }));
};
