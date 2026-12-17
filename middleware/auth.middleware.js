import jwt from "jsonwebtoken";
import User from "../models/user.model.js";
import { performHardDelete } from "../controllers/user.controller.js";
import { applyExpiredPlan, validateManagerAccess } from "../utils/subscriptionAccess.js";

/**
 * VERIFY TOKEN MIDDLEWARE
 *
 * Reads the JWT from the Authorization header in the format:
 *   Authorization: Bearer <token>
 *
 * On success: attaches decoded payload to req.user and calls next().
 * On failure: returns 401 Unauthorized.
 */
export const verifyToken = async (req, res, next) => {
    try {
        const authHeader = req.headers["authorization"];

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                success: false,
                message: "Access denied. No token provided.",
            });
        }

        const token = authHeader.split(" ")[1];

        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // Attach full user to request (excluding password)
        const user = await User.findById(decoded.userId).select("-password");
        if (!user || !user.isActive) {
            return res.status(401).json({
                success: false,
                message: "User not found or account deactivated.",
            });
        }

        // ── Account Deletion Grace Period Check ──
        // If the owner requested deletion and the 7-day window has elapsed,
        // perform the hard-delete now (lazy cleanup — no cron needed).
        if (user.deletionScheduledFor && new Date() >= user.deletionScheduledFor) {
            try {
                await performHardDelete(user._id);
            } catch (deleteErr) {
                console.error("Hard-delete failed:", deleteErr);
            }
            return res.status(401).json({
                success: false,
                message: "Your account has been permanently deleted as per your deletion request.",
            });
        }

        // Managers inherit subscription entitlement from their owner; revoke access if owner is gone/expired
        if (user.role === "manager") {
            const access = await validateManagerAccess(user);
            if (!access.ok) {
                return res.status(access.status).json({
                    success: false,
                    code: access.code,
                    message: access.message,
                });
            }
            // Keep in-memory req.user synced to owner's active PRO entitlement without mutating manager DB doc
            user.plan = access.owner.plan;
            user.planExpiresAt = access.owner.planExpiresAt;
        } else {
            await applyExpiredPlan(user);
        }

        req.user = user;
        next();
    } catch (error) {
        if (error.name === "TokenExpiredError") {
            return res.status(401).json({
                success: false,
                message: "Token has expired. Please login again.",
            });
        }

        return res.status(401).json({
            success: false,
            message: "Invalid token.",
        });
    }
};

/**
 * PRO ACCESS MIDDLEWARE
 *
 * Restricts access to PRO-only features.
 */
export const checkProAccess = (req, res, next) => {
    if (req.user.plan !== 'PRO') {
        return res.status(403).json({
            success: false,
            message: "Upgrade to PRO to access this feature.",
        });
    }
    next();
};
