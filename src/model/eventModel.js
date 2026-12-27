import mongoose from "mongoose";
import helper from "../utility/helper.js"

const EventSchema = new mongoose.Schema(
  {
    capacity: { type: Number, default: null },
    vendor_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      required: true
    },

    // FIXED (Event Organizer Admin, Point 14 follow-up): before Point 14,
    // vendor_id doubled as both "which club/venue this event is at" and
    // "which event-organizer account created it" — an Event Organizer
    // could only ever pick their own account here, so the two concepts
    // were accidentally the same value. Point 14 let organizers pick a
    // real partner club as the venue instead, which is what vendor_id is
    // actually meant to represent, but broke ownership: manageableVendorIds
    // only ever contains an organizer's own vendor id, so a newly-created
    // event (vendor_id = the real club, not their own account) could no
    // longer be found as "my event" — createEvent's own ownership check
    // would reject the request outright, and any that got through would
    // vanish from the organizer's own Events list and Overview. This field
    // tracks the actual organizer separately from the venue, so ownership
    // can be checked correctly regardless of which club the event is at.
    organizer_vendor_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      default: null,
    },

    venue_name: { type: String, required: true, trim: true },
    venue_image: { type: String, required: true },

    city_id: { type: mongoose.Schema.Types.ObjectId, ref: "City" },

    category_ids: [
      { type: mongoose.Schema.Types.ObjectId, ref: "Category", required: true }
    ],

    start_time: { type: String, required: true },
    end_time: { type: String, required: true },
    address: { type: String, required: true },

    latitude: { type: Number },
    longitude: { type: Number },

    start_date: { type: String, required: true },
    end_date: { type: String, required: true },
    is_multi_day: { type: Boolean, default: false },
    about: { type: String, default: "" },
  ticketing_link: { type: String, default: "" },
  genre: [{ type: String }],
  is_recurring: { type: Boolean, default: false },
  recurrence_frequency: { type: String, default: 'weekly' },
  recurrence_days: [{ type: String }],

    gallery_images: [{ type: String, required: true }],

    /* ================= ARTISTS (MULTIPLE) ================= */
    artists: [
      {
        name: { type: String, required: true },
        title: { type: String },        // DJ / Singer
        subtitle: { type: String },     // Bollywood / Techno
        image: { type: String }
      }
    ],

    is_active: { type: Boolean, default: true },
    // Missing from this schema entirely — createEvent/getPendingEvents
    // both read/write it, but Mongoose silently drops any field not
    // defined here, so every CLUB_ADMIN/EVENT_ADMIN event was created
    // with is_active correctly false but status never actually saved,
    // making it invisible to the Pending Events approval query.
    status: { type: String, enum: ['PENDING', 'ACTIVE', 'REJECTED', 'CANCELLED'], default: 'ACTIVE' },
    cancellation_reason: { type: String, default: null },
    is_deleted: { type: Boolean, default: false },

    // Featured Events — was never actually backed by any field on this
    // model; the admin dashboard's "Featured" button called a `/events/feature`
    // endpoint that didn't exist. featured_city is optional — null means
    // featured everywhere, a city name scopes it to just that city's feed.
    is_featured: { type: Boolean, default: false },
    featured_until: { type: Date, default: null },
    featured_city: { type: String, default: null },

    // New fields for additional event information

    // Event Layout Images
    event_layout_images: [{
      image_url: {
        type: String,
        required: true
      }
    }],

    // Terms & Conditions
    // terms_and_conditions: {
    //   type: String,
    //   default: ''
    // },

    // Terms & Conditions
    terms_and_conditions: [{
      item: { type: String, default: '' }
    }],

    // Frequently Asked Questions
    faqs: [{
      question: {
        type: String,
        required: true
      },
      answer: {
        type: String,
        required: true
      }
    }],

    // Prohibited Items
    prohibited_items: [{
      item: {
        type: String,
      }
    }],

  },
  { timestamps: true }
);

EventSchema.post("find", function (docs) {
  docs.forEach(doc => {
    doc.createdAt = helper.dataHelper(doc.createdAt);
  });
});

EventSchema.post("findOne", function (doc) {
  if (doc) {
    doc.createdAt = helper.dataHelper(doc.createdAt);
  }
});

const Event = mongoose.model("Event", EventSchema);


export default Event;