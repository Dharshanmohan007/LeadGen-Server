import { z } from "zod";

const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;
const REPEATED_DIGIT_REGEX = /^(\d)\1{9}$/;

const strongPasswordSchema = z
  .string({ error: "Password is required." })
  .min(8, "Password must be at least 8 characters long.")
  .max(72, "Password cannot exceed 72 characters.")
  .refine(
    (val) =>
      /[a-z]/.test(val) &&
      /[A-Z]/.test(val) &&
      /\d/.test(val) &&
      /[^A-Za-z0-9]/.test(val),
    {
      message:
        "Password must include uppercase, lowercase, number, and special character.",
    }
  );

export const dsaSignupSchema = z
  .object({
    name: z
      .string({ error: "Please enter your full name." })
      .trim()
      .min(2, "Full name must be at least 2 characters.")
      .max(100, "Full name cannot exceed 100 characters."),

    email: z
      .string({ error: "Please enter your email address." })
      .trim()
      .toLowerCase()
      .email("Please enter a valid email address."),

    mobile: z
      .string({ error: "Please enter your 10-digit mobile number." })
      .trim()
      .regex(/^\d+$/, "Mobile number must contain digits only.")
      .length(10, "Mobile number must be exactly 10 digits.")
      .refine(
        (digits) =>
          INDIAN_MOBILE_REGEX.test(digits) && !REPEATED_DIGIT_REGEX.test(digits),
        {
          message:
            "Enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.",
        }
      ),

    city: z
      .string({ error: "Please enter your city." })
      .trim()
      .min(2, "City must be at least 2 characters.")
      .max(80, "City cannot exceed 80 characters."),

    companyName: z
      .string()
      .trim()
      .max(120, "Company or business name cannot exceed 120 characters.")
      .optional()
      .default(""),

    password: strongPasswordSchema,

    confirmPassword: z.string({ error: "Please confirm your password." }),

    acceptTerms: z.literal(true, {
      error: "You must accept the Terms and Privacy Policy to register.",
    }),
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match.",
  });

export const loginSchema = z.object({
  email: z
    .string({ error: "Please enter your email address." })
    .trim()
    .toLowerCase()
    .email("Please enter a valid email address."),
  password: z
    .string({ error: "Please enter your password." })
    .min(1, "Please enter your password."),
  rememberMe: z.boolean().optional().default(false),
});

export const forgotPasswordSchema = z.object({
  email: z
    .string({ error: "Please enter your registered email address." })
    .trim()
    .toLowerCase()
    .email("Please enter a valid email address."),
});

export const resetPasswordSchema = z
  .object({
    token: z
      .string({ error: "Reset token is missing." })
      .trim()
      .min(32, "Invalid password reset token."),
    password: strongPasswordSchema,
    confirmPassword: z.string({ error: "Please confirm your new password." }),
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match.",
  });

export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ error: "Please enter your current password." })
      .min(1, "Please enter your current password."),
    newPassword: strongPasswordSchema,
    confirmPassword: z.string({ error: "Please confirm your new password." }),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    path: ["confirmPassword"],
    message: "New passwords do not match.",
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    path: ["newPassword"],
    message: "New password must be different from your current password.",
  });
