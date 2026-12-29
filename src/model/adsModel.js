import mongoose from "mongoose";
import helper from "../utility/helper.js"

const AdSchema = new mongoose.Schema(
    {

        // ad_title: {
        //     type: String,
        // },
        ad_name: {
            type: String,
            trim: true,
            default: null,
        },
        ad_image: {
            type: String,
            required: true,
        },
        ad_video: {
            type: String,
            default: null,
        },
        video_width: {
            type: Number,
            default: null,
        },
        video_height: {
            type: Number,
            default: null,
        },
        link_url: {
            type: String,
            default: null,
        },
        target_city: {
            type: String,
            default: 'ALL',
        },
        start_date: {
            type: Date,
            default: null,
        },
        expiry_date: {
            type: Date, // ✅ new field
        },
        // Final Admin Update, Module 4, Point D: how long the ad stays on
        // screen per view when shown in the app (distinct from
        // start_date/expiry_date, which are the campaign's calendar
        // range). Manually settable from the admin's Schedule section.
        display_duration_seconds: {
            type: Number,
            default: 5,
        },
        is_deleted: {
            type: Boolean,
            default: false
        },

        // Ad analytics — was completely untracked: ads were injected into
        // feeds but nothing recorded how often they were shown or tapped.
        impressions_count: {
            type: Number,
            default: 0,
        },
        clicks_count: {
            type: Number,
            default: 0,
        },
        last_impression_at: {
            type: Date,
            default: null,
        },
        last_click_at: {
            type: Date,
            default: null,
        },
    },
    {
        timestamps: true
    }
);

AdSchema.post("find", function (docs) {
    docs.forEach(doc => {
        doc.createdAt = helper.dataHelper(doc.createdAt);
    });
});

AdSchema.post("findOne", function (doc) {
    if (doc) {
        doc.createdAt = helper.dataHelper(doc.createdAt);
    }
});

const Ads = mongoose.model("Ads", AdSchema);
export default Ads;