import dotenv from "dotenv";
import mongoose from "mongoose";
import Razorpay from "razorpay";
import User from "../models/user.model.js";
import SubscriptionPurchase from "../models/subscriptionPurchase.model.js";

dotenv.config();

const paymentId = process.argv[2];
const overrideUserId = process.argv[3];

if (!paymentId) {
  console.error("Usage: node scripts/reconcileRazorpayPayment.js <razorpay_payment_id> [userId]");
  process.exit(1);
}

const MONGO_URI = process.env.MONGO_URI;
const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID;
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
const PRODUCT_ID = process.env.RAZORPAY_PLAN_PRODUCT_ID || "artist_finance_pro_yearly";

if (!MONGO_URI || !RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
  console.error("Missing MONGO_URI, RAZORPAY_KEY_ID, or RAZORPAY_KEY_SECRET in backend/.env");
  process.exit(1);
}

const razorpay = new Razorpay({ key_id: RAZORPAY_KEY_ID, key_secret: RAZORPAY_KEY_SECRET });

try {
  await mongoose.connect(MONGO_URI);

  const payment = await razorpay.payments.fetch(paymentId);
  if (payment.status !== "captured") {
    throw new Error(`Payment ${paymentId} is not captured (status: ${payment.status}).`);
  }

  let userId = overrideUserId || payment.notes?.userId;
  if (!userId && payment.order_id) {
    const order = await razorpay.orders.fetch(payment.order_id);
    userId = order?.notes?.userId;
  }

  if (!userId) {
    throw new Error("Could not find userId in payment/order notes. Pass [userId] as the 2nd argument.");
  }

  const user = await User.findById(userId);
  if (!user) {
    throw new Error(`User not found for userId: ${userId}`);
  }

  const existing = await SubscriptionPurchase.findOne({ purchaseToken: paymentId }).select("userId");
  if (existing && String(existing.userId) !== String(userId)) {
    throw new Error(`Payment ${paymentId} is already linked to another user (${existing.userId}).`);
  }

  const verifiedAt = payment.created_at ? new Date(payment.created_at * 1000) : new Date();
  const baseDate = user.plan === "PRO" && user.planExpiresAt && new Date(user.planExpiresAt) > verifiedAt
    ? new Date(user.planExpiresAt)
    : verifiedAt;
  const expiryTime = new Date(baseDate.getTime() + 365 * 24 * 60 * 60 * 1000);

  await SubscriptionPurchase.findOneAndUpdate(
    { purchaseToken: paymentId },
    {
      $set: {
        userId: user._id,
        provider: "razorpay",
        productId: PRODUCT_ID,
        orderId: payment.order_id || null,
        paymentId,
        subscriptionState: "ACTIVE",
        acknowledgementState: "ACKNOWLEDGED",
        expiryTime,
        autoRenewing: false,
        lastVerifiedAt: new Date(),
        metadata: {
          amount: payment.amount,
          currency: payment.currency,
          method: payment.method,
          email: payment.email,
          contact: payment.contact,
          reconciledManually: true,
        },
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  const updatedUser = await User.findByIdAndUpdate(
    user._id,
    {
      $set: {
        plan: "PRO",
        planExpiresAt: expiryTime,
        "billing.provider": "razorpay",
        "billing.productId": PRODUCT_ID,
        "billing.purchaseToken": paymentId,
        "billing.orderId": payment.order_id || null,
        "billing.paymentId": paymentId,
        "billing.status": "ACTIVE",
        "billing.expiresAt": expiryTime,
        "billing.autoRenewing": false,
        "billing.lastVerifiedAt": new Date(),
      },
    },
    { new: true }
  ).select("name phone workshopName plan planExpiresAt");

  console.log("✅ Reconciled successfully:", updatedUser);
} catch (err) {
  console.error("❌ Reconciliation failed:", err.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
