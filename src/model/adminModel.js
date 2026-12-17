import mongoose from "mongoose";const adminSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    profile_image: {
      type: String,
      default: "",
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      required: true,    },
    role: {
      type: String,
      enum: [
        "SUPER_ADMIN",
        "NORMAL_ADMIN",
        "CLUB_ADMIN",
        "EVENT_ADMIN"
      ],
      default: "NORMAL_ADMIN",
    },
    phone_number: {
      type: String,
      default: ''
    },
    organisation: {
      type: String,
      default: "",
    },
    // The real link between an admin account and the vendor they manage.
    // organisation (name-string matching) predates this and is kept as a
    // display field + fallback for any admin not yet linked by ID, but all
    // new ownership checks should use this instead — see claimVendor,
    // isVendorClaimed, manageableVendorIds.
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      default: null,
    },
    status: {
      type: String,
      default: "ACTIVE",
    },
    is_active: {
      type: Boolean,
      default: true,
    },
    is_deleted: {
      type: Boolean,
      default: false,
    },
    reset_token_used: {
      type: Boolean,
      default: false,
    },
    // NEW: real TOTP-based 2FA support. two_factor_secret only ever gets
    // set once two_factor_enabled is confirmed true (i.e. after the admin
    // has verified they can actually generate a valid code) — a secret
    // existing without the enabled flag means setup was started but never
    // completed, and login should not require a code in that case.
    two_factor_enabled: {
      type: Boolean,
      default: false,
    },
    two_factor_secret: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);
const Admin = mongoose.model("Admin", adminSchema);
export default Admin;