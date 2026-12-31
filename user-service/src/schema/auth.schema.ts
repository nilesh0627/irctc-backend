import { z } from "zod";

// first signup
const requestOtpSchema = z.object({
  first_name: z
    .string()
    .trim()
    .min(1, "First name is required")
    .max(30, `First name can't be more than 30 letters`),
  last_name: z
    .string()
    .trim()
    .max(30, `Last name can't be more than 30 letters`)
    .optional(),
  email: z.string().trim().toLowerCase().pipe(z.email("Email is not valid")),
  password: z
    .string()
    .min(5, "Password must be at least 5 characters")
    .max(72, "Password must be at most 72 characters")
    .regex(/[A-Z]/, "Password must contain at least 1 upper case letter")
    .regex(
      /[^A-Za-z0-9]/,
      "Password must contain at least one special character",
    ),
});

// resend otp
const resendOtpSchema = requestOtpSchema.pick({ email: true });

// verify otp
const verifyOtpSchema = resendOtpSchema.extend({
  otp: z
    .string()
    .trim()
    .length(6, "Otp length should be 6")
    .regex(/^\d+$/, "OTP must contain digits only"),
});

type requestOtpPayload = z.infer<typeof requestOtpSchema>;

export { requestOtpSchema, resendOtpSchema, verifyOtpSchema };
export type { requestOtpPayload };
