import { defineConfig } from "prisma/config";
import dotenv from "dotenv";
if (process.env.NODE_ENV !== "production") {
  dotenv.config({ path: '../.env' });
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    // Migrations need a direct (non-pooled) connection. On Neon set DIRECT_URL to the
    // connection string without "-pooler"; the app itself keeps using DATABASE_URL.
    url: process.env.DIRECT_URL || process.env.DATABASE_URL,
  },
});
