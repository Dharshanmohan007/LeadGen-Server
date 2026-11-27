import { z } from "zod";

export const updateTelegramNotificationsSchema = z.object({
  enabled: z.boolean({
    error: "Please specify whether Telegram notifications should be enabled (true or false).",
  }),
});
