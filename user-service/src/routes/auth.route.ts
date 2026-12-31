import { Router } from "express";
import { requestOtp, resendOtp } from "../controllers/auth.controller.js";

const authRouter = Router();

authRouter.post("/signup/request-otp", requestOtp);
authRouter.post("/signup/resend-otp", resendOtp);

export default authRouter;
