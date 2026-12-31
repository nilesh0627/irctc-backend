import bcrypt from "bcrypt";
import crypto from "node:crypto";
import config from "../configs/env.js";

const getHashedPassword = async (password: string) => {
  const passwordHash = await bcrypt.hash(password, 10);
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
