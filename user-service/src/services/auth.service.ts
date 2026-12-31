import {
  createUser,
  deleteSignupPayload,
  findUserByEmail,
  getSignupCooldownTtl,
  getSignupPayload,
  setSignupCooldown,
  setSignupPayload,
  updateSignupPayload,
  type FinalUser,
} from "../repositories/auth.repository.js";
import {
  BadRequestError,
  ConflictError,
  TooManyApiRequests,
} from "../utils/error.js";
import type { requestOtpPayload } from "../schema/auth.schema.js";
import {
  getGeneratedOtp,
  getHashedOtp,
  getHashedPassword,
  verifyOtpHash,
} from "../utils/auth.js";
import { sendOtpMail } from "../utils/mailer.js";
import { MAX_OTP_ATTEMPTS } from "../configs/constants.js";

const requestSignupOtp = async (user: requestOtpPayload) => {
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
  await updateSignupPayload(pendingUser.email, {
    otp_hash: getHashedOtp(String(OTP)),
    attempts: 0,
  });
  await sendOtpMail({ to: pendingUser.email, otp: OTP });
  await setSignupCooldown(pendingUser.email);
};

const verifySignupOtp = async (email: string, otp: string) => {
  const existingUser = await findUserByEmail(email);
  if (existingUser) throw new ConflictError("User already exists");
  const pendingUser = await getSignupPayload(email);
  if (!pendingUser?.email) {
    throw new BadRequestError(
      "Signup session expired or not found. Please sign up again.",
    );
  }
  if (Number(pendingUser.attempts) > MAX_OTP_ATTEMPTS) {
    await deleteSignupPayload(email);
    throw new TooManyApiRequests("Too many failed attempts. Please try again");
  }
  const isValidOtp = verifyOtpHash(otp, pendingUser.otp_hash!);
  if (!isValidOtp) {
    await updateSignupPayload(pendingUser.email, {
      attempts: Number(pendingUser.attempts!) + 1,
    });
    throw new BadRequestError("Incorrect OTP. Please try again");
  }
  const { attempts, otp_hash, ...userToSave } = pendingUser;
  await createUser({
    ...userToSave,
    last_name: userToSave.last_name ?? null,
  } as FinalUser);
  await deleteSignupPayload(email);
};

export { requestSignupOtp, resendSignupOtp, verifySignupOtp };
