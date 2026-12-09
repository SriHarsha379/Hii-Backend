import { Venue, Category, VenueLike } from "../../model/index.js";
import apiResponse from "../../utility/apiResponse.js";
import messages from "../../utility/messages.js";
import { manageableVendorIds, ownershipFilter, isMainAdmin } from "../../utility/adminScope.js";

// ---------------- CHECK IF VENDOR ALREADY HAS A VENUE ------------------
const checkVendorVenueExists = async (vendorId, excludeId = null) => {
  const query = {
    vendor_id: vendorId,
    is_deleted: false
  };

  if (excludeId) {
    query._id = { $ne: excludeId };
  }

  const existingVenue = await Venue.findOne(query);
  return existingVenue;
};


const createVenue = async (req, res) => {
  try {
    // Was hardcoded to `req.vendor._id`, which only exists when the caller
    // authenticated as a vendor. Admins can now also hit this route
    // (allowAdminOrVendor) and must specify which vendor/club this venue
    // belongs to via `vendor_id` in the body — same fix applied to events.
    const vendorId = req.vendor ? req.vendor._id : req.body.vendor_id;
    {
      // Club / event admins may only create for their own club.
      const allowed = await manageableVendorIds(req);
      if (vendorId && allowed && !allowed.map(String).includes(String(vendorId))) {
        return apiResponse.forbidden(res, messages.FORBIDDEN);
      }
    }

    // ✅ Point 3 fix: Super Admin can create venue without vendor_id
    // vendor_id is now optional for Super Admin — moved to Events flow
    if (!vendorId && !req.user) {
      return apiResponse.badRequest(
        res,
        "vendor_id is required when creating a venue as an organiser"
      );
    }

    // ✅ Only check for existing venue when vendorId is set (vendors only, not Super Admin)
    if (vendorId) {
      const existingVenue = await checkVendorVenueExists(vendorId);
      if (existingVenue) {
        return apiResponse.badRequest(
          res,
          "You already have a venue. Please update or delete your existing venue first."
        );
      }
    }

    const {
      venue_name,
      city_id,
      category_ids,
      start_time,
      end_time,
      address,
      about,
      latitude,
      longitude,
      table_reservation_fee,
      reservation_fee,
      tax_percentage,
      bill_discount_percentage,
      open_days,
      terms_and_conditions,
      capacity,
      contact_email,
      contact_number,
      landline_number
    } = req.body;

    // ✅ Point 1 — Check for duplicate venue by name + address
    if (venue_name && address) {
      const duplicate = await Venue.findOne({
        venue_name: { $regex: new RegExp(`^${venue_name.trim()}$`, 'i') },
        address: { $regex: new RegExp(address.trim().substring(0, 20), 'i') },
      });
      if (duplicate) {
        return apiResponse.badRequest(res, `A venue named "${venue_name}" already exists at this location.`);
      }
    }

    /* ================= TIME NORMALIZER ================= */
    const normalizeTime = (timeStr) => {
      if (!timeStr) return "";

      timeStr = String(timeStr).trim().toUpperCase();

      if (timeStr.includes("AM") || timeStr.includes("PM")) {
        const [time, mod] = timeStr.split(" ");
        let [h, m] = time.split(":").map(Number);

        if (mod === "PM" && h < 12) h += 12;
        if (mod === "AM" && h === 12) h = 0;

        return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
      }

      return timeStr; // already 24hr
    };

    /* ================= IMAGES ================= */
    const _mainAdmin = req.user && ["SUPER_ADMIN", "NORMAL_ADMIN"].includes(req.user.role);
    const venue_image = req.files?.venue_image?.[0]?.filename || (_mainAdmin ? "" : "hii_dark_logo.png");
    const gallery_images = req.files?.gallery_images?.map(f => f.filename) || [];

    /* ================= CATEGORY ================= */
    let parsedCategoryIds = [];
    if (category_ids) {
      try {
        const _c = typeof category_ids === "string" ? JSON.parse(category_ids) : category_ids;
        parsedCategoryIds = Array.isArray(_c) ? _c : [_c];
      } catch {
        parsedCategoryIds = [category_ids];
      }
    }

    /* ================= OPEN DAYS ================= */
    let parsedOpenDays = [];
    if (open_days) {
      try {
        parsedOpenDays = typeof open_days === "string" ? JSON.parse(open_days) : open_days;
      } catch {
        parsedOpenDays = [];
      }
    }


    /* ================= TERMS & CONDITIONS ================= */
    let parsedTerms = [];

    if (terms_and_conditions) {
      try {
        const temp = typeof terms_and_conditions === "string"
          ? JSON.parse(terms_and_conditions)
          : terms_and_conditions;

        parsedTerms = temp.map(item => {

          if (typeof item === "string") {
            return { item };
          }


          if (typeof item === "object" && item.item) {
            return { item: item.item };
          }

          return null;
        }).filter(Boolean);

      } catch {
        parsedTerms = [];
      }
    }

    /* ================= FEES ================= */
    const finalTableReservationFee = parseFloat(table_reservation_fee || 0);
    const finalReservationFee = parseFloat(reservation_fee || 0);
    const finalTax = parseFloat(tax_percentage || 0);
    const finalBillDiscount = parseFloat(bill_discount_percentage || 0);

    /* ================= CREATE ================= */
    const isSuperAdmin = req.user?.role === "SUPER_ADMIN" || req.user?.role === "NORMAL_ADMIN";
    const newVenue = await Venue.create({
      vendor_id: vendorId,
      venue_name,
      venue_image,
      gallery_images,
      city_id: city_id || undefined,
      category_ids: parsedCategoryIds,
      open_days: parsedOpenDays,

      // ✅ FIXED TIME
      start_time: normalizeTime(start_time),
      end_time: normalizeTime(end_time),

      address,
      about,
      latitude: latitude ? parseFloat(latitude) : null,
      longitude: longitude ? parseFloat(longitude) : null,
      table_reservation_fee: finalTableReservationFee,
      reservation_fee: finalReservationFee,
      tax_percentage: finalTax,
      bill_discount_percentage: finalBillDiscount,
      terms_and_conditions: parsedTerms,
      capacity: capacity ? parseInt(capacity) : null,
      contact_email: contact_email || '',
      contact_number: contact_number || '',
      landline_number: landline_number || '',
      is_verified: isSuperAdmin,
      is_active: isSuperAdmin
    });

    return apiResponse.created(res, newVenue, "Venue created successfully");

  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};



const updateVenue = async (req, res) => {
  try {
    const { id } = req.params;

    const {
      venue_name,
      city_id,
      category_ids,
      start_time,
      end_time,
      address,
      about,
      latitude,
      longitude,
      table_reservation_fee,
      reservation_fee,
      tax_percentage,
      bill_discount_percentage,
      open_days,
      venue_image: venue_image_from_body,
      gallery_images: gallery_images_from_body,
      existing_gallery_images,
      capacity,
      terms_and_conditions,
      contact_email,
      contact_number,
      landline_number,
      instagram_link,
      facebook_link
    } = req.body;

    // Vendors can only edit their own venue; admins can edit any venue.
    // Main admins: any; club / event admins and vendors: only their own.
    const lookupFilter = { _id: id, ...(await ownershipFilter(req)) };

    const venueExists = await Venue.findOne(lookupFilter);

    if (!venueExists) {
      return apiResponse.notFoundResponse(res, "Venue not found");
    }

    /* ================= TIME NORMALIZER ================= */
    const normalizeTime = (timeStr) => {
      if (!timeStr) return "";

      timeStr = String(timeStr).trim().toUpperCase();

      if (timeStr.includes("AM") || timeStr.includes("PM")) {
        const [time, mod] = timeStr.split(" ");
        let [h, m] = time.split(":").map(Number);

        if (mod === "PM" && h < 12) h += 12;
        if (mod === "AM" && h === 12) h = 0;

        return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
      }

      return timeStr;
    };

    /* ================= CATEGORY ================= */
    let parsedCategoryIds = [];
    if (category_ids) {
      try {
        parsedCategoryIds =
          typeof category_ids === "string"
            ? JSON.parse(category_ids)
            : category_ids;

        parsedCategoryIds = Array.isArray(parsedCategoryIds)
          ? parsedCategoryIds
          : [parsedCategoryIds];
      } catch {
        parsedCategoryIds = [category_ids];
      }
    }

    /* ================= OPEN DAYS ================= */
    let parsedOpenDays = [];
    if (open_days) {
      try {
        parsedOpenDays =
          typeof open_days === "string"
            ? JSON.parse(open_days)
            : open_days;
      } catch {
        parsedOpenDays = [];
      }
    }

    /* ================= TERMS & CONDITIONS ================= */
    let parsedTerms;

    if (terms_and_conditions !== undefined) {
      try {
        const temp = typeof terms_and_conditions === "string"
          ? JSON.parse(terms_and_conditions)
          : terms_and_conditions;

        parsedTerms = temp.map(item => {
          // ✅ string case
          if (typeof item === "string") {
            return { item };
          }

          // ✅ object case
          if (typeof item === "object" && item.item) {
            return { item: item.item };
          }

          return null;
        }).filter(Boolean);

      } catch {
        parsedTerms = venueExists.terms_and_conditions; // fallback
      }
    }

    /* ================= UPDATE DATA ================= */
    const updateData = {
      venue_name: venue_name || venueExists.venue_name,
      instagram_link: instagram_link !== undefined ? String(instagram_link).trim() : venueExists.instagram_link,
      facebook_link: facebook_link !== undefined ? String(facebook_link).trim() : venueExists.facebook_link,
      city_id: city_id || venueExists.city_id,
      category_ids: parsedCategoryIds.length ? parsedCategoryIds : venueExists.category_ids,
      open_days: parsedOpenDays.length ? parsedOpenDays : venueExists.open_days,

      // ✅ FIXED TIME
      start_time: start_time ? normalizeTime(start_time) : venueExists.start_time,
      end_time: end_time ? normalizeTime(end_time) : venueExists.end_time,

      address: address || venueExists.address,
      about: about || venueExists.about,
      capacity: capacity !== undefined ? (capacity ? parseInt(capacity) : null) : venueExists.capacity,
      latitude: latitude ? parseFloat(latitude) : venueExists.latitude,
      longitude: longitude ? parseFloat(longitude) : venueExists.longitude,
      table_reservation_fee: parseFloat(table_reservation_fee || venueExists.table_reservation_fee || 0),
      reservation_fee: parseFloat(reservation_fee || venueExists.reservation_fee || 0),
      tax_percentage: parseFloat(tax_percentage || venueExists.tax_percentage || 0),
      bill_discount_percentage: parseFloat(bill_discount_percentage || venueExists.bill_discount_percentage || 0),
      terms_and_conditions:
        parsedTerms !== undefined
          ? parsedTerms
          : venueExists.terms_and_conditions,
      contact_email: contact_email !== undefined ? contact_email : venueExists.contact_email,
      contact_number: contact_number !== undefined ? contact_number : venueExists.contact_number,
      landline_number: landline_number !== undefined ? landline_number : venueExists.landline_number
    };

    /* ================= IMAGE ================= */
    if (req.files?.venue_image?.length > 0) {
      updateData.venue_image = req.files.venue_image[0].filename;
    } else if (venue_image_from_body) {
      updateData.venue_image = venue_image_from_body;
    }

    if (existing_gallery_images !== undefined || req.files?.gallery_images?.length > 0) {
      let existingGallery = [];
      try {
        existingGallery = existing_gallery_images
          ? (typeof existing_gallery_images === "string" ? JSON.parse(existing_gallery_images) : existing_gallery_images)
          : [];
      } catch { existingGallery = []; }
      const newGallery = req.files?.gallery_images?.map(f => f.filename) || [];
      updateData.gallery_images = [...existingGallery, ...newGallery];
    } else if (gallery_images_from_body) {
      updateData.gallery_images = gallery_images_from_body;
    }

    const updatedVenue = await Venue.findOneAndUpdate(
      lookupFilter,
      updateData,
      { new: true }
    );

    return apiResponse.ok(res, updatedVenue, "Venue updated successfully");

  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};



// ---------------- GET ALL VENUES --------------------
const getAllVenues = async (req, res) => {
  try {
    // If request is from a vendor, scope to that vendor. If admin, return all venues.
    const vendorId = req.vendor?._id || null;

    const query = { is_deleted: false };
    if (vendorId) query.vendor_id = vendorId;

    const venues = await Venue.find(query).populate("category_ids", "category_name").populate("city_id", "city_name");

    // ✅ Add admin contact details to venues
    const { Admin } = await import('../../model/index.js').then(m => m);
    const admins = await Admin.find({ role: { $in: ['CLUB_ADMIN', 'EVENT_ADMIN'] }, is_deleted: { $ne: true } }).select('name email organisation').lean();
    const adminMap = {};
    admins.forEach(a => { if (a.organisation) adminMap[a.organisation.toLowerCase()] = a; });

    // ✅ Add follower counts
    const venueLikes = await VenueLike.aggregate([
      { $match: { is_liked: true } },
      { $group: { _id: '$venue_id', count: { $sum: 1 } } }
    ]);
    const likeMap = {};
    venueLikes.forEach(l => { likeMap[String(l._id)] = l.count; });
    const venuesWithFollowers = venues.map(v => {
      const admin = adminMap[v.venue_name?.toLowerCase() || ''];
      return {
        ...v.toObject(),
        follower_count: likeMap[String(v._id)] || 0,
        contact_email: v.contact_email || admin?.email || '',
        contact_number: v.contact_number || admin?.phone_number || '',
      };
    });

    return apiResponse.ok(res, venuesWithFollowers, "Success");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};

// ---------------- GET VENDOR'S SINGLE VENUE --------------------
const getVenueByVendor = async (req, res) => {
  try {
    const vendorId = req.vendor._id;

    const venue = await Venue.findOne({
      vendor_id: vendorId,
      is_deleted: false,
    }).populate("category_ids", "category_name");

    if (!venue) {
      return apiResponse.ok(res, null, "No venue found for this vendor");
    }

    return apiResponse.ok(res, venue, "Success");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};


const getVenueById = async (req, res) => {
  try {
    const isVendor = !!req.vendor;

    const query = {
      _id: req.params.id,
      is_deleted: false,
      ...(isVendor && { vendor_id: req.vendor._id })
    };

    const venue = await Venue.findOne(query)
      .populate("category_ids", "category_name");

    if (!venue)
      return apiResponse.notFoundResponse(res, "Venue not found");

    return apiResponse.ok(res, venue, "Success");

  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};


// ---------------- DELETE VENUE --------------------
const deleteVenue = async (req, res) => {
  try {
    // Vendors can only delete their own venue; admins can delete any venue.
    // Main admins: any; club / event admins and vendors: only their own.
    const lookupFilter = { _id: req.params.id, ...(await ownershipFilter(req)) };

    const deletedVenue = await Venue.findOneAndUpdate(
      lookupFilter,
      { is_deleted: true },
      { new: true }
    );

    if (!deletedVenue)
      return apiResponse.notFoundResponse(res, "Venue not found");

    return apiResponse.ok(res, deletedVenue, "Venue deleted");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};

/* ================= FEATURE VENUE =================
   Mirrors the Event controller's featured pattern: the app already shows
   a "Featured" section on the Venues tab, but admin previously had no
   way to mark a club as featured. Sets is_featured + an expiry
   (featured_until) based on the requested duration, and an optional
   city scope. */
const featureVenue = async (req, res) => {
  try {
    // Featuring puts a club at the top of the app - main admins only.
    if (!isMainAdmin(req)) return apiResponse.forbidden(res, messages.FORBIDDEN);
    const { id } = req.params;
    const { duration, city } = req.body;

    const days = Math.max(1, Math.min(30, Number(duration) || 7)); // same 1–30 day cap as events
    const featured_until = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    const venue = await Venue.findOneAndUpdate(
      { _id: id, is_deleted: false },
      { is_featured: true, featured_until, featured_city: city && city !== 'all' ? city : null },
      { new: true }
    );

    if (!venue) return apiResponse.notFoundResponse(res, "Venue not found");
    return apiResponse.ok(res, venue, "Venue featured successfully");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};

const unfeatureVenue = async (req, res) => {
  try {
    // Featuring puts a club at the top of the app - main admins only.
    if (!isMainAdmin(req)) return apiResponse.forbidden(res, messages.FORBIDDEN);
    const { id } = req.params;
    const venue = await Venue.findOneAndUpdate(
      { _id: id, is_deleted: false },
      { is_featured: false, featured_until: null, featured_city: null },
      { new: true }
    );
    if (!venue) return apiResponse.notFoundResponse(res, "Venue not found");
    return apiResponse.ok(res, venue, "Venue unfeatured successfully");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};

// GET /venues/featured — real list of currently-featured venues (only
// those whose featured_until hasn't already passed), so the admin
// "Featured" tab can show a list instead of only offering a way to
// feature a new one.
const getFeaturedVenues = async (req, res) => {
  try {
    const venues = await Venue.find({
      is_deleted: false,
      is_featured: true,
      $or: [{ featured_until: null }, { featured_until: { $gte: new Date() } }],
    })
      .populate("category_ids", "category_name")
      .sort({ featured_until: 1 });

    return apiResponse.ok(res, venues, "Featured venues fetched successfully");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};

const activateVenue = async (req, res) => {
  try {
    const venue = await Venue.findByIdAndUpdate(req.params.id, { is_active: true }, { new: true });
    if (!venue) return apiResponse.notFoundResponse(res, 'Venue not found');
    return apiResponse.ok(res, venue, 'Venue activated');
  } catch (e) { return apiResponse.serverError(res, 'Server error', e.message); }
};

const deactivateVenue = async (req, res) => {
  try {
    const venue = await Venue.findByIdAndUpdate(req.params.id, { is_active: false }, { new: true });
    if (!venue) return apiResponse.notFoundResponse(res, 'Venue not found');
    return apiResponse.ok(res, venue, 'Venue deactivated');
  } catch (e) { return apiResponse.serverError(res, 'Server error', e.message); }
};

export default {
  createVenue,
  getAllVenues,
  getVenueByVendor,
  getVenueById,
  updateVenue,
  deleteVenue,
  featureVenue,
  unfeatureVenue,
  getFeaturedVenues,
  activateVenue,
  deactivateVenue,
};