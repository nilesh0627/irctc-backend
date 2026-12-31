import bcrypt from "bcrypt";
import crypto from "node:crypto";
import config from "../configs/env.js";
import { BCRYPT_SALT_ROUNDS } from "../configs/constants.js";

const getHashedPassword = async (password: string) => {
  const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
  return passwordHash;
};

const getGeneratedOtp = () => {
  return crypto.randomInt(100000, 1000000);
};

const getHashedOtp = (otp: string) => {
  return crypto
    .createHmac("sha256", config.OTP_SECRET!)
    .update(otp)
    .digest("hex");
};

export { getHashedPassword, getGeneratedOtp, getHashedOtp };
