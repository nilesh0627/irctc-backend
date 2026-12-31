import type { Request, Response } from "express";
import {
  resendOtpSchema,
  requestOtpSchema,
  verifyOtpSchema,
} from "../schema/auth.schema.js";
import { BadRequestError } from "../utils/error.js";
import {
  requestSignupOtp,
  resendSignupOtp,
  verifySignupOtp,
} from "../services/auth.service.js";
import { email } from "zod";

const requestOtp = async (req: Request, res: Response) => {
  // validate request payload
  const result = requestOtpSchema.safeParse(req.body);
  if (!result.success) {
    throw new BadRequestError(
      result.error.issues[0]?.message ?? "Invalid input",
    );
  }
  await requestSignupOtp(result.data);
  res.status(200).json({
    status: "success",
    message:
      "OTP has been sent to your email. Please check and confirm the OTP",
  });
};

const resendOtp = async (req: Request, res: Response) => {
  const result = resendOtpSchema.safeParse(req.body);
  if (!result.success) {
    throw new BadRequestError(
      result.error.issues[0]?.message ?? "Invalid input",
    );
  }
  await resendSignupOtp(result.data.email);
  res.status(200).json({
    status: "success",
    message:
      "OTP has been sent to your email again. Please check and confirm the OTP",
  });
};

const verifyOtp = async (req: Request, res: Response) => {
  const result = verifyOtpSchema.safeParse(req.body);
  if (!result.success) {
    throw new BadRequestError(
      result.error.issues[0]?.message ?? "Invalid input",
    );
  }
  await verifySignupOtp(result.data.email, result.data.otp);

  res.status(200).json({
    status: "success",
    message: "OTP verified successfully",
  });
};

export { requestOtp, resendOtp, verifyOtp };
