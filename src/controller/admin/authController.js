/** @format */

import bcrypt from "bcryptjs";
import jwtt from "../../utility/generateToken.js";
import apiResponse from "../../utility/apiResponse.js";
import messages from "../../utility/messages.js";
import helper from "../../utility/helper.js";
import sendmail from "../../utility/sendmail.js";
import jwt from "jsonwebtoken";
import totp from "../../utility/totp.js";

import dotenv from "dotenv";
dotenv.config();
import { Admin, Booking, Faq, Contact, User, Vendor, Earning, withdraw, Service, Event, Coupon } from "../../model/index.js";



// Admin Login
const loginAdmin = async (req, res) => {
  try {
    const { email, password } = req.body;

    // 1️⃣ Validate fields
    if (!email || !password) {
      return apiResponse.badRequest(res, "Email and password are required");
    }

    // 2️⃣ Check if admin exists
    const admin = await Admin.findOne({ email });
    if (!admin) {
      return apiResponse.unauthorized(res, "Invalid email or password");
    }

    // 3️⃣ Compare hashed password
    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) {
      return apiResponse.unauthorized(res, "Invalid email or password");
    }
    if (admin.is_deleted === true) {
      return apiResponse.unauthorized(res, "Invalid email or password");
    }
    if (admin.is_active === false) {
      // CLUB_ADMIN/EVENT_ADMIN accounts land here while waiting for first
      // Super Admin approval (see organiser-requests) — "disabled" reads
      // as alarming/punitive for someone who just signed up and is
      // legitimately waiting their turn, not someone who did something
      // wrong. Other roles getting is_active: false is a deliberate,
      // separate deactivation, so keep the stronger wording for those.
      if (["CLUB_ADMIN", "EVENT_ADMIN"].includes(admin.role)) {
        return apiResponse.unauthorized(res, "Your account is pending approval. You'll be notified once a Super Admin reviews it.");
      }
      return apiResponse.unauthorized(res, "This admin account has been disabled.");
    }

    // NEW: if this admin has 2FA enabled, don't issue the real session
    // token yet — issue a short-lived "pending" token instead (5 minute
    // expiry, distinct purpose from the real session token so it can't
    // be used to access anything else) and ask the frontend to collect a
    // TOTP code, which gets submitted to verifyTwoFactorLogin below.
    if (admin.two_factor_enabled) {
      const pendingToken = jwt.sign(
        { adminId: admin._id, purpose: "2fa_pending" },
        process.env.JWT_SECRET,
        { expiresIn: "5m" }
      );
      return apiResponse.ok(
        res,
        { requires_2fa: true, pending_token: pendingToken },
        "Enter your two-factor authentication code"
      );
    }

    // 4️⃣ Generate JWT
    const token = jwtt.generateToken(admin._id, "admin");

    // ISSUE 13/27 FIX: include vendorId so the frontend can do
    // ID-based vendor lookups instead of fragile name-string matching.
    // Only relevant for CLUB_ADMIN / EVENT_ADMIN accounts that have
    // completed onboarding (organisation is set).
    let vendorId = null;
    if (admin.organisation && (admin.role === 'CLUB_ADMIN' || admin.role === 'EVENT_ADMIN')) {
      const linked = await Vendor.findOne(
        { name: admin.organisation, is_deleted: { $ne: true } },
        { _id: 1 }
      ).lean();
      if (linked) vendorId = linked._id;
    }

return apiResponse.ok(
  res,
  {
    token,
    email: admin.email,
    _id: admin._id,
    name: admin.name,
    role: admin.role,
    organisation: admin.organisation,
    vendorId,
    avatar: admin.profile_image || null,
    // FIXED (Final Admin Update, Point 1I): Contact Number in Account
    // Settings had no way to even show the saved value, since the
    // session's own user object never carried it in the first place.
    phone_number: admin.phone_number || '',
  },
  "Login successful"
);

  } catch (err) {
    return apiResponse.serverError(res, "Server error", err.message);
  }
};

