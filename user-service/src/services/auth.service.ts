import { findUserByEmail } from "../repositories/auth.repository.js";
import type { signupPayload } from "../schema/auth.schema.js";
import { ConflictError } from "../utils/error.js";

export const requestSignupOtp = async (user: signupPayload) => {
  // TODO: Check and ensure email doesn't exists
  const existingUser = await findUserByEmail(user.email);
  if (existingUser) throw new ConflictError("User already exists");

  // TODO: create entry in redis and hash otp and password and save that as well
  // TODO: send success message to client, i.e. otp sent and check and validate otp
};
