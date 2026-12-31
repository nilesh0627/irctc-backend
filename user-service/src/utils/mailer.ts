import { Resend } from "resend";
import config from "../configs/env.js";
import { OTP_TTL_SECONDS } from "../configs/constants.js";

if (!config.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not set");

const resend = new Resend(config.RESEND_API_KEY);

type otpMailType = {
  to: string;
  otp: number;
};

export const sendOtpMail = async ({ to, otp }: otpMailType) => {
  const { error } = await resend.emails.send({
    from: config.EMAIL_FROM!,
    to,
    subject: "Your IRCTC Signup OTP",
    text: `Your OTP is ${otp}. It expires in ${OTP_TTL_SECONDS / 60} minutes. Donot share it with anyone`,
  });
  if (error) throw new Error(`Failed to send OTP email: ${error?.message}`);
};
