/** @format */
import { Event, Category, Vendor, Venue } from "../../model/index.js";
import apiResponse from "../../utility/apiResponse.js";
import messages from "../../utility/messages.js";
import { manageableVendorIds, ownershipFilter, eventOwnershipFilter, isMainAdmin } from "../../utility/adminScope.js";


// ---------------- CREATE EVENT ------------------
const createEvent = async (req, res) => {
  try {
    // Was hardcoded to `req.vendor._id`, which only exists when the caller
    // authenticated as a vendor (vendorauth). Now that admins can also hit
    // this route (allowAdminOrVendor), an admin must specify which
    // club/organiser the event belongs to via `vendor_id` in the body.
    const vendorId = req.vendor ? req.vendor._id : req.body.vendor_id;
    // FIXED (Point 14 follow-up): this correctly restricts a CLUB_ADMIN to
    // their own club, but EVENT_ADMIN is a different case — Point 14
    // intentionally lets them pick any real partner club as the venue
    // here, not just their own account, so this restriction must not
    // apply to them. Their actual ownership of the event is tracked via
    // organizer_vendor_id instead (set below), not by what they're
    // allowed to put in vendor_id.
    const isEventAdminCreator = req.user?.role === 'EVENT_ADMIN';
    {
      // Club admins may only create for their own club.
      const allowed = await manageableVendorIds(req);
      if (vendorId && allowed && !isEventAdminCreator && !allowed.map(String).includes(String(vendorId))) {
        return apiResponse.forbidden(res, messages.FORBIDDEN);
      }
    }

    if (!vendorId) {
      return apiResponse.badRequest(
        res,
        "vendor_id is required when creating an event as an admin (select the club/organiser this event belongs to)"
      );
    }

    // Point 7: Club Admins must create events under their own club's
    // assigned city only — the frontend already locks this in the UI, but
    // that alone doesn't stop a direct API call with a different city_id.
    // Resolve the vendor's real city here and use it below, ignoring
    // whatever city_id the request body sent, when the caller is a
    // CLUB_ADMIN. Super/Normal admins and event organisers are unaffected.
    let enforcedCityId;
    if (!req.vendor) {
      const vendorExists = await Vendor.findOne({ _id: vendorId, is_deleted: false });
      if (!vendorExists) {
        const venueExists = await Venue.findOne({ _id: vendorId, is_deleted: false });
        if (!venueExists) {
          return apiResponse.badRequest(res, "Selected club/organiser not found");
        }
      } else if (req.user?.role === 'CLUB_ADMIN') {
        enforcedCityId = vendorExists.city;
      }
    }

    const {
      venue_name,
      city_id,
      category_ids,
      start_time,
      end_time,
      address,
      start_date,
      end_date,
      is_multi_day,
      about,
      artists,
      latitude,
      longitude,
      faqs,
      prohibited_items,
      terms_and_conditions,
      ticketing_link,
      genre,
      is_recurring,
      recurrence_frequency,
      recurrence_days,
      capacity
    } = req.body;

    /* ================= FILE UPLOADS ================= */

    const venue_image = req.files?.venue_image?.[0]?.filename || "hii_dark_logo.png";
    const gallery_images =
      req.files?.gallery_images?.map((f) => f.filename) || [];

    const event_layout_images =
      req.files?.event_layout_images?.map((f) => ({
        image_url: f.filename
      })) || [];

    const artistImages =
      req.files?.artist_images?.map((f) => f.filename) || [];

    const MAX_GALLERY_IMAGES = 10;

    if (gallery_images.length > MAX_GALLERY_IMAGES) {
      return apiResponse.badRequest(
        res,
        `Maximum ${MAX_GALLERY_IMAGES} gallery images allowed`
      );
    }

    /* ================= REQUIRED VALIDATION ================= */

    if (
      !venue_name ||
      !venue_image ||
      !category_ids ||
      !start_time ||
      !end_time ||
      !address ||
      !start_date ||
      latitude === undefined ||
      longitude === undefined
    ) {
      return apiResponse.badRequest(res, "Please fill all required fields");
    }

    // ✅ Point 1 — Check for duplicate event by name + date + address
    if (venue_name && start_date && address) {
      const duplicate = await Event.findOne({
        venue_name: { $regex: new RegExp(`^${venue_name.trim()}$`, 'i') },
        start_date: start_date,
        address: { $regex: new RegExp(address.trim().substring(0, 20), 'i') },
        is_deleted: false,
      });
      if (duplicate) {
        return apiResponse.badRequest(res, `An event named "${venue_name}" already exists on this date at this location.`);
      }
    }

    /* ================= CATEGORY PARSE ================= */

    let parsedCategoryIds = [];
    try {
      parsedCategoryIds = JSON.parse(category_ids);
      if (!Array.isArray(parsedCategoryIds)) {
        parsedCategoryIds = [parsedCategoryIds];
      }
    } catch (error) {
      return apiResponse.badRequest(res, "Invalid category format");
    }

    /* ================= ARTIST PARSE ================= */

    let parsedArtists = [];
    try {
      if (artists) {
        parsedArtists = JSON.parse(artists);
        if (!Array.isArray(parsedArtists)) {
          parsedArtists = [parsedArtists];
        }

        parsedArtists = parsedArtists.map((artist, index) => ({
          name: artist.name || "",
          title: artist.title || "",
          subtitle: artist.subtitle || "",
          image: artistImages[index] || ""
        }));
      }
    } catch (error) {
      return apiResponse.badRequest(res, "Invalid artists format");
    }

    /* ================= FAQ PARSE ================= */

    let parsedFaqs = [];
    try {
      if (faqs) {
        parsedFaqs = JSON.parse(faqs);
        if (!Array.isArray(parsedFaqs)) {
          parsedFaqs = [parsedFaqs];
        }

        parsedFaqs = parsedFaqs.map((f) => ({
          question: f.question || "",
          answer: f.answer || ""
        }));
      }
    } catch (error) {
      return apiResponse.badRequest(res, "Invalid FAQ format");
    }

    /* ================= PROHIBITED ITEMS PARSE ================= */

    let parsedProhibitedItems = [];
    try {
      if (prohibited_items) {
        parsedProhibitedItems = JSON.parse(prohibited_items);
        if (!Array.isArray(parsedProhibitedItems)) {
          parsedProhibitedItems = [parsedProhibitedItems];
        }

        parsedProhibitedItems = parsedProhibitedItems.map((item) => ({
          item: item.item || item || ""
        }));
      }
    } catch (error) {
      return apiResponse.badRequest(res, "Invalid prohibited items format");
    }

    /* ================= TERMS & CONDITIONS PARSE ================= */

    let parsedTerms = [];

    try {
      if (terms_and_conditions) {
        const temp =
          typeof terms_and_conditions === "string"
            ? JSON.parse(terms_and_conditions)
            : terms_and_conditions;

        if (!Array.isArray(temp)) {
          parsedTerms = [{ item: temp }];
        } else {
          parsedTerms = temp.map((item) => {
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
        }
      }
    } catch (error) {
      return apiResponse.badRequest(res, "Invalid terms and conditions format");
    }

    /* ================= CATEGORY VALIDATION ================= */

    const categories = await Category.find({
      _id: { $in: parsedCategoryIds },
      is_deleted: false
    });

    if (categories.length !== parsedCategoryIds.length) {
      return apiResponse.badRequest(res, "Some categories not found");
    }

    /* ================= DATE LOGIC ================= */

    let finalEndDate = start_date;

    if (is_multi_day === "true" || is_multi_day === true) {
      if (!end_date) {
        return apiResponse.badRequest(
          res,
          "End date required for multi-day event"
        );
      }

      if (end_date < start_date) {
        return apiResponse.badRequest(
          res,
          "End date cannot be before start date"
        );
      }

      finalEndDate = end_date;
    }

    /* ================= CREATE EVENT ================= */

    const newEvent = await Event.create({
      vendor_id: vendorId,
      // FIXED (Point 14 follow-up): see eventModel.js and adminScope.js's
      // eventOwnershipFilter for why this needs to be tracked separately
      // from vendor_id now.
      organizer_vendor_id: isEventAdminCreator ? req.user.vendorId : null,
      capacity: capacity || null,
      venue_name,
      venue_image,
      city_id: enforcedCityId || city_id || undefined,
      category_ids: parsedCategoryIds,
      start_time,
      end_time,
      address,
      latitude: latitude || null,
      longitude: longitude || null,
      start_date,
      end_date: finalEndDate,
      is_multi_day: is_multi_day === "true" || is_multi_day === true,
      about: about || "",
      ticketing_link: ticketing_link || "",
      // FIXED (Point 6): this never flattened/deduped, unlike updateEvent's
      // genre handling a little further down this same file — confirmed
      // directly: every event checked (including a real one, not just test
      // events) had genre stored as a 2-element array with the exact same
      // JSON-stringified array repeated twice, e.g.
      // ["[\"Punjabi\",\"Afro House\"]", "[\"Punjabi\",\"Afro House\"]"],
      // which the admin dashboard then displayed as raw bracketed text
      // instead of clean tags. Reused the same flatten+dedupe logic here.
      genre: (() => {
        if (!genre) return [];
        try {
          const rawGenre = Array.isArray(genre) ? genre : JSON.parse(genre);
          const flatten = (arr) => arr.flatMap(g => {
            if (typeof g === 'string' && g.startsWith('[')) { try { return flatten(JSON.parse(g)); } catch(e) { return []; } }
            return typeof g === 'string' && g ? [g] : [];
          });
          return [...new Set(flatten(rawGenre))];
        } catch(e) { return []; }
      })(),
      is_recurring: is_recurring === 'true' || is_recurring === true,
      recurrence_frequency: recurrence_frequency || 'weekly',
      recurrence_days: recurrence_days ? (Array.isArray(recurrence_days) ? recurrence_days : JSON.parse(recurrence_days)) : [],
      gallery_images,
      artists: parsedArtists,

      // ✅ NEW FIELDS
      event_layout_images,
      terms_and_conditions: parsedTerms,
      faqs: parsedFaqs,
      prohibited_items: parsedProhibitedItems,

      // ✅ EVENT_ADMIN created events require approval
      is_active: req.user?.role === 'EVENT_ADMIN' || req.user?.role === 'CLUB_ADMIN' ? false : true,
      status: req.user?.role === 'EVENT_ADMIN' || req.user?.role === 'CLUB_ADMIN' ? 'PENDING' : 'ACTIVE',
      is_deleted: false
    });

    return apiResponse.created(res, newEvent, "Event created successfully");

  } catch (error) {
    console.error("Create event error:", error);
    return apiResponse.serverError(res, "Server error", error.message);
  }
};



// ---------------- UPDATE EVENT --------------------
const updateEvent = async (req, res) => {
  try {
    const { id } = req.params;

    // Vendors can only edit their own events; admins can edit any event.
    // Main admins: any; club / event admins and vendors: only their own.
    const lookupFilter = { _id: id, is_deleted: false, ...(await eventOwnershipFilter(req)) };

    const eventExists = await Event.findOne(lookupFilter);

    // Point 7: same city enforcement as createEvent — a Club Admin editing
    // their event can't move it to a different city via direct API either.
    let enforcedCityId;
    if (req.user?.role === 'CLUB_ADMIN' && eventExists?.vendor_id) {
      const ownVendor = await Vendor.findOne({ _id: eventExists.vendor_id, is_deleted: false });
      if (ownVendor) enforcedCityId = ownVendor.city;
    }

    const {
      venue_name,
      city_id,
      category_ids,
      start_time,
      end_time,
      address,
      start_date,
      end_date,
      is_multi_day,
      about,
      artists,
      latitude,
      longitude,
      faqs,
      prohibited_items,
      terms_and_conditions,
      existing_gallery_images,
      existing_event_layout_images,
      ticketing_link,
      genre,
      is_recurring,
      recurrence_frequency,
      recurrence_days,
      capacity
    } = req.body;

    if (!eventExists) {
      return apiResponse.notFoundResponse(res, "Event not found");
    }

    const updateData = {};

    /* ================= BASIC FIELDS ================= */

    if (venue_name !== undefined) updateData.venue_name = venue_name;
    if (enforcedCityId !== undefined) updateData.city_id = enforcedCityId;
    else if (city_id !== undefined) updateData.city_id = city_id;
    if (address !== undefined) updateData.address = address;
    if (about !== undefined) updateData.about = about;
    if (ticketing_link !== undefined) updateData.ticketing_link = ticketing_link;
    if (capacity !== undefined) updateData.capacity = capacity;
    if (is_recurring !== undefined) updateData.is_recurring = is_recurring === 'true' || is_recurring === true;
    if (recurrence_frequency !== undefined) updateData.recurrence_frequency = recurrence_frequency;
    if (recurrence_days !== undefined) updateData.recurrence_days = Array.isArray(recurrence_days) ? recurrence_days : (recurrence_days ? JSON.parse(recurrence_days) : []);
    if (genre !== undefined) {
      try {
        const rawGenre = Array.isArray(genre) ? genre : JSON.parse(genre);
        const flatten = (arr) => arr.flatMap(g => {
          if (typeof g === 'string' && g.startsWith('[')) { try { return flatten(JSON.parse(g)); } catch(e) { return []; } }
          return typeof g === 'string' && g ? [g] : [];
        });
        updateData.genre = [...new Set(flatten(rawGenre))];
      } catch(e) { updateData.genre = []; }
    }
    if (latitude !== undefined) updateData.latitude = latitude;
    if (longitude !== undefined) updateData.longitude = longitude;
    if (terms_and_conditions !== undefined)
      updateData.terms_and_conditions = terms_and_conditions;

    if (start_time !== undefined) updateData.start_time = start_time;
    if (end_time !== undefined) updateData.end_time = end_time;

    /* ================= CATEGORY ================= */

    if (category_ids !== undefined) {
      try {
        let parsedCategoryIds = JSON.parse(category_ids);
        if (!Array.isArray(parsedCategoryIds)) {
          parsedCategoryIds = [parsedCategoryIds];
        }

        const categories = await Category.find({
          _id: { $in: parsedCategoryIds },
          is_deleted: false
        });

        if (categories.length !== parsedCategoryIds.length) {
          return apiResponse.badRequest(res, "Some categories not found");
        }

        updateData.category_ids = parsedCategoryIds;
      } catch (error) {
        return apiResponse.badRequest(res, "Invalid category format");
      }
    }

    /* ================= TERMS & CONDITIONS ================= */

    if (terms_and_conditions !== undefined) {
      try {
        const temp =
          typeof terms_and_conditions === "string"
            ? JSON.parse(terms_and_conditions)
            : terms_and_conditions;

        let parsedTerms = [];

        if (!Array.isArray(temp)) {
          parsedTerms = [{ item: temp }];
        } else {
          parsedTerms = temp.map((item) => {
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
        }

        updateData.terms_and_conditions = parsedTerms;

      } catch (error) {
        return apiResponse.badRequest(res, "Invalid terms and conditions format");
      }
    }

    /* ================= ARTISTS ================= */

    if (artists !== undefined) {
      try {
        let parsedArtists = JSON.parse(artists);
        if (!Array.isArray(parsedArtists)) {
          parsedArtists = [parsedArtists];
        }

        const artistImages =
          req.files?.artist_images?.map((f) => f.filename) || [];

        parsedArtists = parsedArtists.map((artist, index) => ({
          name: artist.name || "",
          title: artist.title || "",
          subtitle: artist.subtitle || "",
          image:
            artistImages[index] ||
            artist.image ||
            eventExists.artists?.[index]?.image ||
            ""
        }));

        updateData.artists = parsedArtists;
      } catch (error) {
        return apiResponse.badRequest(res, "Invalid artists format");
      }
    }

    /* ================= FAQ ================= */

    if (faqs !== undefined) {
      try {
        let parsedFaqs = JSON.parse(faqs);
        if (!Array.isArray(parsedFaqs)) {
          parsedFaqs = [parsedFaqs];
        }

        updateData.faqs = parsedFaqs.map((f) => ({
          question: f.question || "",
          answer: f.answer || ""
        }));
      } catch (error) {
        return apiResponse.badRequest(res, "Invalid FAQ format");
      }
    }

    /* ================= PROHIBITED ITEMS ================= */

    if (prohibited_items !== undefined) {
      try {
        let parsedItems = JSON.parse(prohibited_items);
        if (!Array.isArray(parsedItems)) {
          parsedItems = [parsedItems];
        }

        updateData.prohibited_items = parsedItems.map((item) => ({
          item: item.item || item || ""
        }));
      } catch (error) {
        return apiResponse.badRequest(res, "Invalid prohibited items format");
      }
    }

    /* ================= DATE LOGIC ================= */

    let newStartDate =
      start_date !== undefined ? start_date : eventExists.start_date;

    let multiDay =
      is_multi_day !== undefined
        ? is_multi_day === "true" || is_multi_day === true
        : eventExists.is_multi_day;

    let finalEndDate = newStartDate;

    if (multiDay) {
      const newEndDate =
        end_date !== undefined ? end_date : eventExists.end_date;

      if (!newEndDate) {
        return apiResponse.badRequest(res, "End date required for multi-day event");
      }

      if (newEndDate < newStartDate) {
        return apiResponse.badRequest(res, "End date cannot be before start date");
      }

      finalEndDate = newEndDate;
    }

    updateData.start_date = newStartDate;
    updateData.end_date = finalEndDate;
    updateData.is_multi_day = multiDay;

    /* ================= VENUE IMAGE ================= */

    if (req.files?.venue_image?.length > 0) {
      updateData.venue_image = req.files.venue_image[0].filename;
    }

    /* ================= GALLERY IMAGES ================= */

    const MAX_GALLERY_IMAGES = 10;

    // ✅ Fix: when existing_gallery_images is explicitly sent (even empty), use it
    // This allows deleting gallery images by sending an empty array
    const existingGallery = existing_gallery_images !== undefined
      ? (existing_gallery_images ? JSON.parse(existing_gallery_images) : [])
      : (eventExists.gallery_images || []);

    const newGallery =
      req.files?.gallery_images?.map((f) => f.filename) || [];

    if (existingGallery.length + newGallery.length > MAX_GALLERY_IMAGES) {
      return apiResponse.badRequest(
        res,
        `Total gallery images cannot exceed ${MAX_GALLERY_IMAGES}`
      );
    }

    updateData.gallery_images = [...existingGallery, ...newGallery];

    /* ================= EVENT LAYOUT IMAGES ================= */

    const existingLayouts =
      existing_event_layout_images
        ? JSON.parse(existing_event_layout_images)
        : eventExists.event_layout_images || [];

    const newLayouts =
      req.files?.event_layout_images?.map((f) => ({
        image_url: f.filename
      })) || [];

    if (newLayouts.length > 0) {
      // 👉 new image aayi → purani sab hatao
      updateData.event_layout_images = newLayouts;
    } else {
      // 👉 new image nahi aayi → existing hi rakho
      updateData.event_layout_images =
        existing_event_layout_images
          ? JSON.parse(existing_event_layout_images)
          : eventExists.event_layout_images || [];
    }

    /* ================= UPDATE ================= */

    const updatedEvent = await Event.findOneAndUpdate(
      { _id: id },
      updateData,
      { new: true }
    );

    return apiResponse.ok(res, updatedEvent, "Event updated successfully");

  } catch (error) {
    console.error("Update event error:", error);
    return apiResponse.serverError(res, "Server error", error.message);
  }
};

// ---------------- GET ALL EVENTS --------------------
const getAllEvents = async (req, res) => {
  try {
    // FIXED: only ever scoped by req.vendor._id (set by direct vendor
    // login), never by the Admin-dashboard login path — which is how
    // every CLUB_ADMIN/EVENT_ADMIN actually authenticates. That left this
    // query completely unscoped for them: { is_deleted: false } with no
    // vendor_id filter at all, so every organisation's events were
    // returned to every logged-in admin regardless of role. ownershipFilter
    // already handles both auth paths correctly (used elsewhere in this
    // same file, e.g. updateEvent) — just wasn't applied here.
    const query = { is_deleted: false, ...(await eventOwnershipFilter(req)) };

    const events = await Event.find(query)
      .populate("category_ids", "category_name")
      .populate("city_id", "city_name")
      .sort({ createdAt: -1 });

    // ✅ Add follower counts from EventLike
    const { EventLike } = await import('../../model/index.js').then(m => m);
    const eventLikes = await EventLike.aggregate([
      { $match: { is_liked: true } },
      { $group: { _id: '$event_id', count: { $sum: 1 } } }
    ]);
    const likeMap = {};
    eventLikes.forEach(l => { likeMap[String(l._id)] = l.count; });

    // vendor_id's schema ref only points at Vendor, but createEvent/updateEvent
    // both accept a Venue's ObjectId there too (see the "venueExists" fallback
    // in createEvent) — a real schema/logic mismatch. Mongoose's .populate()
    // can only check one collection, so it was never added here at all,
    // leaving vendor_id as an unresolved raw id on every single event. Resolve
    // it manually against both collections instead of trusting one populate.
    const uniqueVendorIds = [...new Set(events.map(e => String(e.vendor_id)).filter(Boolean))];
    const [vendorMatches, venueMatches] = await Promise.all([
      Vendor.find({ _id: { $in: uniqueVendorIds } }).select("name").lean(),
      Venue.find({ _id: { $in: uniqueVendorIds } }).select("venue_name").lean(),
    ]);
    const vendorNameMap = {};
    vendorMatches.forEach(v => { vendorNameMap[String(v._id)] = v.name; });
    venueMatches.forEach(v => { vendorNameMap[String(v._id)] = v.venue_name; });

    const eventsWithFollowers = events.map(e => {
      const obj = e.toObject();
      const vid = String(e.vendor_id || '');
      return {
        ...obj,
        vendor_id: vendorNameMap[vid] ? { _id: vid, name: vendorNameMap[vid] } : obj.vendor_id,
        follower_count: likeMap[String(e._id)] || 0,
      };
    });

    return apiResponse.ok(res, eventsWithFollowers, "Success");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};



const getEventById = async (req, res) => {
  try {
    let query = {
      _id: req.params.id,
      is_deleted: false
    };

    if (req.vendor) {
      query.vendor_id = req.vendor._id;
    }

    const event = await Event.findOne(query)
      .populate("category_ids", "category_name")
      .lean();

    if (!event) {
      return apiResponse.notFoundResponse(res, "Event not found");
    }

    const responseData = {
      _id: event._id,
      vendor_id: event.vendor_id,

      venue_name: event.venue_name || "",
      venue_image: event.venue_image || "",

      category_ids: event.category_ids || [],

      start_time: event.start_time || "",
      end_time: event.end_time || "",

      start_date: event.start_date || "",
      end_date: event.end_date || "",

      is_multi_day: event.is_multi_day || false,

      address: event.address || "",

      latitude: event.latitude ?? null,
      longitude: event.longitude ?? null,

      about: event.about || "",

      gallery_images: event.gallery_images || [],

      artists: event.artists || [],

      // ✅ NEW FIELDS
      event_layout_images: event.event_layout_images || [],
      terms_and_conditions: event.terms_and_conditions || "",
      faqs: event.faqs || [],
      prohibited_items: event.prohibited_items || [],

      is_active: event.is_active ?? true,
      is_deleted: event.is_deleted ?? false,

      createdAt: event.createdAt,
      updatedAt: event.updatedAt
    };

    return apiResponse.ok(res, responseData, "Event details fetched successfully");
  } catch (error) {
    console.error("Get event by id error:", error);
    return apiResponse.serverError(res, "Server error", error.message);
  }
};


// ---------------- DELETE EVENT --------------------
const deleteEvent = async (req, res) => {
  try {
    // Vendors can only delete their own events; admins can delete any event.
    // Main admins: any; club / event admins and vendors: only their own.
    // FIXED (Point 14 follow-up): same reasoning as updateEvent/getAllEvents
    // above — an Event Organizer's own events may have vendor_id set to a
    // real club, not their own account, since Point 14.
    const lookupFilter = { _id: req.params.id, ...(await eventOwnershipFilter(req)) };

    const deletedEvent = await Event.findOneAndUpdate(
      lookupFilter,
      { is_deleted: true },
      { new: true }
    );

    if (!deletedEvent) {
      return apiResponse.notFoundResponse(res, "Event not found");
    }

    return apiResponse.ok(res, deletedEvent, "Event deleted");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};

/* ================= FEATURE EVENT =================
   Was completely unbuilt server-side — the dashboard's "Featured" button
   called POST /events/feature, which had no route at all. Sets
   is_featured + an expiry (featured_until) based on the requested
   duration, and an optional city scope. */
const featureEvent = async (req, res) => {
  try {
    // Featuring puts a club at the top of the app - main admins only.
    if (!isMainAdmin(req)) return apiResponse.forbidden(res, messages.FORBIDDEN);
    const { id } = req.params;
    const { duration, city } = req.body;

    const days = Math.max(1, Math.min(30, Number(duration) || 7)); // matches the "MAX 30 DAYS" cap already shown in the UI
    const featured_until = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    const event = await Event.findOneAndUpdate(
      { _id: id, is_deleted: false },
      { is_featured: true, featured_until, featured_city: city && city !== 'all' ? city : null },
      { new: true }
    );

    if (!event) return apiResponse.notFoundResponse(res, "Event not found");
    return apiResponse.ok(res, event, "Event featured successfully");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};

const unfeatureEvent = async (req, res) => {
  try {
    // Featuring puts a club at the top of the app - main admins only.
    if (!isMainAdmin(req)) return apiResponse.forbidden(res, messages.FORBIDDEN);
    const { id } = req.params;
    const event = await Event.findOneAndUpdate(
      { _id: id, is_deleted: false },
      { is_featured: false, featured_until: null, featured_city: null },
      { new: true }
    );
    if (!event) return apiResponse.notFoundResponse(res, "Event not found");
    return apiResponse.ok(res, event, "Event unfeatured successfully");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};

// GET /events/featured — real list of currently-featured events (only
// those whose featured_until hasn't already passed), for the "Featured"
// tab to actually show a list, instead of only offering a way to feature
// a new one.
const getFeaturedEvents = async (req, res) => {
  try {
    const events = await Event.find({
      is_deleted: false,
      is_featured: true,
      $or: [{ featured_until: null }, { featured_until: { $gte: new Date() } }],
    })
      .populate("category_ids", "category_name")
      .populate("city_id", "city_name")
      .sort({ featured_until: 1 });

    return apiResponse.ok(res, events, "Featured events fetched successfully");
  } catch (error) {
    return apiResponse.serverError(res, "Server error", error.message);
  }
};

const getPendingEvents = async (req, res) => {
    try {
        // SECURITY FIX: this endpoint had no role check at all — any
        // authenticated CLUB_ADMIN/EVENT_ADMIN could see every other
        // organisation's pending events, not just their own. This queue
        // is for Super Admin review only.
        if (!isMainAdmin(req)) {
            return apiResponse.forbidden(res, "Only Super Admin can view pending events");
        }
        // FIXED (Normal Admin 3, Point 2): city_id was never populated
        // here, unlike getAllEvents — it arrived as a raw ObjectId string,
        // so the admin dashboard's e.city_id?.city_name check always fell
        // through to "Not set" for every pending event, regardless of
        // whether a real city was actually set.
        const events = await Event.find({ status: 'PENDING', is_deleted: false })
            .populate('vendor_id', 'name')
            .populate('category_ids', 'category_name')
            .populate('city_id', 'city_name')
            .sort({ createdAt: -1 })
            .lean();
        return apiResponse.ok(res, events, "Pending events fetched");
    } catch (err) {
        return apiResponse.serverError(res, "Server error", err.message);
    }
};

// Feature request: cancel an event. Super Admin or the event's own
// Club/Event Admin can cancel — checked via manageableVendorIds, the same
// ownership utility used elsewhere in this file. A cancelled event is set
// is_active: false (hiding it from the public app feed, same mechanism
// already used for pending/rejected events) while staying visible in the
// dashboard with a Cancelled badge, for records. Requires a short reason.
const cancelEvent = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    if (!reason || !reason.trim()) {
      return apiResponse.badRequest(res, "A reason is required to cancel this event");
    }
    const event = await Event.findById(id);
    if (!event) return apiResponse.notFoundResponse(res, "Event not found");

    // FIXED (Final Admin Update, Point 1A): checked only vendor_id, same
    // assumption as the other ownership checks fixed earlier for
    // createEvent/updateEvent/getAllEvents/deleteEvent — since Point 14,
    // an Event Organizer's own events have vendor_id set to the real
    // club they're hosted at, not the organiser's own account, so this
    // always returned FORBIDDEN for any event an organiser created after
    // that change. Matches on organizer_vendor_id too, same as
    // eventOwnershipFilter.
    if (!isMainAdmin(req)) {
      const allowed = await manageableVendorIds(req);
      const eventVendorId = String(event.vendor_id || '');
      const organizerVendorId = String(event.organizer_vendor_id || '');
      const isOwned = allowed && (allowed.map(String).includes(eventVendorId) || allowed.map(String).includes(organizerVendorId));
      if (!isOwned) {
        return apiResponse.forbidden(res, "You can only cancel your own events");
      }
    }

    event.status = 'CANCELLED';
    event.is_active = false;
    event.cancellation_reason = reason.trim();
    await event.save();
    return apiResponse.ok(res, {}, "Event cancelled");
  } catch (err) {
    console.error(err);
    return apiResponse.serverError(res, "Server error", err.message);
  }
};

const approveEvent = async (req, res) => {
    try {
        // SECURITY FIX: same gap as getPendingEvents — any authenticated
        // Club/Event Admin could approve or reject another organisation's
        // event submission. Super Admin only.
        if (!isMainAdmin(req)) {
            return apiResponse.forbidden(res, "Only Super Admin can approve or reject events");
        }
        const { id } = req.params;
        const { action } = req.body;
        const event = await Event.findById(id);
        if (!event) return apiResponse.notFoundResponse(res, "Event not found");
        if (action === 'approve') {
            event.is_active = true;
            event.status = 'ACTIVE';
        } else {
            event.is_active = false;
            event.status = 'REJECTED';
        }
        await event.save();
        return apiResponse.ok(res, {}, `Event ${action}d successfully`);
    } catch (err) {
        return apiResponse.serverError(res, "Server error", err.message);
    }
};

export default {
  createEvent,
  getAllEvents,
  getEventById,
  updateEvent,
  deleteEvent,
  featureEvent,
  unfeatureEvent,
  getFeaturedEvents,
  getPendingEvents,
  approveEvent,
  cancelEvent,
};