import User from "../models/user.model.js";
import { performHardDelete } from "../controllers/user.controller.js";

/**
 * Downgrade an expired or unverified PRO plan back to FREE on the user record.
 */
export const applyExpiredPlan = async (user) => {
    if (user.plan === "PRO" && !["google_play", "razorpay"].includes(user.billing?.provider)) {
        user.plan = "FREE";
        user.planExpiresAt = null;
        await user.save();
    } else if (user.plan === "PRO" && user.planExpiresAt && new Date() >= user.planExpiresAt) {
        user.plan = "FREE";
        if (user.billing) user.billing.status = "EXPIRED";
        await user.save();
    }
};

/**
 * Validate that a manager's owner exists, is active, is not past deletion grace period,
 * and currently holds an active PRO subscription.
 *
 * Returns `{ ok: true, owner }` when permitted, or `{ ok: false, status, code, message }`.
 */
export const validateManagerAccess = async (manager) => {
    if (!manager.ownerId) {
        return {
            ok: false,
            status: 403,
            code: "OWNER_NOT_FOUND",
            message: "Your workshop owner could not be found.",
        };
    }

    const owner = await User.findById(manager.ownerId);

    if (!owner) {
        await User.findByIdAndDelete(manager._id);
        return {
            ok: false,
            status: 401,
            code: "OWNER_DELETED",
            message: "The workshop owner's account has been deleted. This manager account is no longer valid.",
        };
    }

    if (owner.deletionScheduledFor && new Date() >= owner.deletionScheduledFor) {
        try {
            await performHardDelete(owner._id);
        } catch (deleteErr) {
            console.error("Hard-delete during manager validation failed:", deleteErr);
        }
        return {
            ok: false,
            status: 401,
            code: "OWNER_DELETED",
            message: "The workshop owner's account has been permanently deleted.",
        };
    }

    if (!owner.isActive) {
        return {
            ok: false,
            status: 403,
            code: "OWNER_INACTIVE",
            message: "Your workshop owner's account is inactive. Please contact the owner.",
        };
    }

    await applyExpiredPlan(owner);

    if (owner.plan !== "PRO") {
        return {
            ok: false,
            status: 403,
            code: "OWNER_PRO_EXPIRED",
            message: "Unfortunately, your owner's Pro plan has expired. Please ask your owner to renew the subscription to continue using BizFolio.",
        };
    }

    return { ok: true, owner };
};