// NEW: public self-serve registration for prospective Club/Event
// organisers. Unlike createAdmin (Super Admin only, in
// adminManagementController.js), this has no adminauth requirement —
// it's the entry point for someone who doesn't have an account yet at
// all. Deliberately restricted to CLUB_ADMIN/EVENT_ADMIN only: this
// must never be usable to mint a SUPER_ADMIN or NORMAL_ADMIN account.
// The account this creates has no `organisation` set yet, so after
// logging in with the token returned here, the existing frontend
// ProtectedRoute logic already routes them straight into
// /club-onboarding or /event-onboarding to finish setup — same as the
// Super-Admin-invited path, just without needing an invite first.
const registerOrganiser = async (req, res) => {
  try {
    const { name, email, password, role, phone_number } = req.body;

    if (!name || !email || !password || !role) {
      return apiResponse.badRequest(res, "Name, email, password, and role are required");
    }

    const allowedRoles = ["CLUB_ADMIN", "EVENT_ADMIN"];
    if (!allowedRoles.includes(role)) {
      return apiResponse.badRequest(res, "Role must be CLUB_ADMIN or EVENT_ADMIN");
    }

    // ISSUE 9 (partial) FIX: enforce same policy as frontend passwordPolicy.ts
    const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).+$/;
    if (password.length < 8) {
      return apiResponse.badRequest(res, "Password must be at least 8 characters");
    }
    if (!PASSWORD_REGEX.test(password)) {
      return apiResponse.badRequest(res, "Password must contain an uppercase letter, a lowercase letter, and a number");
    }

    const cleanEmail = email.toLowerCase().trim();
    const existing = await Admin.findOne({ email: cleanEmail, is_deleted: { $ne: true } });
    if (existing) {
      return apiResponse.badRequest(res, "An account with this email already exists");
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const admin = await Admin.create({
      name: name.trim(),
      email: cleanEmail,
      password: hashedPassword,
      role,
      phone_number: phone_number || '',
      // ✅ CLUB_ADMIN and EVENT_ADMIN need SA approval before they can log in
      is_active: !['CLUB_ADMIN', 'EVENT_ADMIN'].includes(role),
    });

    const token = jwtt.generateToken(admin._id, "admin");

    // ISSUE 13/27 FIX: vendorId is null at registration (no vendor yet —
    // onboarding hasn't happened). Frontend ProtectedRoute will redirect to
    // onboarding, which creates the vendor and updates organisation.
    return apiResponse.ok(
      res,
      {
        token,
        email: admin.email,
        _id: admin._id,
        name: admin.name,
        role: admin.role,
        organisation: admin.organisation,
        phone_number: admin.phone_number || '',
        vendorId: null,
      },
      "Account created successfully"
    );
  } catch (err) {
    if (err?.code === 11000) {
      return apiResponse.badRequest(res, "An account with this email already exists");
    }
    return apiResponse.serverError(res, "Server error", err.message);
  }
};

// NEW: second step of login when 2FA is enabled — takes the pending
// token from loginAdmin above plus the 6-digit code from the admin's
// authenticator app, and issues the real session token on success.
const verifyTwoFactorLogin = async (req, res) => {
  try {
    const { pending_token, code } = req.body;
    if (!pending_token || !code) {
      return apiResponse.badRequest(res, "Pending token and code are required");
    }

    let decoded;
    try {
      decoded = jwt.verify(pending_token, process.env.JWT_SECRET);
    } catch (err) {
      return apiResponse.badRequest(res, "Session expired, please log in again");
    }
    if (decoded.purpose !== "2fa_pending") {
      return apiResponse.badRequest(res, "Invalid session");
    }

    const admin = await Admin.findById(decoded.adminId);
    if (!admin || !admin.two_factor_enabled || !admin.two_factor_secret) {
      return apiResponse.badRequest(res, "Two-factor authentication is not active on this account");
    }

    const isValidCode = totp.verifyCode(admin.two_factor_secret, code);
    if (!isValidCode) {
      return apiResponse.unauthorized(res, "Invalid or expired code");
    }

    const token = jwtt.generateToken(admin._id, "admin");
    // ISSUE 13/27 FIX: include vendorId in 2FA login response too
    let vendorId = null;
    if (admin.organisation && (admin.role === 'CLUB_ADMIN' || admin.role === 'EVENT_ADMIN')) {
      const linked = await Vendor.findOne(
        { name: admin.organisation, is_deleted: { $ne: true } },
        { _id: 1 }
      ).lean();
      if (linked) vendorId = linked._id;
    }
    return apiResponse.ok(
      res,
      {
        token,
        email: admin.email,
        _id: admin._id,
        name: admin.name,
        role: admin.role,
        organisation: admin.organisation,
        vendorId,
        avatar: admin.profile_image || null,
        phone_number: admin.phone_number || '',
      },
      "Login successful"
    );
  } catch (err) {
    return apiResponse.serverError(res, "Server error", err.message);
  }
};

