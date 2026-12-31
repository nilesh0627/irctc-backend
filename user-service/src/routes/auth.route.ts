import { Router } from "express";
import {
  requestOtp,
  resendOtp,
  verifyOtp,
} from "../controllers/auth.controller.js";

const authRouter = Router();

authRouter.post("/signup/request-otp", requestOtp);
authRouter.post("/signup/resend-otp", resendOtp);

authRouter.post("/signup/verify-otp", verifyOtp);

export default authRouter;
