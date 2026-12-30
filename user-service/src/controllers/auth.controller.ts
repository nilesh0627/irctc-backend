import type { Request, Response } from "express";
import { signupSchema } from "../schema/auth.schema.js";
import { BadRequestError, ConflictError } from "../utils/error.js";
import { findUserByEmail } from "../repositories/auth.repository.js";
import { requestSignupOtp } from "../services/auth.service.js";

const requestOtp = async (req: Request, res: Response) => {
  // validate request payload
  const result = signupSchema.safeParse(req.body);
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

export { requestOtp };
