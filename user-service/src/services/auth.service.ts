import {
  findUserByEmail,
  getSignupCooldownTtl,
  getSignupPayload,
  setSignupCooldown,
  setSignupPayload,
  updateSignupPayload,
} from "../repositories/auth.repository.js";
import {
  BadRequestError,
  ConflictError,
  TooManyApiRequests,
} from "../utils/error.js";
import type { signupPayload } from "../schema/auth.schema.js";
import {
  getGeneratedOtp,
  getHashedOtp,
  getHashedPassword,
} from "../utils/auth.js";
import { sendOtpMail } from "../utils/mailer.js";

const requestSignupOtp = async (user: signupPayload) => {
  // ensure user is not bombing with request api requests
  const signupUserTtl = await getSignupCooldownTtl(user.email);

  if (signupUserTtl > 0) {
    throw new TooManyApiRequests(
      `Too many requests, Please try after ${signupUserTtl} seconds`,
    );
  }

  // Check and ensure email doesn't exists
  const existingUser = await findUserByEmail(user.email);
  if (existingUser) throw new ConflictError("User already exists");

  // create entry in redis and hash otp and password and save that as well
  const OTP = getGeneratedOtp();
  const newUser = {
    first_name: user.first_name,
    last_name: user.last_name ?? "",
    email: user.email,
    password_hash: await getHashedPassword(user.password),
    otp_hash: getHashedOtp(String(OTP)),
    attempts: 0,
  };
  await setSignupPayload(newUser);
  await sendOtpMail({ to: user.email, otp: OTP });
  await setSignupCooldown(user.email);
};

const resendSignupOtp = async (email: string) => {
  const signupUserTtl = await getSignupCooldownTtl(email);
  if (signupUserTtl > 0) {
    throw new TooManyApiRequests(
      `Too many requests, Please try again after ${signupUserTtl} seconds`,
    );
  }
  const existingUser = await findUserByEmail(email);
  if (existingUser) {
    throw new ConflictError("User already exists");
  }
  const pendingUser = await getSignupPayload(email);
  if (!pendingUser?.email)
    throw new BadRequestError(
      "Signup session expired or not found. Please sign up again.",
    );
  const OTP = getGeneratedOtp();
  await updateSignupPayload(
    pendingUser.email,
    "otp_hash",
    getHashedOtp(String(OTP)),
  );
  await sendOtpMail({ to: pendingUser.email, otp: OTP });
  await setSignupCooldown(pendingUser.email);
};

export { requestSignupOtp, resendSignupOtp };