// NEW: begins 2FA setup for the logged-in admin — generates a fresh
// secret and returns it for manual entry into an authenticator app
// (Google Authenticator, Authy, etc. all support typing a secret in
// directly, no QR code needed). Doesn't enable 2FA yet — the secret is
// only saved once confirmSetupTwoFactor verifies the admin can actually
// generate a valid code with it, proving they set it up correctly.
const beginSetupTwoFactor = async (req, res) => {
  try {
    const adminId = req.user.id;
    const admin = await Admin.findById(adminId);
    if (!admin) return apiResponse.notFound(res, messages.NOT_FOUND[0]);

    const secret = totp.generateSecret();
    const otpauthUri = totp.buildOtpAuthUri(secret, admin.email);

    // Stash the pending (not-yet-confirmed) secret so confirmSetupTwoFactor
    // can verify against it. Not marking two_factor_enabled until confirmed.
    admin.two_factor_secret = secret;
    await admin.save();

    return apiResponse.ok(res, { secret, otpauth_uri: otpauthUri }, "Scan or enter this secret in your authenticator app");
  } catch (err) {
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

// NEW: confirms setup by checking a real code from the authenticator app
// against the pending secret, then flips two_factor_enabled on.
const confirmSetupTwoFactor = async (req, res) => {
  try {
    const adminId = req.user.id;
    const { code } = req.body;
    if (!code) return apiResponse.badRequest(res, "Verification code is required");

    const admin = await Admin.findById(adminId);
    if (!admin) return apiResponse.notFound(res, messages.NOT_FOUND[0]);
    if (!admin.two_factor_secret) {
      return apiResponse.badRequest(res, "Start setup first");
    }

    const isValidCode = totp.verifyCode(admin.two_factor_secret, code);
    if (!isValidCode) {
      return apiResponse.unauthorized(res, "Invalid code — check your authenticator app and try again");
    }

    admin.two_factor_enabled = true;
    await admin.save();

    return apiResponse.ok(res, { two_factor_enabled: true }, "Two-factor authentication enabled");
  } catch (err) {
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

// NEW: disables 2FA — requires the current password as confirmation,
// same as changing a password, since this is a real security-relevant
// action.
const disableTwoFactor = async (req, res) => {
  try {
    const adminId = req.user.id;
    const { password } = req.body;
    if (!password) return apiResponse.badRequest(res, "Password is required to disable two-factor authentication");

    const admin = await Admin.findById(adminId);
    if (!admin) return apiResponse.notFound(res, messages.NOT_FOUND[0]);

    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) return apiResponse.unauthorized(res, "Incorrect password");

    admin.two_factor_enabled = false;
    admin.two_factor_secret = null;
    await admin.save();

    return apiResponse.ok(res, { two_factor_enabled: false }, "Two-factor authentication disabled");
  } catch (err) {
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};


// Get Admin Details
const getAdminDetails = async (req, res) => {
  try {
    const adminId = req.user.id;
    const admin = await Admin.findById(adminId).select("-password");

    if (!admin) return apiResponse.notFound(res, messages.NOT_FOUND[0]);

    return apiResponse.ok(res, admin, messages.SUCCESS[0]);
  } catch (err) {
    return apiResponse.serverError(res, messages.SERVER_ERROR[0], err.message);
  }
};
// Admin Update Profile
const updateAdminProfile = async (req, res) => {
  try {
    const adminId = req.user.id; // assuming authMiddleware sets req.user
    const { email, name, phone } = req.body;

    const data = await Admin.findById(adminId);
    if (!data) return apiResponse.notFound(res, messages.NOT_FOUND);

    const updateData = {};

    // ✅ Email Validation (strict format only)
    if (email && email !== data.email) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return apiResponse.badRequest(res, messages.INVALID_EMAIL[0]);
      }
      updateData.email = email;
    }

    if (name && name !== data.name) updateData.name = name;
    // FIXED (Final Admin Update, Point 1I): wrote to a field called
    // "phone", but the real Admin schema field is "phone_number" — this
    // silently did nothing on every save, since Mongoose drops fields
    // not defined in the schema by default.
    if (phone && phone !== data.phone_number) updateData.phone_number = phone;

    // ✅ Image comparison
    if (req.file) {
      if (data.profile_image !== req.file.filename) {
        if (data.profile_image) {
          helper.removeOldImage(data.profile_image);
        }
        updateData.profile_image = req.file.filename;
      }
    }

    // ✅ Check if nothing to update
    if (Object.keys(updateData).length === 0) {
      return apiResponse.ok(res, data, messages.ALREADY_EXIST[0]);
    }

    const updatedAdmin = await Admin.findByIdAndUpdate(
      adminId,
      { $set: updateData },
      { new: true }
    ).select("-password");

    return apiResponse.ok(res, updatedAdmin, messages.PROFILE_UPDATED);
  } catch (err) {
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

const changePassword = async (req, res) => {
  try {
    const adminId = req.user.id; // authMiddleware
    const { oldPassword, newPassword } = req.body;
    // Get admin from DB
    const admin = await Admin.findById(adminId);
    if (!admin) return apiResponse.notFound(res, messages.NOT_FOUND);

    const isMatch = await bcrypt.compare(oldPassword, admin.password);
    if (!isMatch) return apiResponse.unauthorized(res, messages.WRONG_PASS);
    // Check if new password is same as old
    const isSame = await bcrypt.compare(newPassword, admin.password);
    if (isSame) {
      return apiResponse.badRequest(res, messages.NEW_PASSWORD_SAME_AS_OLD);
    }

    // Hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // Update password in DB
    admin.password = hashedPassword;
    await admin.save();

    return apiResponse.ok(res, messages.PASSWORD_CHANGED);
  } catch (err) {
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

// ✅ Admin Forget Password
const adminForgetPassword = async (req, res) => {
  try {
    const { email } = req.body;

    // 1. Admin check — always return success to prevent email enumeration.
    // We still only send the email when the account actually exists.
    const admin = await Admin.findOne({ email });
    if (!admin) {
      // Return the same success message regardless so an attacker
      // cannot tell whether this email belongs to an admin account.
      return apiResponse.ok(res, {}, messages.FORGET_PASSWORD_MAIL_SUCCESSFYLLY);
    }

    admin.reset_token_used = false;
    await admin.save();

    // 2. Create JWT Token (15 min expiry)
    const token = jwt.sign({ adminId: admin._id }, process.env.JWT_SECRET, {
      expiresIn: "15m",
    });

    // 3. Reset link
    // BUG FIX: this was hardcoded to localhost:3000, so every "forgot
    // password" email sent from production pointed admins at their own
    // machine instead of https://hii.life. Matches the working pattern
    // already used for vendor password resets (vendorAuthController.js).
    const resetLink = `${process.env.ADMIN_DASHBOARD_URL || "https://hii.life"}/app/admin/reset-password/${token}`;

    // 4. Prepare email body
    const mailBody = sendmail.mailBodyForgetPassword({
      app_name: "Hii Admin",
      app_logo:
        "https://hii.life/app/server/uploads/hii_dark_logo.png",
      adminName: admin.name,
      adminEmail: admin.email,
      resetLink,
    });

    // 5. Send email
    await sendmail.ForgetPasswordMail(
      admin.email,
      "Reset Your Password",
      mailBody
    );

    return apiResponse.ok(res, messages.FORGET_PASSWORD_MAIL_SUCCESSFYLLY);
  } catch (err) {
    console.error("Forget password error:", err);
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

// ✅ Admin Forget New Password
const adminForgetNewPassword = async (req, res) => {
  try {
    const { newPassword, token } = req.body;

    // 1️⃣ Verify JWT
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
      return apiResponse.badRequest(res, "Token expired or invalid");
    }

    // 2️⃣ Find admin
    const admin = await Admin.findById(decoded.adminId);
    if (!admin) {
      return apiResponse.badRequest(res, messages.ADMIN_NOT_FOUND);
    }

    // 3️⃣ Check if link already used
    if (admin.reset_token_used) {
      return apiResponse.badRequest(
        res,
        "This reset link has already been used."
      );
    }

    // 4️⃣ Prevent same password
    const isSamePassword = await bcrypt.compare(
      newPassword,
      admin.password
    );

    if (isSamePassword) {
      return apiResponse.badRequest(
        res,
        "New password cannot be same as old password"
      );
    }

    // 5️⃣ Hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    admin.password = hashedPassword;

    // 🔥 Mark link as used (ONE TIME ONLY)
    admin.reset_token_used = true;

    await admin.save();

    return apiResponse.ok(res, null, messages.PASSWORD_CHANGED);

  } catch (err) {
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};


// Dashboard Counts
const dashboardCounts = async (req, res) => {
  try {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const endOfDay = new Date();
    endOfDay.setHours(23, 59, 59, 999);

    const [
      totalServices,
      totalUser,
      totalDeleteUser,
      totalFaq,
      totalBooking,
      totalHelpSupport,
      todayBooking,
      totalVendor,
      totalWithdraw,
      totalBroadcast,
      allBookingsForEarning,
      todayBookingsForEarning
    ] = await Promise.all([
      Service.countDocuments({ is_active: true }),

      User.countDocuments({
        is_deleted: false,
        is_profile_completed: true,
        is_verified: true,
      }),

      User.countDocuments({
        is_deleted: true,
        is_profile_completed: true,
        is_verified: true,
      }),

      Faq.countDocuments({ is_active: true }),

      Booking.countDocuments({
        payment_status: "success",
        is_deleted: false
      }),

      Contact.countDocuments({}),

      Booking.countDocuments({
        createdAt: { $gte: startOfDay, $lte: endOfDay },
        payment_status: "success",
        is_deleted: false
      }),

      Vendor.countDocuments({ is_deleted: false }),

      withdraw.countDocuments({}),

      Booking.countDocuments({}), // broadcast proxy

      // ✅ ALL bookings for total earning
      Booking.find({
        payment_status: "success",
        booking_status: { $in: ["confirmed", "completed"] },
        is_deleted: false
      }).select("admin_earning"),

      // ✅ TODAY bookings for today's earning
      Booking.find({
        createdAt: { $gte: startOfDay, $lte: endOfDay },
        payment_status: "success",
        booking_status: { $in: ["confirmed", "completed"] },
        is_deleted: false
      }).select("admin_earning"),
    ]);

    // ✅ Calculate Total Admin Earning
    const totalAdminEarning = allBookingsForEarning.reduce(
      (sum, item) => sum + (item.admin_earning || 0),
      0
    );

    // ✅ Calculate Today Admin Earning
    const todayAdminEarning = todayBookingsForEarning.reduce(
      (sum, item) => sum + (item.admin_earning || 0),
      0
    );

    const data = {
      services: { total: totalServices },

      customers: {
        active: totalUser,
        deleted: totalDeleteUser,
      },

      faqs: { total: totalFaq },

      bookings: {
        total: totalBooking,
        today: todayBooking,
      },

      helpSupport: { total: totalHelpSupport },

      vendors: { total: totalVendor },

      earnings: {
        totalAdminEarning: totalAdminEarning,
        todayAdminEarning: todayAdminEarning, // ✅ NEW KEY
      },

      withdrawals: { total: totalWithdraw },

      broadcasts: { total: totalBroadcast },
    };

    return apiResponse.ok(res, data, messages.SUCCESS[0]);

  } catch (err) {
    console.error("Dashboard error:", err);
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

const dashboardCountsVendor = async (req, res) => {
  try {
    const vendorId = req.vendor._id;

    // 📅 Today range
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const endOfDay = new Date();
    endOfDay.setHours(23, 59, 59, 999);

    const [
      totalEvents,
      totalBookings,
      todayBookings,
      totalCoupons,
      allVendorBookings,
      todayVendorBookings
    ] = await Promise.all([

      // ✅ Total events
      Event.countDocuments({
        vendor_id: vendorId,
        is_deleted: false,
        is_active: true
      }),

      // ✅ Total bookings
      Booking.countDocuments({
        vendor_id: vendorId,
        is_deleted: false
      }),

      // ✅ Today bookings
      Booking.countDocuments({
        vendor_id: vendorId,
        is_deleted: false,
        createdAt: { $gte: startOfDay, $lte: endOfDay }
      }),

      // ✅ Total coupons
      Coupon.countDocuments({
        vendor_id: vendorId,
        is_deleted: false
      }),

      // ✅ All successful bookings for earning
      Booking.find({
        vendor_id: vendorId,
        payment_status: "success",
        booking_status: { $in: ["confirmed", "completed"] },
        is_deleted: false
      }).select("sub_total admin_earning"),

      // ✅ Today successful bookings for earning
      Booking.find({
        vendor_id: vendorId,
        payment_status: "success",
        booking_status: { $in: ["confirmed", "completed"] },
        is_deleted: false,
        createdAt: { $gte: startOfDay, $lte: endOfDay }
      }).select("sub_total admin_earning")
    ]);

    /* ================= EARNING CALCULATION ================= */

    const totalVendorEarning = allVendorBookings.reduce((sum, item) => {
      return sum + ((item.sub_total || 0) - (item.admin_earning || 0));
    }, 0);

    const todayVendorEarning = todayVendorBookings.reduce((sum, item) => {
      return sum + ((item.sub_total || 0) - (item.admin_earning || 0));
    }, 0);

    const data = {
      events: {
        total: totalEvents
      },
      bookings: {
        total: totalBookings,
        today: todayBookings
      },
      earnings: {
        total_vendor_earning: totalVendorEarning,   // ✅ NEW
        today_vendor_earning: todayVendorEarning    // ✅ NEW
      },
      coupons: {
        total: totalCoupons
      }
    };

    return apiResponse.ok(
      res,
      data,
      "Vendor dashboard data fetched successfully"
    );

  } catch (err) {
    console.error("Vendor dashboard error:", err);
    return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
  }
};

const approveOrganiser = async (req, res) => {
  try {
    const { id } = req.params;
    const admin = await Admin.findByIdAndUpdate(id, { is_active: true }, { new: true }).select('-password');
    if (!admin) return apiResponse.notFoundResponse(res, 'Organiser not found');
    // ✅ Also verify the vendor + venue linked to this admin
    try {
      const { Vendor, Venue } = await import('../../model/index.js');
      if (admin.organisation) {
        await Vendor.findOneAndUpdate(
          { name: admin.organisation, is_deleted: { $ne: true } },
          { is_verified: true }
        );
        await Venue.updateMany(
          { venue_name: admin.organisation, is_deleted: { $ne: true } },
          { is_verified: true, is_active: true }
        );
        // Create the venue from vendor data if registration never produced one.
        const _v = await Vendor.findOne({ name: admin.organisation, is_deleted: { $ne: true } });
        if (_v && !(await Venue.findOne({ vendor_id: _v._id, is_deleted: { $ne: true } }))) {
          await Venue.create({
            vendor_id: _v._id, venue_name: _v.name, venue_image: _v.business_image || 'hii_dark_logo.png',
            city_id: _v.city, category_ids: [],
            open_days: ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'],
            start_time: '22:00', end_time: '04:00', address: _v.address, about: _v.description || '',
            capacity: _v.capacity ?? null, latitude: _v.latitude ?? undefined, longitude: _v.longitude ?? undefined,
            contact_email: _v.email, contact_number: _v.phone_number, is_verified: true, is_active: true,
          });
        }
      }
    } catch(ve) { console.error('Vendor/Venue verify error:', ve.message); }
    // Send approval email
    try {
      await sendmail.sendMail(
        admin.email,
        'Your Hii App Account Has Been Approved - Hii App',
        `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
        <body style="margin:0;padding:0;background:#0A0A0F;font-family:Arial,sans-serif;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background:#0A0A0F;padding:40px 0;">
          <tr><td align="center">
            <table width="600" cellpadding="0" cellspacing="0" style="background:#111118;border-radius:16px;overflow:hidden;border:1px solid #222230;">
              <!-- Header -->
              <tr><td style="background:linear-gradient(135deg,#FF1E8E,#9B1FFF);padding:40px 40px 60px;text-align:center;">
                <img src="https://hii.life/app/server/uploads/hii_dark_logo.png" width="80" style="margin-bottom:20px;" />
                <h1 style="color:#fff;margin:0;font-size:28px;font-weight:900;letter-spacing:2px;">HII APP</h1>
                <p style="color:rgba(255,255,255,0.8);margin:8px 0 0;font-size:14px;letter-spacing:1px;">ADMIN DASHBOARD</p>
              </td></tr>
              <!-- Badge -->
              <tr><td align="center" style="margin-top:-25px;padding:0 40px;">
                <div style="background:#111118;border:2px solid #FF1E8E;border-radius:50px;padding:12px 30px;display:inline-block;margin-top:-25px;">
                  <span style="color:#FF1E8E;font-size:16px;font-weight:900;letter-spacing:2px;">✓ APPROVED</span>
                </div>
              </td></tr>
              <!-- Content -->
              <tr><td style="padding:40px;">
                <h2 style="color:#fff;font-size:22px;margin:20px 0 10px;">Hey ${admin.name}! 🎉</h2>
                <p style="color:#aaa;font-size:15px;line-height:1.7;margin:0 0 25px;">
                  Great news! Your organiser account on <strong style="color:#fff;">Hii App</strong> has been approved by our Super Admin. You now have full access to your club dashboard.
                </p>
                <div style="background:#1A1A25;border-radius:12px;padding:20px;margin:25px 0;border-left:4px solid #FF1E8E;">
                  <p style="color:#aaa;margin:0 0 8px;font-size:12px;letter-spacing:1px;text-transform:uppercase;">Account Details</p>
                  <p style="color:#fff;margin:0;font-size:14px;"><strong>Name:</strong> ${admin.name}</p>
                  <p style="color:#fff;margin:8px 0 0;font-size:14px;"><strong>Email:</strong> ${admin.email}</p>
                  <p style="color:#fff;margin:8px 0 0;font-size:14px;"><strong>Role:</strong> ${admin.role === 'CLUB_ADMIN' ? 'Club Owner' : 'Event Organiser'}</p>
                </div>
                <p style="color:#aaa;font-size:14px;line-height:1.7;">You can now log in to your dashboard and start managing your club, adding events, and more!</p>
                <div style="text-align:center;margin:35px 0;">
                  <a href="https://hii.life/app/admin" style="display:inline-block;background:linear-gradient(135deg,#FF1E8E,#9B1FFF);color:#fff;text-decoration:none;padding:16px 40px;border-radius:50px;font-size:15px;font-weight:900;letter-spacing:1px;">LOGIN TO DASHBOARD →</a>
                </div>
              </td></tr>
              <!-- Footer -->
              <tr><td style="background:#0A0A0F;padding:25px 40px;border-top:1px solid #222230;text-align:center;">
                <p style="color:#555;font-size:12px;margin:0;">© ${new Date().getFullYear()} Hii App. All rights reserved.</p>
                <p style="color:#555;font-size:12px;margin:8px 0 0;">This email was sent to ${admin.email}</p>
              </td></tr>
            </table>
          </td></tr>
        </table>
        </body></html>`
      );
    } catch(e) { console.error("Email error:", e.message); }
    return apiResponse.ok(res, admin, 'Organiser approved');
  } catch (err) {
    return apiResponse.serverError(res, 'Server error', err.message);
  }
};

const rejectOrganiser = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    const admin = await Admin.findByIdAndUpdate(id, { is_active: false, is_deleted: true }, { new: true }).select('-password');
    if (!admin) return apiResponse.notFoundResponse(res, 'Organiser not found');
    // Send rejection email
    try {
      await sendmail.sendMail(
        admin.email,
        'Update on Your Hii App Account Request',
        `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
        <body style="margin:0;padding:0;background:#0A0A0F;font-family:Arial,sans-serif;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background:#0A0A0F;padding:40px 0;">
          <tr><td align="center">
            <table width="600" cellpadding="0" cellspacing="0" style="background:#111118;border-radius:16px;overflow:hidden;border:1px solid #222230;">
              <tr><td style="background:linear-gradient(135deg,#1a1a2e,#222230);padding:40px;text-align:center;">
                <img src="https://hii.life/app/server/uploads/hii_dark_logo.png" width="80" style="margin-bottom:20px;" />
                <h1 style="color:#fff;margin:0;font-size:28px;font-weight:900;letter-spacing:2px;">HII APP</h1>
                <p style="color:rgba(255,255,255,0.5);margin:8px 0 0;font-size:14px;">ACCOUNT UPDATE</p>
              </td></tr>
              <tr><td style="padding:40px;">
                <h2 style="color:#fff;font-size:22px;margin:0 0 15px;">Hi ${admin.name},</h2>
                <p style="color:#aaa;font-size:15px;line-height:1.7;margin:0 0 25px;">
                  Thank you for your interest in joining Hii App as an organiser. After reviewing your application, we were unable to approve your account at this time.
                </p>
                ${reason ? `<div style="background:#1A1A25;border-radius:12px;padding:20px;margin:25px 0;border-left:4px solid #FF4444;">
                  <p style="color:#aaa;margin:0 0 8px;font-size:12px;letter-spacing:1px;text-transform:uppercase;">Reason</p>
                  <p style="color:#fff;margin:0;font-size:14px;">${reason}</p>
                </div>` : ''}
                <p style="color:#aaa;font-size:14px;line-height:1.7;">If you believe this was a mistake or have additional information to provide, please reach out to our support team.</p>
                <div style="text-align:center;margin:35px 0;">
                  <a href="mailto:support@hii.life" style="display:inline-block;background:#1A1A25;border:1px solid #333;color:#fff;text-decoration:none;padding:16px 40px;border-radius:50px;font-size:15px;font-weight:900;letter-spacing:1px;">CONTACT SUPPORT →</a>
                </div>
              </td></tr>
              <tr><td style="background:#0A0A0F;padding:25px 40px;border-top:1px solid #222230;text-align:center;">
                <p style="color:#555;font-size:12px;margin:0;">© ${new Date().getFullYear()} Hii App. All rights reserved.</p>
              </td></tr>
            </table>
          </td></tr>
        </table>
        </body></html>`
      );
    } catch(e) { console.error("Email error:", e.message); }
    return apiResponse.ok(res, admin, 'Organiser rejected');
  } catch (err) {
    return apiResponse.serverError(res, 'Server error', err.message);
  }
};

const getPendingOrganisers = async (req, res) => {
  try {
    // FIXED (Event Organizer Admin, Point 2): Signup.tsx creates a bare,
    // "organisation-less" Admin record immediately on the quick
    // registration page, then logs the person straight into the fuller
    // onboarding wizard to finish setup. That bare record showed up here
    // for approval right away, even before the person had entered any
    // company details — producing two separate pending requests for one
    // real signup once they finished onboarding (a second, richer Vendor
    // record gets created at that point too). Only surface the Admin
    // record once setup is actually complete (organisation is set).
    // FIXED: once onboarding links an Admin to its Vendor record
    // (vendorId set), that Vendor is the live, authoritative source of
    // company details — confirmed directly: resubmitting an onboarded
    // organiser for re-review (is_verified: false on the Vendor,
    // is_active: false on the linked Admin — see "Send for
    // Re-Approval") produced two separate cards for the same real
    // account here, one from each record, with the Admin's card showing
    // stale data (its own name/phone/location, never kept in sync after
    // onboarding, instead of the organisation/company profile). Once
    // vendorId is set, only the Vendor entry below should represent this
    // organiser.
    const pendingAdmins = await Admin.find({
      role: { $in: ['CLUB_ADMIN', 'EVENT_ADMIN'] },
      is_deleted: { $ne: true },
      is_active: { $ne: true },
      organisation: { $exists: true, $nin: [null, ''] },
      vendorId: null,
    }).select('-password');

    // FIXED: new organiser signups going through the onboarding flow (OTP
    // verification + createVendor) land in the Vendor collection with
    // vendor_type set, not in Admin — confirmed directly: a fresh test
    // signup never appeared here for Super Admin approval even though it
    // was created successfully with is_verified: false. The frontend's
    // approve/reject buttons already fully support these records (they
    // call /vendor/approve_vendor and /vendor/reject_vendor whenever a
    // row has vendor_type), so only this list was ever missing them.
    const { Vendor } = await import('../../model/index.js');
    // FIXED (Point 2, second half): location always showed "Not set" for
    // pending organisers — city was never populated here, so the
    // dashboard's v.city?.city_name check always fell through.
    const pendingVendors = await Vendor.find({
      vendor_type: { $in: ['owner', 'event_organizer'] },
      is_verified: { $ne: true },
      is_deleted: { $ne: true }
    }).select('-password').populate('city', 'city_name');

    const pending = [...pendingAdmins.map(a => a.toObject()), ...pendingVendors.map(v => v.toObject())]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return apiResponse.ok(res, pending, 'Pending organisers fetched');
  } catch (err) {
    return apiResponse.serverError(res, 'Server error', err.message);
  }
};

const deleteOrganiser = async (req, res) => {
    try {
        const { id } = req.params;
        // Hard delete from admin collection
        const adminResult = await Admin.deleteOne({ _id: id });
        if (adminResult.deletedCount > 0) {
            return apiResponse.ok(res, {}, 'Organiser deleted successfully');
        }
        // Hard delete from vendor collection
        const vendorResult = await Vendor.deleteOne({ _id: id });
        if (vendorResult.deletedCount > 0) {
            return apiResponse.ok(res, {}, 'Organiser deleted successfully');
        }
        return apiResponse.notFoundResponse(res, 'Organiser not found');
    } catch (err) {
        return apiResponse.serverError(res, messages.SERVER_ERROR, err.message);
    }
};

export default {
  loginAdmin,
  registerOrganiser,
  getPendingOrganisers,
  approveOrganiser,
  rejectOrganiser,
  verifyTwoFactorLogin,
  beginSetupTwoFactor,
  confirmSetupTwoFactor,
  disableTwoFactor,
  updateAdminProfile,
  getAdminDetails,
  changePassword,
  adminForgetNewPassword,
  adminForgetPassword,
  dashboardCounts,
  dashboardCountsVendor,
  deleteOrganiser
};