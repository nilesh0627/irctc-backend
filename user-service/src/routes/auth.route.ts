import { Router } from "express";
import { requestOtp } from "../controllers/auth.controller.js";

const authRouter = Router();

authRouter.post("/signup/request-otp", requestOtp);

export default authRouter;
