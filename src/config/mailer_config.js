import nodemailer from 'nodemailer';
import dotenv from 'dotenv';

dotenv.config();

// ✅ Create transporter with YOUR actual configuration
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "smtp.gmail.com",
  port: parseInt(process.env.SMTP_PORT) || 587,
  secure: false,
  auth: {
    user: process.env.SMTP_USER || "hiiapp.life@gmail.com",
    pass: process.env.SMTP_PASS || "mkkfkuqlfdvehmdy",
  },
  tls: {
    rejectUnauthorized: false,
  },
  connectionTimeout: 10000, 
  greetingTimeout: 10000,
  debug: false,
  logger: false
});

// ✅ Verify connection WITHOUT console logs
transporter.verify((error, success) => {
  if (error) {
    // intentionally silent (no console)
  } else {
    // intentionally silent (no console)
  }
});

export default transporter;
