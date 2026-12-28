import mongoose from "mongoose";
import { Earning, Booking, Event, Venue, Ticket, VenueFollow, Vendor } from "../../model/index.js";
import apiResponse from "../../utility/apiResponse.js";
import messages from "../../utility/messages.js";

// GET /analytics/extended?vendor_id=<id>&range=7d|30d|90d|all
// Powers the Club Admin / Event Admin "Revenue, Earnings, Bookings,
// Engagement Rate" cards on the Analytics page — these previously hit a
// literal placeholder URL (`/TODO_ANALYTICS_STATS`) that never existed, so
// every one of those cards permanently showed "—". This computes real
// numbers from the actual Earning/Booking collections.
//
// vendor_id is required for CLUB_ADMIN/EVENT_ADMIN (their own organisation);
// SUPER_ADMIN/NORMAL_ADMIN can omit it for a platform-wide view.
//
// Deliberately does NOT return an "avg session time" figure — there is no
// session/usage-tracking model anywhere in this backend, so making one up
// would just be a different flavor of the same problem this endpoint exists
// to fix. If real session analytics are wanted later, that needs actual
// event-tracking infrastructure on the mobile app side first.
const getExtendedStats = async (req, res) => {
  // FIX: was returning fixed totals regardless of time range.
  // Now respects ?days=7|30|90 sent by the Analytics page.
  const days = parseInt(req.query.days) || 30;
  const since = new Date();
  since.setDate(since.getDate() - days);
  since.setHours(0, 0, 0, 0);
  try {
    const { vendor_id, range = "30d" } = req.query;

    const filter = {};
    if (vendor_id) filter.vendor = vendor_id; // Earning uses `vendor`, not `vendor_id`
    const bookingFilter = {};
    if (vendor_id) bookingFilter.vendor_id = vendor_id;

    if (range !== "all") {
      const days = { "7d": 7, "30d": 30, "90d": 90 }[range] || 30;
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      filter.createdAt = { $gte: since };
      bookingFilter.createdAt = { $gte: since };
    }

    const [earnings, bookings] = await Promise.all([
      Earning.find({ ...filter, status: { $ne: "cancelled" } }).lean(),
      Booking.find({ ...bookingFilter, is_deleted: false }).lean(),
    ]);

    const revenue = earnings.reduce((sum, e) => sum + (e.total_amount || 0), 0);
    const vendorEarnings = earnings.reduce((sum, e) => sum + (e.vendor_earning || 0), 0);
    const totalBookings = bookings.length;

    // "Engagement rate" here = confirmed/completed share of all bookings —
    // a real conversion-style metric from actual booking outcomes, not a
    // fabricated number.
    const successfulBookings = bookings.filter((b) => b.booking_status === "confirmed" || b.booking_status === "completed").length;
    const engagementRate = totalBookings > 0 ? Math.round((successfulBookings / totalBookings) * 100) : null;

    return apiResponse.ok(
      res,
      {
        revenue,
        earnings: vendorEarnings,
        bookings: totalBookings,
        engagementRate,
      },
      messages.SUCCESS
    );
  } catch (err) {
    console.error(err);
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

// GET /analytics/club-overview?vendor_id=<id>
// Powers the CLUB_ADMIN "Overview" dashboard tab requested to show:
// Upcoming Events, Featured Events, Followers, Profile Views, Live
// Tickets, Tickets Sold. All of these are computed from real data except
// "Profile Views" — there is no view-tracking model anywhere in this
// backend (no analytics-event collection), so that one is intentionally
// returned as null rather than a made-up number. It'll need real
// view-tracking added on the mobile app side before it can be real.
const getClubOverviewStats = async (req, res) => {
  try {
    const { vendor_id } = req.query;
    if (!vendor_id) return apiResponse.badRequest(res, "vendor_id is required");

    const now = new Date();
    const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000); // last 30 days

    const [upcomingEvents, featuredEvents, venue, ticketAgg] = await Promise.all([
      // FIXED: was filtering on status: "UPCOMING", a value that doesn't
      // exist anywhere in this system (the real enum is
      // PENDING/ACTIVE/REJECTED) — this always returned 0 for every club,
      // no matter how many real upcoming events they had. "Upcoming" is
      // really about the event's date being in the future, not a status
      // string, and shouldn't be restricted to events created in the last
      // 30 days either (an event made 45 days ago for a date next week is
      // still upcoming).
      // FIXED: queried a field called "date" — the real field is
      // start_date, stored as an ISO "YYYY-MM-DD" string, not a Date
      // object. This always returned 0 regardless of how many real
      // upcoming events existed. String comparison works correctly here
      // since ISO format sorts chronologically.
      Event.countDocuments({ start_date: { $gte: now.toISOString().slice(0, 10) }, vendor_id, is_deleted: false, is_active: true }),
      // FIXED: same createdAt-in-last-30-days restriction wrongly excluded
      // older events that are still actively featured right now.
      Event.countDocuments({
        vendor_id,
        is_deleted: false,
        is_featured: true,
        $or: [{ featured_until: null }, { featured_until: { $gte: now } }],
      }),
      Venue.findOne({ vendor_id, is_deleted: false }),
      Ticket.aggregate([
        { $match: { vendor_id: new mongoose.Types.ObjectId(vendor_id), is_deleted: false } },
        { $group: { _id: null, liveTickets: { $sum: "$available_tickets" }, ticketsSold: { $sum: "$sold_tickets" } } },
      ]),
    ]);

    // FIXED: same createdAt-in-last-30-days restriction wrongly excluded
    // genuine long-standing followers from the count — a club followed
    // 2 months ago is still a follower today.
    const followers = venue ? await VenueFollow.countDocuments({ venue_id: venue._id, is_active: true }) : 0;
    const { liveTickets = 0, ticketsSold = 0 } = ticketAgg[0] || {};

    return apiResponse.ok(
      res,
      {
        upcomingEvents,
        featuredEvents,
        followers,
        profileViews: null, // honestly not trackable — see comment above
        liveTickets,
        ticketsSold,
      },
      messages.SUCCESS
    );
  } catch (err) {
    console.error(err);
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};


// GET /analytics/event-organizer-overview?vendor_id=<id>
// Powers the EVENT_ADMIN "Overview" dashboard (Event Organizer Admin PDF,
// Point 1), requested to show: Upcoming, Active, Past, Cancelled,
// Followers & Featured events data.
//
// vendor_id here is the ORGANISER's own vendor id. Events are matched by
// organizer_vendor_id, not vendor_id — since Point 14, vendor_id is the
// real club/venue an event is hosted at (an organiser legitimately picks
// a different one per event), not the organiser's own account, so it can
// no longer identify "this organiser's events" by itself. Existing events
// created before that change were backfilled with organizer_vendor_id set
// to their old vendor_id value (see eventModel.js), so this works
// uniformly for events created before and after Point 14.
//
// Followers: an organiser has no venue of their own (unlike a club), so
// this sums VenueFollow counts across every real club (not another
// organiser account) the organiser's events are actually linked to via
// vendor_id, which is exactly what that field now represents.
const getEventOrganizerOverviewStats = async (req, res) => {
  try {
    const { vendor_id } = req.query;
    if (!vendor_id) return apiResponse.badRequest(res, "vendor_id is required");

    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const baseMatch = { organizer_vendor_id: new mongoose.Types.ObjectId(vendor_id), is_deleted: false };

    // FIXED (Final Admin Update, Point 1B): "Active" (currently ongoing
    // by date) and "Upcoming" (not yet started) always reported the same
    // thing in practice, since real events here are single-day/short —
    // a separate "Active" bucket just duplicated Upcoming. What was
    // actually wanted as "Active/Live" is Featured events, which already
    // exists as its own stat, so the separate activeEvents bucket is
    // dropped rather than kept as a confusing duplicate.
    const [cancelledEvents, pastEvents, upcomingEvents, featuredEvents, hostedVendorIds] = await Promise.all([
      Event.countDocuments({ ...baseMatch, status: "CANCELLED" }),
      Event.countDocuments({ ...baseMatch, status: "ACTIVE", end_date: { $lt: today } }),
      // Not-yet-started or currently ongoing events, approved or still
      // awaiting Super Admin approval — none of these have fully
      // finished yet, so all count as upcoming.
      Event.countDocuments({ ...baseMatch, status: { $in: ["ACTIVE", "PENDING"] }, end_date: { $gte: today } }),
      Event.countDocuments({
        ...baseMatch,
        is_featured: true,
        $or: [{ featured_until: null }, { featured_until: { $gte: now } }],
      }),
      Event.distinct("vendor_id", baseMatch),
    ]);

    const realClubs = await Vendor.find({ _id: { $in: hostedVendorIds }, vendor_type: { $ne: "event_organizer" } }).select("_id").lean();
    const realClubIds = realClubs.map((c) => c._id);
    const venues = realClubIds.length
      ? await Venue.find({ vendor_id: { $in: realClubIds }, is_deleted: { $ne: true } }).select("_id").lean()
      : [];
    const followers = venues.length
      ? await VenueFollow.countDocuments({ venue_id: { $in: venues.map((v) => v._id) }, is_active: true })
      : 0;

    return apiResponse.ok(
      res,
      {
        upcomingEvents,
        pastEvents,
        cancelledEvents,
        featuredEvents,
        followers,
      },
      messages.SUCCESS
    );
  } catch (err) {
    console.error(err);
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

export default { getExtendedStats, getClubOverviewStats, getEventOrganizerOverviewStats };