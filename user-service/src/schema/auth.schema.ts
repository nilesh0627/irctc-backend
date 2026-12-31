import { z } from "zod";

const signupSchema = z.object({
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

const resendOtpSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("Email is not valid")),
});

type signupPayload = z.infer<typeof signupSchema>;

export { signupSchema, resendOtpSchema };
export type { signupPayload };
